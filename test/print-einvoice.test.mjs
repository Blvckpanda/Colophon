/**
 * print-einvoice.test.mjs — print (PDF/X-4/X-6) and e-invoice (Factur-X on
 * PDF/A-3b) contracts: option validation, ICC and spot-color handling, XMP,
 * page boxes, preflight, tail application, and the fail-closed validator
 * adapters (with local fake Mustang/PDF/X/veraPDF commands).
 *
 * Pure and synthetic tests need no Chromium. The end-to-end conversion tests
 * skip cleanly when Chromium is unavailable.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFArray, PDFDocument, PDFName } from 'pdf-lib';
import {
  normalizePrintOptions,
  parseSpotColor,
  normalizeSpotColors,
  validateIccProfileBytes,
  buildPrintXmp,
  rewriteSpotColors,
  applyPrintTail,
  checkPrintStructure,
} from '../src/print.js';
import {
  normalizeEinvoiceOptions,
  inferFacturxConformance,
  isCrossIndustryInvoiceXml,
  buildEinvoiceXmp,
  applyEinvoiceTail,
  checkEinvoiceStructure,
} from '../src/einvoice.js';
import {
  parseMustangXml,
  validateWithFacturx,
  probeFacturxValidator,
  validateWithPdfx,
  parseVeraPdfXml,
} from '../src/validator.js';
import { convert } from '../src/pipeline.js';
import { findChromium } from '../src/browser.js';
import { buildReceipt } from '../src/receipt.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));
const skip = findChromium() ? false : 'Chromium not available';

function makeIcc(colorSpace = 'RGB ') {
  const bytes = Buffer.alloc(132);
  bytes.writeUInt32BE(132, 0);
  bytes.write(colorSpace, 16, 'latin1');
  bytes.write('acsp', 36, 'latin1');
  return bytes;
}

const TINY_CII = `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100">
 <rsm:ExchangedDocumentContext>
  <ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>urn:cen.eu:en16931:2017</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter>
 </rsm:ExchangedDocumentContext>
 <rsm:ExchangedDocument><ram:ID>INV-1</ram:ID><ram:TypeCode>380</ram:TypeCode></rsm:ExchangedDocument>
 <rsm:SupplyChainTradeTransaction/>
</rsm:CrossIndustryInvoice>
`;

/* ------------------------------------------------------------ pure options */

test('print options: ICC validation, defaults, pdfx, bleed, conflicts', () => {
  assert.equal(validateIccProfileBytes(makeIcc('RGB ')).channels, 3);
  assert.equal(validateIccProfileBytes(makeIcc('CMYK')).channels, 4);
  assert.throws(() => validateIccProfileBytes(Buffer.alloc(20)), /too short/);
  const bad = makeIcc('RGB ');
  bad.write('xxxx', 36, 'latin1');
  assert.throws(() => validateIccProfileBytes(bad), /acsp/);
  const weird = makeIcc('XYZ ');
  assert.throws(() => validateIccProfileBytes(weird), /not supported/);

  const off = normalizePrintOptions({});
  assert.equal(off.print, false);
  const def = normalizePrintOptions({ print: true });
  assert.equal(def.print, true);
  assert.equal(def.pdfx, 'X-4');
  assert.equal(def.standard, 'PDF/X-4');
  assert.equal(def.bleed, 0.125);
  assert.equal(def.bleedPt, 9);
  assert.equal(def.cropMarks, true);
  assert.equal(def.iccProfile.name, 'sRGB');
  assert.equal(def.iccProfile.channels, 3);
  const x6 = normalizePrintOptions({ print: true, pdfx: 'pdf/x-6', bleed: 0, cropMarks: false });
  assert.equal(x6.pdfx, 'X-6');
  assert.equal(x6.standard, 'PDF/X-6');
  assert.equal(x6.bleedPt, 0);
  assert.equal(x6.cropMarks, false);
  const custom = normalizePrintOptions({
    print: true,
    iccProfile: makeIcc('CMYK').toString('base64'),
    iccProfileName: 'FOGRA39',
  });
  assert.equal(custom.iccProfile.name, 'FOGRA39');
  assert.equal(custom.iccProfile.channels, 4);

  assert.throws(() => normalizePrintOptions({ print: true, pdfx: 'X-9' }), /X-4.*X-6/);
  assert.throws(() => normalizePrintOptions({ print: true, bleed: 3 }), /bleed/);
  assert.throws(() => normalizePrintOptions({ print: true, bleed: -1 }), /bleed/);
  assert.throws(() => normalizePrintOptions({ print: true, pdfa: true }), /cannot combine with pdfa/);
  assert.throws(() => normalizePrintOptions({ print: true, einvoice: true }), /cannot combine with einvoice/);
  assert.throws(() => normalizePrintOptions({ print: true, attachments: [{ name: 'a.txt', data: 'x' }] }), /attachments/);
  assert.throws(() => normalizePrintOptions({ iccProfile: 'not base64!' }), /base64/);
});

