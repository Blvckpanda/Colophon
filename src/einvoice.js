/**
 * einvoice.js — the e-invoice tail: `--profile einvoice` (Factur-X / ZUGFeRD).
 *
 * The archival path is PDF/A-3b with the CII invoice embedded as
 * `factur-x.xml` (or a caller-chosen plain `.xml` name):
 *
 *   - the XML is attached as an Associated File with `/AFRelationship
 *     /Alternative`, MIME `application/xml`, deterministic Params dates, a
 *     name-tree entry and catalog `/AF`;
 *   - the XMP packet carries the PDF/A-3b identification (`pdfaid:part 3`,
 *     `pdfaid:conformance B`) and the Factur-X extension schema
 *     (`fx:DocumentType`, `fx:DocumentFileName`, `fx:Version`,
 *     `fx:ConformanceLevel`) declared through `pdfaExtension:schemas`;
 *   - an sRGB `GTS_PDFA1` OutputIntent is embedded;
 *   - structural preflight errors (missing or mismatched XMP/Factur-X
 *     fields, missing output intent, unembedded fonts, encryption, broken
 *     embedded-file rules, absent invoice attachment) fail the standards gate.
 *
 * The external gate is fail-closed and mandatory for this profile: veraPDF
 * flavour `3b` (PDF/A-3b) and Mustangproject's Factur-X validation must both
 * pass. Results are recorded in the receipt alongside the built-in preflight.
 */
import { PDFArray, PDFDict, PDFName, PDFRawStream, PDFRef, PDFString } from 'pdf-lib';
import { PRODUCER } from './brand.js';
import { loadSrgbProfile, TAGGED_XMP_DATE } from './tagged.js';
import {
  addEmbeddedFile,
  inspectEmbeddedFiles,
  inspectFonts,
  inspectXmpBytes,
} from './pdf2.js';

export const FACTURX_FILENAME = 'factur-x.xml';
export const FACTURX_VERSION = '1.0';
export const FACTURX_NAMESPACE = 'urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#';
export const FACTURX_PREFIX = 'fx';
export const FACTURX_MAX_XML_BYTES = 16 * 1024 * 1024;
export const FACTURX_CONFORMANCE_LEVELS = Object.freeze([
  'MINIMUM',
  'BASIC WL',
  'BASIC',
  'EN 16931',
  'EXTENDED',
  'XRECHNUNG',
]);
export const EINVOICE_PDFA_PART = '3';
export const EINVOICE_PDFA_CONFORMANCE = 'B';