test('spot colors: parse strings/objects, validate names and rewrite RG operators', () => {
  const s = parseSpotColor('Brand Red:0,1,0,0:#ff0000');
  assert.equal(s.name, 'Brand Red');
  assert.deepEqual(s.cmyk, [0, 1, 0, 0]);
  assert.equal(s.rgb.r, 1);
  assert.equal(s.hex, '#ff0000');
  const pct = parseSpotColor('Ink:0,100,0,0:#00ff00');
  assert.deepEqual(pct.cmyk, [0, 1, 0, 0]);
  const obj = parseSpotColor({ name: 'Blue', cmyk: [1, 0, 0, 0], rgb: '#0000ff' });
  assert.equal(obj.hex, '#0000ff');
  assert.throws(() => parseSpotColor('Bad:c,m,y,k:#ff0000'), /channel/);
  assert.throws(() => parseSpotColor('Bad:0,1,0,0:red'), /#rgb/);
  assert.throws(() => normalizeSpotColors(['A:0,1,0,0:#ff0000', 'A:0,0,1,0:#00ff00']), /duplicate spot color name/);
  assert.throws(() => normalizeSpotColors(['A:0,1,0,0:#ff0000', 'B:0,0,1,0:#ff0000']), /duplicate spot color rgb/);
  assert.throws(() => parseSpotColor('A/B:0,1,0,0:#ff0000'), /invalid spot color name/);

  const spots = normalizeSpotColors(['Red:0,1,0,0:#ff0000']);
  const src = Buffer.from('(1 0 0 rg) Tj\n1 0 0 rg\n0 0 1 RG\n0.5 0.5 0.5 rg\n', 'latin1');
  const out = rewriteSpotColors(src, spots);
  assert.equal(out.rgbOperators, 3);
  assert.equal(out.replacements, 1);
  assert.deepEqual(out.hits, [1]);
  const text = out.bytes.toString('latin1');
  assert.ok(text.includes('/ColophonSpot0 cs\n1 scn'), 'fill operator rewritten to spot color');
  assert.ok(text.includes('(1 0 0 rg) Tj'), 'string content untouched');
  assert.ok(text.includes('0 0 1 RG'), 'non-matching stroke untouched');
});

/* ---------------------------------------------------------------- XMP/XML */

test('print XMP: PDF/X version, Trapped and title; both standards', () => {
  const x4 = buildPrintXmp({ pdfx: 'X-4', title: 'Press & Co' });
  assert.ok(x4.includes('<pdfxid:GTS_PDFXVersion>PDF/X-4</pdfxid:GTS_PDFXVersion>'));
  assert.ok(x4.includes('<pdf:Trapped>False</pdf:Trapped>'));
  assert.ok(x4.includes('Press &amp; Co'));
  assert.ok(x4.includes('http://www.npes.org/pdfx/ns/id/'));
  const x6 = buildPrintXmp({ standard: 'PDF/X-6', title: 'Six' });
  assert.ok(x6.includes('<pdfxid:GTS_PDFXVersion>PDF/X-6</pdfxid:GTS_PDFXVersion>'));
  assert.ok(!x4.includes('pdfaid'));
});

test('einvoice options: XML root, conformance inference/override, conflicts', () => {
  assert.equal(isCrossIndustryInvoiceXml(TINY_CII), true);
  assert.equal(isCrossIndustryInvoiceXml('<Invoice/>'), false);
  assert.equal(isCrossIndustryInvoiceXml('not xml'), false);
  assert.equal(inferFacturxConformance(TINY_CII).level, 'EN 16931');
  for (const [urn, level] of [
    ['urn:factur-x.eu:1p0:minimum', 'MINIMUM'],
    ['urn:factur-x.eu:1p0:basicwl', 'BASIC WL'],
    ['urn:cen.eu:en16931:2017#compliant#urn:factur-x.eu:1p0:basic', 'BASIC'],
    ['urn:cen.eu:en16931:2017#compliant#urn:factur-x.eu:1p0:extended', 'EXTENDED'],
    ['urn:cen.eu:en16931:2017#compliant#urn:xoev-de:kosit:standard:xrechnung_2.1', 'XRECHNUNG'],
  ]) {
    const xml = `<rsm:CrossIndustryInvoice><ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>${urn}</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter></rsm:CrossIndustryInvoice>`;
    assert.equal(inferFacturxConformance(xml).level, level, urn);
  }

  const off = normalizeEinvoiceOptions({});
  assert.equal(off.einvoice, false);
  const spec = normalizeEinvoiceOptions({ einvoice: true, einvoiceXml: TINY_CII });
  assert.equal(spec.conformance, 'EN 16931');
  assert.equal(spec.fileName, 'factur-x.xml');
  assert.equal(spec.version, '1.0');
  assert.equal(spec.afRelationship, 'Alternative');
  const override = normalizeEinvoiceOptions({
    einvoice: true,
    einvoiceXml: TINY_CII,
    einvoiceConformance: 'basic wl',
    einvoiceFileName: 'zugferd-invoice.xml',
    einvoiceVersion: '1.0.07',
  });
  assert.equal(override.conformance, 'BASIC WL');
  assert.equal(override.fileName, 'zugferd-invoice.xml');
  assert.equal(override.version, '1.0.07');

  assert.throws(() => normalizeEinvoiceOptions({ einvoice: true }), /requires einvoiceXml/);
  assert.throws(() => normalizeEinvoiceOptions({ einvoice: true, einvoiceXml: '<Invoice/>' }), /CrossIndustryInvoice/);
  assert.throws(
    () => normalizeEinvoiceOptions({
      einvoice: true,
      einvoiceXml: '<?xml version="1.0"?><!DOCTYPE foo SYSTEM "http://169.254.169.254/xxe.dtd">' + TINY_CII.replace(/^<\?xml[^>]*\?>\s*/, ''),
    }),
    /DOCTYPE or ENTITY/
  );
  assert.throws(
    () => normalizeEinvoiceOptions({
      einvoice: true,
      einvoiceXml: TINY_CII.replace('</rsm:CrossIndustryInvoice>', '<!ENTITY xxe "boom"></rsm:CrossIndustryInvoice>'),
    }),
    /DOCTYPE or ENTITY/
  );
  assert.equal(
    isCrossIndustryInvoiceXml('<!DOCTYPE foo>' + TINY_CII.replace(/^<\?xml[^>]*\?>\s*/, '')),
    false
  );
  assert.throws(
    () => normalizeEinvoiceOptions({ einvoice: true, einvoiceXml: '<rsm:CrossIndustryInvoice/>' }),
    /cannot determine the Factur-X conformance/
  );
  assert.throws(
    () => normalizeEinvoiceOptions({ einvoice: true, einvoiceXml: TINY_CII, einvoiceConformance: 'NOPE' }),
    /einvoiceConformance must be one of/
  );
  assert.throws(
    () => normalizeEinvoiceOptions({ einvoice: true, einvoiceXml: TINY_CII, einvoiceFileName: '../evil.xml' }),
    /plain \.xml file name/
  );
  assert.throws(() => normalizeEinvoiceOptions({ einvoice: true, einvoiceXml: TINY_CII, print: true }), /cannot combine with print/);
  assert.throws(() => normalizeEinvoiceOptions({ einvoice: true, einvoiceXml: TINY_CII, pdfa: true }), /cannot combine with pdfa/);
  assert.throws(() => normalizeEinvoiceOptions({ einvoice: true, einvoiceXml: TINY_CII, tagged: true }), /cannot combine with tagged/);
  assert.throws(
    () => normalizeEinvoiceOptions({ einvoice: true, einvoiceXml: TINY_CII, attachments: [{ name: 'a.txt', data: 'x' }] }),
    /attachments/
  );
});

test('einvoice XMP: PDF/A-3b identification and Factur-X extension schema', () => {
  const xmp = buildEinvoiceXmp({ fileName: 'factur-x.xml', version: '1.0', conformance: 'EN 16931', title: 'Invoice 1' });
  assert.ok(xmp.includes('<pdfaid:part>3</pdfaid:part>'));
  assert.ok(xmp.includes('<pdfaid:conformance>B</pdfaid:conformance>'));
  assert.ok(xmp.includes('urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#'));
  assert.ok(xmp.includes('<fx:DocumentType>INVOICE</fx:DocumentType>'));
  assert.ok(xmp.includes('<fx:DocumentFileName>factur-x.xml</fx:DocumentFileName>'));
  assert.ok(xmp.includes('<fx:Version>1.0</fx:Version>'));
  assert.ok(xmp.includes('<fx:ConformanceLevel>EN 16931</fx:ConformanceLevel>'));
  assert.ok(xmp.includes('pdfaExtension:schemas'));
  for (const prop of ['DocumentType', 'DocumentFileName', 'Version', 'ConformanceLevel']) {
    assert.ok(xmp.includes(`<pdfaProperty:name>${prop}</pdfaProperty:name>`), `schema declares ${prop}`);
  }
});

/* ------------------------------------------- synthetic document tails */

test('print tail: output intent, page boxes, bleed/crop marks, spot rewrite, preflight', async () => {
  const doc = await PDFDocument.create();
  doc.setTitle('Print synthetic');
  const page = doc.addPage([595.28, 841.89]);
  const contentRef = doc.context.register(
    doc.context.flateStream(
      Buffer.from('1 0 0 rg\n0 0 10 10 re f\n0 0 1 rg\n0 0 5 5 re f\n', 'latin1'),
      {}
    )
  );
  page.node.set(PDFName.of('Contents'), contentRef);
  page.node.set(PDFName.of('Resources'), doc.context.obj({}));

  const spec = normalizePrintOptions({
    print: true,
    bleed: 0.25,
    spotColors: ['Brand:0,1,0,0:#ff0000'],
  });
  const tail = applyPrintTail(doc, spec, { title: 'Print synthetic', bgColor: { r: 0.08, g: 0.09, b: 0.11 } });
  assert.equal(tail.standard, 'PDF/X-4');
  assert.equal(tail.headerVersion, '1.6');
  assert.equal(tail.bleedPt, 18);
  assert.equal(tail.offsetPt, 18 + 9);
  assert.equal(tail.spotColors[0].replacements, 1);
  const preflight = checkPrintStructure(doc, spec, { tail });
  assert.equal(preflight.ok, true, JSON.stringify(preflight.findings));
  assert.ok(!preflight.findings.some((f) => f.severity === 'error'));
  assert.ok(preflight.findings.some((f) => f.code === 'rgb-content' && f.severity === 'warning'));

  const saved = await doc.save({ useObjectStreams: false, updateMetadata: false });
  const text = Buffer.from(saved).toString('latin1');
  assert.match(text, /\/GTS_PDFX/);
  assert.match(text, /\/Separation/);
  assert.match(text, /\/ColorSpace/);
  assert.match(text, /\/Trapped\s*\/False/, 'PDF/X-4 Info dict carries /Trapped /False');
  // Bleed fill must paint inside BleedBox (9 9 631.28 877.89), wrapped in q...Q,
  // leaving the 9pt crop-mark margin clear.
  const firstContentRef = doc.getPages()[0].node.get(PDFName.of('Contents'));
  const firstArr = firstContentRef instanceof PDFArray ? firstContentRef : doc.context.lookup(firstContentRef, PDFArray);
  const bgStream = doc.context.lookup(firstArr.get(0));
  const zlibMod = await import('node:zlib');
  const bgDecoded = zlibMod.inflateSync(Buffer.from(bgStream.contents)).toString('latin1');
  assert.match(bgDecoded, /^q\n0\.08 0\.09 0\.11 rg\n/);
  assert.match(bgDecoded, /9 9 631\.28 877\.89 re\nf\nQ\n$/);
  const pageObj = doc.getPages()[0];
  const media = pageObj.node.get(PDFName.of('MediaBox'));
  const trim = pageObj.node.get(PDFName.of('TrimBox'));
  const bleedBox = pageObj.node.get(PDFName.of('BleedBox'));
  const arr = (v) => (v instanceof PDFArray ? v : doc.context.lookup(v, PDFArray));
  const mediaArr = arr(media);
  const trimArr = arr(trim);
  const bleedArr = arr(bleedBox);
  assert.ok(mediaArr && trimArr && bleedArr);
  assert.equal(mediaArr.size(), 4);
  // 0.25in bleed = 18pt; offset = 18 + 9pt mark margin.
  const numberAt = (a, i) => {
    const item = a.get(i);
    if (typeof item === 'number') return item;
    if (item && typeof item.asNumber === 'function') return item.asNumber();
    if (item && typeof item.value === 'number') return item.value;
    if (item && typeof item.numberValue === 'number') return item.numberValue;
    return Number(item);
  };
  assert.equal(numberAt(trimArr, 0), 27);
  assert.equal(numberAt(trimArr, 1), 27);
  assert.equal(numberAt(bleedArr, 0), 9);
  assert.equal(numberAt(bleedArr, 1), 9);
  assert.ok(numberAt(mediaArr, 2) > 595.28);

  // X-6 tail records PDF/X-6, a 2.0 header version, omits trailer /Info;
  // missing title is an error.
  const doc2 = await PDFDocument.create();
  doc2.setTitle('Will be stripped');
  doc2.addPage([300, 400]);
  const spec6 = normalizePrintOptions({ print: true, pdfx: 'X-6', cropMarks: false });
  const tail6 = applyPrintTail(doc2, spec6, {});
  assert.equal(tail6.headerVersion, '2.0');
  assert.equal(doc2.context.trailerInfo.Info, undefined, 'PDF/X-6 omits trailer /Info without /PieceInfo');
  const pre6 = checkPrintStructure(doc2, spec6, { tail: tail6 });
  assert.equal(pre6.ok, false);
  assert.ok(pre6.findings.some((f) => f.code === 'xmp-title' && f.severity === 'error'));
  assert.equal(tail6.cropMarks, false);
});

test('einvoice tail: embedded Alternative XML, PDF/A-3b output, XMP, preflight', async () => {
  const doc = await PDFDocument.create();
  doc.addPage([595.28, 841.89]);
  const spec = normalizeEinvoiceOptions({ einvoice: true, einvoiceXml: TINY_CII });
  const tail = applyEinvoiceTail(doc, spec, { title: 'Invoice 1' });
  assert.equal(tail.applied, true);
  assert.equal(tail.flavour, 'PDF/A-3b');
  assert.equal(tail.xmlConformance, 'EN 16931');
  assert.equal(tail.afRelationship, 'Alternative');
  const preflight = checkEinvoiceStructure(doc, spec, { tail });
  assert.equal(preflight.ok, true, JSON.stringify(preflight.findings));
  assert.deepEqual(preflight.findings.filter((f) => f.severity === 'error'), []);
  assert.equal(preflight.structure.embeddedFiles.count, 1);
  assert.equal(preflight.structure.embeddedFiles.files[0].name, 'factur-x.xml');
  assert.equal(preflight.structure.embeddedFiles.files[0].afRelationship, 'Alternative');

  const saved = await doc.save({ useObjectStreams: false, updateMetadata: false });
  const text = Buffer.from(saved).toString('latin1');
  assert.match(text, /\/GTS_PDFA1/);
  assert.match(text, /\/AFRelationship\s*\/Alternative/);
  assert.match(text, /<pdfaid:part>3<\/pdfaid:part>/);
  assert.match(text, /<pdfaid:conformance>B<\/pdfaid:conformance>/);
  assert.match(text, /fx:ConformanceLevel/);
  assert.match(text, /application#2Fxml/);

  // A mismatched claim fails preflight (conformance/file name).
  const other = normalizeEinvoiceOptions({ einvoice: true, einvoiceXml: TINY_CII, einvoiceConformance: 'BASIC' });
  const mismatch = checkEinvoiceStructure(doc, other, { tail });
  assert.equal(mismatch.ok, false);
  assert.ok(mismatch.findings.some((f) => f.code === 'xmp-fx-conformance'));
});

/* --------------------------------------------------------- validator fakes */

function writeFakeMustang(dir, name, config = {}) {
  const cfg = JSON.stringify({
    version: '2.5.0',
    valid: true,
    exitCode: null,
    errors: [],
    ...config,
  });
  const script = path.join(dir, name);
  const source = `// fake Mustangproject CLI for tests
const cfg = ${cfg};
const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('Mustangproject ' + cfg.version + '\\n');
  process.exit(0);
}
const errors = cfg.errors.map((e) => '<error>' + e + '</error>').join('');
const xml = '<?xml version="1.0" encoding="UTF-8"?><validation><validator version="' + cfg.version + '"/><summary status="' + (cfg.valid ? 'valid' : 'invalid') + '"/>' +
  (errors ? '<errors>' + errors + '</errors>' : '') + '<notices><notice>A notice</notice></notices></validation>';
process.stdout.write(xml);
process.exit(cfg.exitCode == null ? (cfg.valid ? 0 : 1) : cfg.exitCode);
`;
  fs.writeFileSync(script, source);
  return script;
}

function writeFakePdfx(dir, name, config = {}) {
  const cfg = JSON.stringify({ version: '1.0.0', fail: false, ...config });
  const script = path.join(dir, name);
  const source = `// fake PDF/X validator for tests
const cfg = ${cfg};
const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('pdfx-check ' + cfg.version + '\\n');
  process.exit(0);
}
const vi = args.indexOf('--validate');
const si = args.indexOf('--standard');
const file = vi >= 0 ? args[vi + 1] : '';
const standard = si >= 0 ? args[si + 1] : '';
if (!file || !standard.startsWith('PDF/X-')) {
  process.stderr.write('bad arguments\\n');
  process.exit(2);
}
if (cfg.fail) {
  process.stderr.write('Synthetic PDF/X failure for ' + standard + '\\n');
  process.exit(1);
}
process.stdout.write('OK ' + standard + '\\n');
process.exit(0);
`;
  fs.writeFileSync(script, source);
  return script;
}

function writeFakeVeraPdf(dir, name, config = {}) {
  const cfg = JSON.stringify({ version: '1.30.4', failFlavours: [], ...config });
  const script = path.join(dir, name);
  const source = `// fake veraPDF CLI for tests
const cfg = ${cfg};
const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('veraPDF ' + cfg.version + '\\n');
  process.exit(0);
}
const fi = args.indexOf('-f');
const flavour = fi >= 0 ? args[fi + 1] : '0';
const failed = cfg.failFlavours.includes(flavour) || cfg.failFlavours.includes('*');
const xml = '<?xml version="1.0"?><report><buildInformation><releaseDetails id="core" version="' + cfg.version + '"/></buildInformation>' +
  '<jobs><job><validationReport profileName="PDF/A-3b" statement="' + (failed ? 'not compliant' : 'compliant') + '" isCompliant="' + (failed ? 'false' : 'true') + '">' +
  '<details passedRules="1" failedRules="' + (failed ? 1 : 0) + '" passedChecks="1" failedChecks="' + (failed ? 1 : 0) + '">' +
  (failed ? '<rule specification="ISO 19005-3" clause="6.1" testNumber="1" status="failed" passedChecks="0" failedChecks="1"><description>Synthetic PDF/A-3b failure</description><object>PDDocument</object><test>x</test><check status="failed"><context>root</context></check></rule>' : '') +
  '</details></validationReport></job></jobs></report>';
process.stdout.write(xml);
process.exit(failed ? 1 : 0);
`;
  fs.writeFileSync(script, source);
  return script;
}

test('Mustang XML parser and Factur-X validator gate (pass, fail, missing)', () => {
  const okXml = '<validation><validator version="2.5.0"/><summary status="valid"/></validation>';
  const ok = parseMustangXml(okXml);
  assert.equal(ok.parsed, true);
  assert.equal(ok.valid, true);
  assert.equal(ok.version, '2.5.0');
  const badXml = '<validation><validator version="2.5.0"/><summary status="invalid"/><errors><error>Missing seller</error><error>Bad total</error></errors><notices><notice>FYI</notice></notices></validation>';
  const bad = parseMustangXml(badXml);
  assert.equal(bad.parsed, true);
  assert.equal(bad.valid, false);
  assert.deepEqual(bad.errors, ['Missing seller', 'Bad total']);
  assert.equal(bad.notices[0], 'FYI');
  assert.equal(parseMustangXml('<nope/>').parsed, false);
  assert.equal(parseMustangXml('<validation/>').parsed, false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-facturx-'));
  try {
    const file = path.join(dir, 'doc.pdf');
    fs.writeFileSync(file, '%PDF-1.7\n');
    const pass = writeFakeMustang(dir, 'mustang-pass.mjs', {});
    const probe = probeFacturxValidator({ facturxValidatorPath: pass });
    assert.equal(probe.available, true);
    assert.equal(probe.version, '2.5.0');
    const okRun = validateWithFacturx(file, { facturxValidatorPath: pass });
    assert.equal(okRun.gate, 'fail-closed');
    assert.equal(okRun.ok, true);
    assert.equal(okRun.validator.name, 'Mustangproject');
    assert.equal(okRun.validator.version, '2.5.0');
    assert.equal(okRun.valid, true);

    const fail = writeFakeMustang(dir, 'mustang-fail.mjs', { valid: false, errors: ['Missing seller'] });
    const failRun = validateWithFacturx(file, { facturxValidatorPath: fail });
    assert.equal(failRun.ok, false);
    assert.equal(failRun.valid, false);
    assert.match(failRun.error, /Missing seller/);

    const odd = writeFakeMustang(dir, 'mustang-odd.mjs', { valid: true, exitCode: 3 });
    const oddRun = validateWithFacturx(file, { facturxValidatorPath: odd });
    assert.equal(oddRun.ok, false);
    assert.match(oddRun.error, /exited with code 3/);

    const missing = validateWithFacturx(file, { facturxValidatorPath: path.join(dir, 'missing-tool') });
    assert.equal(missing.ok, false);
    assert.match(missing.error, /not found/);
    assert.equal(probeFacturxValidator({ facturxValidatorPath: path.join(dir, 'missing-tool') }).available, false);

    // Real Mustang-CLI prints its version on --help and exits non-zero on bare --version.
    const helpOnly = path.join(dir, 'mustang-help.mjs');
    fs.writeFileSync(
      helpOnly,
      `const args = process.argv.slice(2);
if (args.includes('--version')) { process.stderr.write('Missing argument for option: version\\n'); process.exit(1); }
if (args.includes('--help')) { process.stdout.write('Mustangproject.org 2.15.0\\n'); process.exit(0); }
process.stdout.write('<?xml version="1.0"?><validation><summary status="valid"/></validation>');
process.exit(0);
`
    );
    const helpProbe = probeFacturxValidator({ facturxValidatorPath: helpOnly });
    assert.equal(helpProbe.available, true);
    assert.equal(helpProbe.version, '2.15.0');
    const helpRun = validateWithFacturx(file, { facturxValidatorPath: helpOnly });
    assert.equal(helpRun.ok, true);
    assert.equal(helpRun.validator.version, '2.15.0');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('optional PDF/X validator gate: unconfigured skips, configured is fail-closed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-pdfx-'));
  try {
    const file = path.join(dir, 'doc.pdf');
    fs.writeFileSync(file, '%PDF-1.7\n');
    const skipped = validateWithPdfx(file, 'PDF/X-4', {});
    assert.equal(skipped.configured, false);
    assert.equal(skipped.skipped, true);
    assert.equal(skipped.ok, true);
    const pass = writeFakePdfx(dir, 'pdfx-pass.mjs', {});
    const ok = validateWithPdfx(file, 'PDF/X-6', { pdfxValidatorPath: pass });
    assert.equal(ok.configured, true);
    assert.equal(ok.ok, true);
    assert.equal(ok.validator.version, '1.0.0');
    const fail = writeFakePdfx(dir, 'pdfx-fail.mjs', { fail: true });
    const bad = validateWithPdfx(file, 'PDF/X-4', { pdfxValidatorPath: fail });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /exited with code 1/);
    assert.equal(bad.findings[0].severity, 'error');
    const missing = validateWithPdfx(file, 'PDF/X-4', { pdfxValidatorPath: path.join(dir, 'missing') });
    assert.equal(missing.ok, false);
    assert.match(missing.error, /not found/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------ browser-backed */

test('print profile end-to-end: PDF/X-4 and X-6 tails and receipts', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-print-e2e-'));
  try {
    const out = path.join(dir, 'print.pdf');
    const result = await convert(path.join(FIXTURES, 'tagged.html'), {
      out,
      profile: 'print',
      title: 'Print test',
      spotColors: ['Brand:0,1,0,0:#ff0000'],
    });
    assert.equal(result.layout, 'flow');
    assert.equal(result.print.applied, true);
    assert.equal(result.print.standard, 'PDF/X-4');
    assert.equal(result.print.preflight.ok, true, JSON.stringify(result.print.preflight));
    assert.equal(result.preflight.ok, true);
    assert.equal(result.standardsValidation.ok, true, JSON.stringify(result.standardsValidation));
    assert.equal(result.standardsValidation.preflightOnly, true);
    assert.equal(result.standardsValidation.validator.name, 'PDF/X preflight');
    assert.equal(result.verification.ok, true);
    const bytes = fs.readFileSync(out);
    const text = bytes.toString('latin1');
    assert.match(text, /^%PDF-1\.6/);
    assert.match(text, /\/GTS_PDFX/);
    assert.match(text, /\/Trapped\s*\/False/);
    assert.match(text, /\/TrimBox/);
    assert.match(text, /\/BleedBox/);
    assert.match(text, /pdfxid:GTS_PDFXVersion>PDF\/X-4/);

    const receipt = buildReceipt(result, { input: 'tagged.html' });
    assert.equal(receipt.status, 'passed');
    assert.equal(receipt.standards.print.applied, true);
    assert.equal(receipt.standards.print.standard, 'PDF/X-4');
    assert.ok(receipt.checks.some((c) => c.id === 'print' && c.ok === true));
    assert.ok(receipt.checks.some((c) => c.id === 'preflight' && c.ok === true));
    assert.equal(receipt.preflight.ok, true);

    const x6 = await convert(path.join(FIXTURES, 'tagged.html'), {
      out: path.join(dir, 'x6.pdf'),
      profile: 'print',
      pdfx: 'X-6',
      bleed: 0,
      cropMarks: false,
      title: 'Print X6',
    });
    assert.equal(x6.print.standard, 'PDF/X-6');
    assert.equal(x6.standardsValidation.ok, true, JSON.stringify(x6.standardsValidation));
    const x6Text = fs.readFileSync(x6.master).toString('latin1');
    assert.match(x6Text, /^%PDF-2\.0/);
    assert.doesNotMatch(x6Text, /\/Info\s+\d+\s+0\s+R/);

    // Regression: HTML containing an <img> XObject stream must not throw
    // "Expected instance of PDFDict, but got instance of PDFRawStream".
    const imgSrc = path.join(dir, 'with-image.html');
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    fs.writeFileSync(imgSrc, `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Image Print</title></head><body><h1>Brochure</h1><img src="${tinyPng}" alt="dot" width="16" height="16"></body></html>`);
    const withImg = await convert(imgSrc, {
      out: path.join(dir, 'print-img.pdf'),
      profile: 'print',
      title: 'Image Print',
    });
    assert.equal(withImg.verification.ok, true, JSON.stringify(withImg.standardsValidation));
    assert.equal(withImg.print.preflight.ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('einvoice profile end-to-end: embedded Factur-X XML with both validator gates', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-einvoice-e2e-'));
  try {
    const vera = writeFakeVeraPdf(dir, 'vera.mjs', {});
    const mustang = writeFakeMustang(dir, 'mustang.mjs', {});
    const out = path.join(dir, 'invoice.pdf');
    const result = await convert(path.join(FIXTURES, 'tagged.html'), {
      out,
      profile: 'einvoice',
      einvoiceXml: TINY_CII,
      title: 'Invoice test',
      validatorPath: vera,
      facturxValidatorPath: mustang,
    });
    assert.equal(result.layout, 'flow');
    assert.equal(result.einvoice.applied, true);
    assert.equal(result.einvoice.flavour, 'PDF/A-3b');
    assert.equal(result.einvoice.xmlConformance, 'EN 16931');
    assert.equal(result.einvoice.preflight.ok, true, JSON.stringify(result.einvoice.preflight));
    assert.equal(result.verification.ok, true, JSON.stringify(result.standardsValidation));
    assert.equal(result.standardsValidation.ok, true);
    assert.equal(result.standardsValidation.validator.name, 'veraPDF');
    assert.equal(result.standardsValidation.claims[0].flavour, '3b');
    assert.equal(result.standardsValidation.additionalValidators.length, 1);
    assert.equal(result.standardsValidation.additionalValidators[0].ok, true);
    assert.equal(result.standardsValidation.additionalValidators[0].validator.name, 'Mustangproject');

    const bytes = fs.readFileSync(out);
    const text = bytes.toString('latin1');
    assert.match(text, /^%PDF-1\.7/);
    assert.match(text, /\/GTS_PDFA1/);
    assert.match(text, /\/AFRelationship\s*\/Alternative/);
    assert.match(text, /pdfaid:part>3</);
    assert.match(text, /fx:DocumentFileName>factur-x\.xml</);

    const receipt = buildReceipt(result, { input: 'tagged.html' });
    assert.equal(receipt.status, 'passed');
    assert.equal(receipt.standards.einvoice.applied, true);
    assert.equal(receipt.standards.einvoice.afRelationship, 'Alternative');
    assert.ok(receipt.checks.some((c) => c.id === 'einvoice' && c.ok === true));
    assert.ok(receipt.checks.some((c) => c.id === 'standards-validation' && c.ok === true));
    const valCheck = receipt.checks.find((c) => c.id === 'standards-validation');
    assert.match(valCheck.detail, /PDF\/A-3b compliant/);
    assert.match(valCheck.detail, /Mustangproject 2\.5\.0: Factur-X valid/);

    // Fail-closed: a rejected Factur-X validation fails verification.
    const failing = writeFakeMustang(dir, 'mustang-fail.mjs', { valid: false, errors: ['Bad total'] });
    const bad = await convert(path.join(FIXTURES, 'tagged.html'), {
      out: path.join(dir, 'bad.pdf'),
      profile: 'einvoice',
      einvoiceXml: TINY_CII,
      title: 'Invoice bad',
      validatorPath: vera,
      facturxValidatorPath: failing,
    });
    assert.equal(bad.verification.ok, false);
    assert.equal(bad.standardsValidation.ok, false);
    assert.match(bad.standardsValidation.error, /Factur-X|Bad total/);
    assert.ok(fs.existsSync(bad.master), 'artifact written for diagnosis');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PDF/X external validator failure fails verification when configured', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-pdfx-gate-'));
  try {
    const fail = writeFakePdfx(dir, 'pdfx-fail.mjs', { fail: true });
    const result = await convert(path.join(FIXTURES, 'tagged.html'), {
      out: path.join(dir, 'print.pdf'),
      profile: 'print',
      pdfxValidatorPath: fail,
      title: 'Print gate',
    });
    assert.equal(result.print.preflight.ok, true);
    assert.equal(result.standardsValidation.ok, false);
    assert.equal(result.standardsValidation.validatorOk, false);
    assert.equal(result.standardsValidation.preflightOnly, false);
    assert.equal(result.verification.ok, false);
    assert.match(result.standardsValidation.error, /exited with code 1|PDF\/X/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