function xmlEscape(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function decodeXml(value) {
  return String(value == null ? '' : value)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Check that an XML string's root element is CrossIndustryInvoice (any prefix),
 * rejecting DOCTYPE/ENTITY declarations to prevent XXE in downstream parsers. */
export function isCrossIndustryInvoiceXml(xml) {
  if (typeof xml !== 'string' || !xml.trim()) return false;
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml)) return false;
  // Strip the XML declaration, processing instructions, and comments
  // so the first real element is the document root.
  const cleaned = xml
    .replace(/^\uFEFF/, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();
  const m = /^<([A-Za-z_][\w.-]*:)?CrossIndustryInvoice(?:\s|\/|>)/.exec(cleaned);
  return !!m;
}

/**
 * Infer the Factur-X conformance level from the CII guideline URN inside the
 * XML. Returns null when the guideline is absent or unrecognised.
 * @param {string} xml
 * @returns {{ level: string, guideline: string } | null}
 */
export function inferFacturxConformance(xml) {
  if (typeof xml !== 'string') return null;
  const re =
    /<(?:\w+:)?GuidelineSpecifiedDocumentContextParameter\b[^>]*>[\s\S]*?<(?:\w+:)?ID\b[^>]*>([\s\S]*?)<\/(?:\w+:)?ID>/i;
  let guideline = '';
  const m = re.exec(xml);
  if (m) guideline = decodeXml(m[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  if (!guideline) {
    const fallback = /urn:(?:cen\.eu|factur-x\.eu)[^\s<>"']+/i.exec(xml);
    if (fallback) guideline = fallback[0];
  }
  if (!guideline) return null;
  const g = guideline.toLowerCase();
  let level = null;
  if (/xrechnung/i.test(g)) level = 'XRECHNUNG';
  else if (/factur-x\.eu:1p0:extended|zugferd:extended/i.test(g)) level = 'EXTENDED';
  else if (/factur-x\.eu:1p0:basicwl|zugferd:basicwl/i.test(g)) level = 'BASIC WL';
  else if (/factur-x\.eu:1p0:basic|zugferd:basic/i.test(g)) level = 'BASIC';
  else if (/factur-x\.eu:1p0:minimum|zugferd:minimum/i.test(g)) level = 'MINIMUM';
  else if (/en16931:2017/i.test(g)) level = 'EN 16931';
  if (!level) return null;
  return { level, guideline };
}

function normalizeConformance(value) {
  if (value == null) return null;
  const raw = String(value).trim().toLowerCase().replace(/[\s_-]+/g, ' ');
  const map = {
    minimum: 'MINIMUM',
    'basic wl': 'BASIC WL',
    basicwl: 'BASIC WL',
    basic: 'BASIC',
    'en 16931': 'EN 16931',
    en16931: 'EN 16931',
    extended: 'EXTENDED',
    xrechnung: 'XRECHNUNG',
  };
  const level = map[raw];
  if (!level) {
    throw new Error(
      `einvoiceConformance must be one of ${FACTURX_CONFORMANCE_LEVELS.join(', ')} (got ${JSON.stringify(value)})`
    );
  }
  return level;
}

/**
 * Validate and normalize einvoice options. Pure; throws with a clear message
 * on bad XML, missing/unknown conformance, unsafe filenames or conflicting
 * standards claims. Called before any render work by convert() and the CLI.
 * @param {object} options
 * @returns {object} normalized einvoice spec (`einvoice: false` when inactive)
 */
export function normalizeEinvoiceOptions(options = {}) {
  if (options.einvoice != null && typeof options.einvoice !== 'boolean') {
    throw new Error('einvoice must be a boolean');
  }
  const flagged =
    options.einvoice === true ||
    options.einvoiceXml != null ||
    options.profile === 'einvoice';
  if (!flagged) {
    return {
      einvoice: false,
      xml: null,
      xmlBytes: 0,
      fileName: null,
      version: null,
      conformance: null,
      guideline: null,
      afRelationship: 'Alternative',
      mimeType: 'application/xml',
      pdfaPart: EINVOICE_PDFA_PART,
      pdfaConformance: EINVOICE_PDFA_CONFORMANCE,
    };
  }
  if (options.profile === 'print' || options.print === true || options.pdfx != null) {
    throw new Error('einvoice cannot combine with print: pick one standards contract (PDF/X print or Factur-X e-invoice)');
  }
  if (options.pdfa) throw new Error('einvoice cannot combine with pdfa: the e-invoice archival path writes its own PDF/A-3b claim');
  if (options.pdfa4) throw new Error('einvoice cannot combine with pdfa4: Factur-X uses the PDF/A-3b archival path in this release');
  if (options.tagged) throw new Error('einvoice cannot combine with tagged: the archival path writes one XMP packet');
  if (options.tagged2) throw new Error('einvoice cannot combine with tagged2: the archival path writes one XMP packet');
  if (Array.isArray(options.attachments) && options.attachments.length) {
    throw new Error('einvoice cannot combine with attachments: the Factur-X XML is the embedded attachment');
  }
  if (typeof options.einvoiceXml !== 'string' || !options.einvoiceXml.trim()) {
    throw new Error('einvoice requires einvoiceXml (CLI: --einvoice-xml <file>)');
  }
  const xml = options.einvoiceXml;
  const xmlBytes = Buffer.byteLength(xml, 'utf8');
  if (xmlBytes > FACTURX_MAX_XML_BYTES) {
    throw new Error(`einvoiceXml exceeds ${FACTURX_MAX_XML_BYTES} bytes (got ${xmlBytes})`);
  }
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
    throw new Error('einvoiceXml must not contain DOCTYPE or ENTITY declarations');
  }
  if (!isCrossIndustryInvoiceXml(xml)) {
    throw new Error('einvoiceXml must be a CII CrossIndustryInvoice XML document (UN/CEFACT CrossIndustryInvoice root)');
  }
  const inferred = inferFacturxConformance(xml);
  const requested = normalizeConformance(options.einvoiceConformance);
  let conformance;
  let guideline;
  if (requested) {
    conformance = requested;
    guideline = inferred && inferred.level === requested ? inferred.guideline : inferred ? inferred.guideline : null;
  } else {
    if (!inferred) {
      throw new Error(
        'einvoice: cannot determine the Factur-X conformance level from the XML GuidelineSpecifiedDocumentContextParameter; ' +
          `pass einvoiceConformance (one of ${FACTURX_CONFORMANCE_LEVELS.join(', ')})`
      );
    }
    conformance = inferred.level;
    guideline = inferred.guideline;
  }
  const fileName = options.einvoiceFileName == null ? FACTURX_FILENAME : String(options.einvoiceFileName).trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.xml$/i.test(fileName)) {
    throw new Error(
      `einvoiceFileName must be a plain .xml file name (letters, digits, dot, dash, underscore; got ${JSON.stringify(options.einvoiceFileName)})`
    );
  }
  const version = options.einvoiceVersion == null ? FACTURX_VERSION : String(options.einvoiceVersion).trim();
  if (!/^\d+\.\d+(?:\.\d+)?$/.test(version)) {
    throw new Error(`einvoiceVersion must be a version string like 1.0 (got ${JSON.stringify(options.einvoiceVersion)})`);
  }
  return {
    einvoice: true,
    xml,
    xmlBytes,
    fileName,
    version,
    conformance,
    guideline,
    afRelationship: 'Alternative',
    mimeType: 'application/xml',
    pdfaPart: EINVOICE_PDFA_PART,
    pdfaConformance: EINVOICE_PDFA_CONFORMANCE,
  };
}

/** Build the deterministic PDF/A-3b + Factur-X XMP packet. */
export function buildEinvoiceXmp(opts = {}) {
  const producer = opts.producer ?? PRODUCER;
  const fileName = opts.fileName || FACTURX_FILENAME;
  const version = opts.version || FACTURX_VERSION;
  const conformance = opts.conformance || 'EN 16931';
  const lines = [
    '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>',
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
    ' <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    '  <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">',
    '   <dc:format>application/pdf</dc:format>',
  ];
  if (opts.title) {
    lines.push(`   <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xmlEscape(opts.title)}</rdf:li></rdf:Alt></dc:title>`);
  }
  if (opts.author) {
    lines.push(`   <dc:creator><rdf:Bag><rdf:li>${xmlEscape(opts.author)}</rdf:li></rdf:Bag></dc:creator>`);
  }
  if (opts.subject) {
    lines.push(`   <dc:description><rdf:Alt><rdf:li xml:lang="x-default">${xmlEscape(opts.subject)}</rdf:li></rdf:Alt></dc:description>`);
  }
  if (opts.creator) {
    lines.push(`   <xmp:CreatorTool>${xmlEscape(opts.creator)}</xmp:CreatorTool>`);
  }
  lines.push(
    `   <pdf:Producer>${xmlEscape(producer)}</pdf:Producer>`,
    `   <xmp:CreateDate>${TAGGED_XMP_DATE}</xmp:CreateDate>`,
    `   <xmp:ModifyDate>${TAGGED_XMP_DATE}</xmp:ModifyDate>`,
    `   <pdfaid:part>${EINVOICE_PDFA_PART}</pdfaid:part>`,
    `   <pdfaid:conformance>${EINVOICE_PDFA_CONFORMANCE}</pdfaid:conformance>`,
    '  </rdf:Description>',
    `  <rdf:Description rdf:about="" xmlns:fx="${FACTURX_NAMESPACE}">`,
    '   <fx:DocumentType>INVOICE</fx:DocumentType>',
    `   <fx:DocumentFileName>${xmlEscape(fileName)}</fx:DocumentFileName>`,
    `   <fx:Version>${xmlEscape(version)}</fx:Version>`,
    `   <fx:ConformanceLevel>${xmlEscape(conformance)}</fx:ConformanceLevel>`,
    '  </rdf:Description>',
    '  <rdf:Description rdf:about="" xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#">',
    '   <pdfaExtension:schemas>',
    '    <rdf:Bag>',
    '     <rdf:li rdf:parseType="Resource">',
    '      <pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema>',
    `      <pdfaSchema:namespaceURI>${FACTURX_NAMESPACE}</pdfaSchema:namespaceURI>`,
    '      <pdfaSchema:prefix>fx</pdfaSchema:prefix>',
    '      <pdfaSchema:property>',
    '       <rdf:Seq>',
    '        <rdf:li rdf:parseType="Resource">',
    '         <pdfaProperty:name>DocumentFileName</pdfaProperty:name>',
    '         <pdfaProperty:valueType>Text</pdfaProperty:valueType>',
    '         <pdfaProperty:category>external</pdfaProperty:category>',
    '         <pdfaProperty:description>name of the embedded XML invoice file</pdfaProperty:description>',
    '        </rdf:li>',
    '        <rdf:li rdf:parseType="Resource">',
    '         <pdfaProperty:name>DocumentType</pdfaProperty:name>',
    '         <pdfaProperty:valueType>Text</pdfaProperty:valueType>',
    '         <pdfaProperty:category>external</pdfaProperty:category>',
    '         <pdfaProperty:description>INVOICE</pdfaProperty:description>',
    '        </rdf:li>',
    '        <rdf:li rdf:parseType="Resource">',
    '         <pdfaProperty:name>Version</pdfaProperty:name>',
    '         <pdfaProperty:valueType>Text</pdfaProperty:valueType>',
    '         <pdfaProperty:category>external</pdfaProperty:category>',
    '         <pdfaProperty:description>Factur-X version</pdfaProperty:description>',
    '        </rdf:li>',
    '        <rdf:li rdf:parseType="Resource">',
    '         <pdfaProperty:name>ConformanceLevel</pdfaProperty:name>',
    '         <pdfaProperty:valueType>Text</pdfaProperty:valueType>',
    '         <pdfaProperty:category>external</pdfaProperty:category>',
    '         <pdfaProperty:description>Factur-X conformance level</pdfaProperty:description>',
    '        </rdf:li>',
    '       </rdf:Seq>',
    '      </pdfaSchema:property>',
    '     </rdf:li>',
    '    </rdf:Bag>',
    '   </pdfaExtension:schemas>',
    '  </rdf:Description>',
    ' </rdf:RDF>',
    '</x:xmpmeta>',
    '<?xpacket end="w"?>'
  );
  return lines.join('\n') + '\n';
}

/**
 * Apply the e-invoice tail to a loaded PDF, in place.
 * @param {import('pdf-lib').PDFDocument} doc
 * @param {object} spec normalizeEinvoiceOptions() output (einvoice: true)
 * @param {object} [meta] { title, author, subject, creator, producer }
 * @returns {object} applied-tail info (finalize adds preflight)
 */
export function applyEinvoiceTail(doc, spec, meta = {}) {
  if (!spec || !spec.einvoice) throw new Error('applyEinvoiceTail requires normalized einvoice options');
  const ctx = doc.context;

  // 1. Embedded invoice XML as an Associated File with /Alternative.
  const specRef = addEmbeddedFile(doc, {
    name: spec.fileName,
    bytes: Buffer.from(spec.xml, 'utf8'),
    mimeType: spec.mimeType || 'application/xml',
    description: `Factur-X invoice (${spec.conformance})`,
    afRelationship: spec.afRelationship || 'Alternative',
  });

  // 2. Deterministic XMP packet: PDF/A-3b identification + Factur-X schema.
  const xmpRef = ctx.nextRef();
  ctx.assign(
    xmpRef,
    PDFRawStream.of(
      ctx.obj({ Type: PDFName.of('Metadata'), Subtype: PDFName.of('XML') }),
      Buffer.from(
        buildEinvoiceXmp({
          title: meta.title || null,
          author: meta.author || null,
          subject: meta.subject || null,
          creator: meta.creator || null,
          producer: meta.producer ?? PRODUCER,
          fileName: spec.fileName,
          version: spec.version,
          conformance: spec.conformance,
        }),
        'utf8'
      )
    )
  );
  doc.catalog.set(PDFName.of('Metadata'), xmpRef);

  // 3. sRGB GTS_PDFA1 output intent (PDF/A-3 archival colour binding).
  const profileRef = ctx.nextRef();
  ctx.assign(profileRef, PDFRawStream.of(ctx.obj({ N: 3 }), loadSrgbProfile()));
  const intentRef = ctx.nextRef();
  ctx.assign(
    intentRef,
    ctx.obj({
      Type: 'OutputIntent',
      S: 'GTS_PDFA1',
      OutputConditionIdentifier: PDFString.of('sRGB'),
      DestOutputProfile: profileRef,
    })
  );
  doc.catalog.set(PDFName.of('OutputIntents'), ctx.obj([intentRef]));

  return {
    applied: true,
    profile: 'Factur-X',
    flavour: 'PDF/A-3b',
    part: EINVOICE_PDFA_PART,
    conformance: EINVOICE_PDFA_CONFORMANCE,
    xmlFileName: spec.fileName,
    xmlVersion: spec.version,
    xmlConformance: spec.conformance,
    xmlGuideline: spec.guideline || null,
    xmlBytes: spec.xmlBytes,
    afRelationship: spec.afRelationship || 'Alternative',
    mimeType: spec.mimeType || 'application/xml',
    outputIntent: 'GTS_PDFA1',
    embeddedFileRef: String(specRef),
    headerVersion: '1.7',
  };
}

/**
 * Structural preflight for the e-invoice claim. Errors fail the standards
 * gate; the external veraPDF + Factur-X gates are mandatory and recorded by
 * the pipeline/receipt.
 * @param {import('pdf-lib').PDFDocument} doc
 * @param {object} spec normalized einvoice options
 * @param {object} [extra] { tail }
 * @returns {{ok: boolean, findings: object[], structure: object}}
 */
export function checkEinvoiceStructure(doc, spec, extra = {}) {
  const ctx = doc.context;
  const claim = 'Factur-X PDF/A-3b';
  const findings = [];
  const add = (severity, code, description, detail) => {
    findings.push({ severity, claim, code, description, detail: detail ?? null });
  };
  const xmp = inspectXmpBytes(doc);
  const fonts = inspectFonts(doc);
  const embedded = inspectEmbeddedFiles(doc);

  if (!doc.catalog.has(PDFName.of('Metadata')) || !xmp) {
    add('error', 'xmp-missing', 'catalog /Metadata XMP packet is missing');
  } else {
    if (!xmp.includes(`<pdfaid:part>${EINVOICE_PDFA_PART}</pdfaid:part>`)) {
      add('error', 'xmp-pdfaid-part', `XMP does not identify pdfaid:part ${EINVOICE_PDFA_PART}`);
    }
    if (!xmp.includes(`<pdfaid:conformance>${EINVOICE_PDFA_CONFORMANCE}</pdfaid:conformance>`)) {
      add('error', 'xmp-pdfaid-conformance', `XMP does not identify PDF/A-3b conformance ${EINVOICE_PDFA_CONFORMANCE}`);
    }
    if (!xmp.includes('<fx:DocumentType>INVOICE</fx:DocumentType>')) {
      add('error', 'xmp-fx-document-type', 'XMP does not declare fx:DocumentType INVOICE');
    }
    if (!xmp.includes(`<fx:DocumentFileName>${xmlEscape(spec.fileName)}</fx:DocumentFileName>`)) {
      add('error', 'xmp-fx-filename', `XMP fx:DocumentFileName does not match ${spec.fileName}`);
    }
    if (!xmp.includes(`<fx:Version>${xmlEscape(spec.version)}</fx:Version>`)) {
      add('error', 'xmp-fx-version', `XMP fx:Version does not match ${spec.version}`);
    }
    if (!xmp.includes(`<fx:ConformanceLevel>${xmlEscape(spec.conformance)}</fx:ConformanceLevel>`)) {
      add('error', 'xmp-fx-conformance', `XMP fx:ConformanceLevel does not match ${spec.conformance}`);
    }
    const schemaOk =
      xmp.includes('pdfaExtension:schemas') &&
      xmp.includes(FACTURX_NAMESPACE) &&
      /<pdfaSchema:prefix>\s*fx\s*<\/pdfaSchema:prefix>/.test(xmp) &&
      ['DocumentType', 'DocumentFileName', 'Version', 'ConformanceLevel'].every((name) =>
        xmp.includes(`<pdfaProperty:name>${name}</pdfaProperty:name>`)
      );
    if (!schemaOk) {
      add(
        'error',
        'xmp-facturx-schema',
        'XMP does not declare the Factur-X extension schema (pdfaExtension:schemas, fx namespace, four properties)'
      );
    }
  }

  // Output intent.
  const intentsVal = doc.catalog.get(PDFName.of('OutputIntents'));
  const intents = intentsVal instanceof PDFRef
    ? ctx.lookupMaybe(intentsVal, PDFArray) || ctx.lookup(intentsVal)
    : intentsVal;
  let firstIntent = null;
  if (intents && typeof intents.size === 'function' && intents.size() > 0) {
    const first = intents.get(0);
    firstIntent = first instanceof PDFRef
      ? ctx.lookupMaybe(first, PDFDict)
      : first && typeof first.get === 'function'
        ? first
        : null;
  }
  const subtype = firstIntent ? String(firstIntent.get(PDFName.of('S')) || '').replace(/^\//, '') : null;
  if (!firstIntent || subtype !== 'GTS_PDFA1' || !firstIntent.has(PDFName.of('DestOutputProfile'))) {
    add('error', 'output-intent', 'PDF/A output intent (GTS_PDFA1 + DestOutputProfile) is missing');
  }

  if (fonts.unembedded.length) {
    add(
      'error',
      'font-not-embedded',
      `font(s) not embedded: ${fonts.unembedded.join(', ')}`,
      { unembedded: fonts.unembedded }
    );
  }
  if (ctx.trailerInfo && ctx.trailerInfo.Encrypt) {
    add('error', 'encrypted', 'PDF/A-3b requires an unencrypted PDF (trailer /Encrypt is present)');
  }
  if (embedded.issues.length) {
    add('error', 'embedded-file-rules', embedded.issues.join('; '), { issues: embedded.issues });
  }
  const invoice = embedded.files.find((f) => f.name === spec.fileName);
  if (!invoice) {
    add('error', 'embedded-invoice', `embedded invoice file ${spec.fileName} is missing from /Names/EmbeddedFiles`);
  } else if (invoice.afRelationship !== 'Alternative') {
    add(
      'error',
      'embedded-relationship',
      `${spec.fileName} must carry /AFRelationship /Alternative (found ${invoice.afRelationship || 'none'})`
    );
  }

  const structure = {
    flavour: 'PDF/A-3b',
    fonts,
    embeddedFiles: { count: embedded.count, files: embedded.files, issues: embedded.issues },
    outputIntent: { subtype, present: !!firstIntent },
    xmp: {
      present: doc.catalog.has(PDFName.of('Metadata')),
      part: EINVOICE_PDFA_PART,
      conformance: EINVOICE_PDFA_CONFORMANCE,
      facturx: true,
    },
    xml: {
      fileName: spec.fileName,
      version: spec.version,
      conformance: spec.conformance,
      guideline: spec.guideline || null,
      bytes: spec.xmlBytes,
      afRelationship: spec.afRelationship || 'Alternative',
    },
  };
  return {
    ok: findings.every((f) => f.severity !== 'error'),
    findings,
    structure,
  };
}
