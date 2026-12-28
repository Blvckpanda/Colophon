/**
 * print.js — the print-production tail: `--profile print` (PDF/X-4 / PDF/X-6).
 *
 * A print contract is more than a metadata stamp. What this module owns:
 *
 *   - Output intent: a `/OutputIntents` entry with subtype `GTS_PDFX`, bound
 *     to an ICC profile (the vendored 456-byte sRGB characterization by
 *     default, or a caller-supplied ICC profile) and a valid ICC header.
 *   - PDF/X identification in XMP: `pdfxid:GTS_PDFXVersion` (PDF/X-4 or
 *     PDF/X-6), `pdf:Trapped`, deterministic dates/producer and dc:title.
 *     PDF/X-6 requires a `%PDF-2.0` header (written by finalize.js).
 *   - Page geometry: MediaBox expands by bleed + crop-mark margin, TrimBox is
 *     the original sheet, BleedBox is trim + bleed. Crop marks are drawn in
 *     DeviceCMYK black outside the bleed area; an optional page background
 *     fills the bleed area.
 *   - Spot colors: configured exact RGB colors are mapped to PDF Separation
 *     color spaces with a DeviceCMYK alternate; content-stream `rg`/`RG`
 *     operators within tolerance are rewritten to the spot colorspace.
 *   - Structural preflight: errors (missing/wrong XMP identifiers, missing
 *     GTS_PDFX output intent, unembedded fonts, encryption, missing/invalid
 *     page boxes) fail the standards gate; warnings (unconverted DeviceRGB
 *     content, transparency, unused configured spot colors, RGB content with
 *     a CMYK output intent) are recorded in the result and receipt.
 *
 * The tail is applied by finalize.js only on the flow path (like the other
 * standards tails). PDF/X-4 uses a `%PDF-1.6` header (ISO 15930-7); PDF/X-6
 * upgrades to `%PDF-2.0` (ISO 15930-9). The structural preflight is always
 * recorded; an external PDF/X validator is optional (`--pdfx-validator`) and
 * fail-closed when configured.
 */
import zlib from 'node:zlib';
import {
  PDFArray,
  PDFDict,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFString,
} from 'pdf-lib';
import { PRODUCER } from './brand.js';
import { loadSrgbProfile, TAGGED_XMP_DATE } from './tagged.js';
import { inspectFonts, stripTrailerInfo } from './pdf2.js';

export const PDFX_STANDARDS = Object.freeze(['X-4', 'X-6']);
export const PRINT_DEFAULT_PDFX = 'X-4';
export const PRINT_DEFAULT_BLEED_IN = 0.125;
export const PRINT_MAX_BLEED_IN = 2;
export const PRINT_MARK_MARGIN_PT = 9;
export const PRINT_MAX_SPOT_COLORS = 32;
export const PRINT_OUTPUT_INTENT = 'GTS_PDFX';
export const PRINT_XMP_NS = 'http://www.npes.org/pdfx/ns/id/';
export const SPOT_RGB_TOLERANCE = 0.005;

const PDF_NUMBER = (n) => {
  const r = Math.round(n * 10000) / 10000;
  return Object.is(r, -0) ? '0' : String(r);
};

function xmlEscape(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

/** Normalize a PDF/X naming variant to `X-4` / `X-6`. */
export function normalizePdfxVersion(value) {
  const raw = String(value ?? '').trim().toUpperCase();
  if (raw === 'X-4' || raw === 'PDF/X-4') return 'X-4';
  if (raw === 'X-6' || raw === 'PDF/X-6') return 'X-6';
  throw new Error(`pdfx must be "X-4" or "X-6" (got ${JSON.stringify(value)})`);
}

export function pdfxLabel(version) {
  return version === 'X-6' ? 'PDF/X-6' : 'PDF/X-4';
}

/**
 * Validate ICC profile bytes: length, declared size, `acsp` signature and a
 * supported device colour space (RGB, CMYK or GRAY). Returns the channel count
 * written into the embedded profile stream's `/N`.
 * @param {Buffer|Uint8Array} bytes
 * @returns {{channels: number, colorSpace: string}}
 */
export function validateIccProfileBytes(bytes) {
  if (!bytes || typeof bytes.length !== 'number') {
    throw new Error('ICC profile must be bytes');
  }
  if (bytes.length < 128) {
    throw new Error('ICC profile is too short (a valid header is at least 128 bytes)');
  }
  const buf = Buffer.from(bytes.buffer ? bytes : Buffer.from(bytes));
  const declared = buf.readUInt32BE(0);
  if (declared < 128 || declared > buf.length) {
    throw new Error(`ICC profile header declares ${declared} bytes but ${buf.length} were supplied`);
  }
  const signature = buf.subarray(36, 40).toString('latin1');
  if (signature !== 'acsp') {
    throw new Error(`ICC profile signature is not "acsp" (got ${JSON.stringify(signature)})`);
  }
  const colorSpace = buf.subarray(16, 20).toString('latin1');
  const channels = colorSpace === 'RGB ' ? 3 : colorSpace === 'CMYK' ? 4 : colorSpace === 'GRAY' ? 1 : null;
  if (!channels) {
    throw new Error(
      `ICC profile colour space ${JSON.stringify(colorSpace)} is not supported (RGB, CMYK or GRAY)`
    );
  }
  return { channels, colorSpace: colorSpace.trim() };
}

function parseChannel(value, label) {
  const n = Number(String(value).trim());
  if (!Number.isFinite(n)) throw new Error(`spot color ${label} channel must be a number`);
  if (n < 0) throw new Error(`spot color ${label} channel must be between 0 and 1 (or 0 and 100)`);
  return n;
}

function parseHexRgb(value) {
  const s = String(value ?? '').trim().toLowerCase();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(s);
  if (!hex) throw new Error(`spot color rgb must be #rgb or #rrggbb (got ${JSON.stringify(value)})`);
  const h = hex[1].length === 3 ? hex[1].split('').map((c) => c + c).join('') : hex[1];
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  return { r: round4(r), g: round4(g), b: round4(b), hex: `#${h}` };
}

function validSpotName(name) {
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 64) return null;
  if (/[\x00-\x1f\x7f()<>\[\]{}\/%#]/.test(trimmed)) return null;
  return trimmed;
}

/**
 * Parse one spot color entry: either the CLI string form
 * `Name:c,m,y,k:#rrggbb` or an object `{ name, cmyk: [c,m,y,k], rgb: '#rrggbb' }`.
 * CMYK values may be fractions 0..1 or percentages 0..100 (if any value is
 * greater than 1 the whole set is read as percentages).
 * @param {string|object} entry
 * @returns {{name: string, cmyk: number[], rgb: {r:number,g:number,b:number}, hex: string}}
 */
export function parseSpotColor(entry) {
  let name;
  let cmykRaw;
  let rgbRaw;
  if (typeof entry === 'string') {
    const text = entry.trim();
    const lastColon = text.lastIndexOf(':');
    const firstColon = text.indexOf(':');
    if (firstColon <= 0 || lastColon === firstColon) {
      throw new Error(`invalid spot color ${JSON.stringify(entry)}; expected Name:c,m,y,k:#rrggbb`);
    }
    name = text.slice(0, firstColon).trim();
    const rest = text.slice(firstColon + 1, lastColon);
    rgbRaw = text.slice(lastColon + 1).trim();
    cmykRaw = rest.split(',').map((v) => parseChannel(v, name));
  } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
    name = entry.name;
    const cmyk = entry.cmyk;
    if (Array.isArray(cmyk)) cmykRaw = cmyk.map((v) => parseChannel(v, name));
    else if (typeof cmyk === 'string') cmykRaw = cmyk.split(',').map((v) => parseChannel(v, name));
    else if (cmyk && typeof cmyk === 'object') {
      cmykRaw = ['c', 'm', 'y', 'k'].map((k) => parseChannel(cmyk[k], name));
    } else throw new Error(`spot color "${name}" needs cmyk values`);
    rgbRaw = entry.rgb ?? entry.hex;
  } else {
    throw new Error('spot color entry must be a string or an object');
  }
  const cleanName = validSpotName(name);
  if (!cleanName) {
    throw new Error(
      `invalid spot color name ${JSON.stringify(name)} (non-empty, at most 64 chars, no path/name delimiters)`
    );
  }
  if (!Array.isArray(cmykRaw) || cmykRaw.length !== 4) {
    throw new Error(`spot color "${cleanName}" needs exactly four CMYK channels`);
  }
  if (cmykRaw.some((v) => v < 0 || v > 100)) {
    throw new Error(`spot color "${cleanName}" CMYK channels must be between 0 and 1 (or 0 and 100)`);
  }
  const asPercent = cmykRaw.some((v) => v > 1);
  const cmyk = cmykRaw.map((v) => round4(asPercent ? v / 100 : v));
  const rgb = parseHexRgb(rgbRaw);
  return { name: cleanName, cmyk, rgb: { r: rgb.r, g: rgb.g, b: rgb.b }, hex: rgb.hex };
}

/**
 * Validate and normalize a spot color list (strings or objects). Duplicate
 * names or RGB colors are refused: either would make the rewrite ambiguous.
 */
export function normalizeSpotColors(list) {
  if (list == null || list === '') return [];
  const entries = Array.isArray(list) ? list : [list];
  if (entries.length > PRINT_MAX_SPOT_COLORS) {
    throw new Error(`at most ${PRINT_MAX_SPOT_COLORS} spot colors may be configured`);
  }
  const out = [];
  const names = new Set();
  const rgbHexes = new Set();
  for (let i = 0; i < entries.length; i++) {
    let parsed;
    try {
      parsed = parseSpotColor(entries[i]);
    } catch (e) {
      throw new Error(`spotColors[${i}]: ${e && e.message ? e.message : e}`);
    }
    if (names.has(parsed.name)) throw new Error(`duplicate spot color name: ${parsed.name}`);
    if (rgbHexes.has(parsed.hex)) throw new Error(`duplicate spot color rgb: ${parsed.hex}`);
    names.add(parsed.name);
    rgbHexes.add(parsed.hex);
    out.push(parsed);
  }
  return out;
}

function normalizeIccOption(options) {
  if (options.iccProfile == null) {
    const bytes = loadSrgbProfile();
    const info = validateIccProfileBytes(bytes);
    return {
      base64: bytes.toString('base64'),
      bytes,
      name: options.iccProfileName ? String(options.iccProfileName) : 'sRGB',
      description: options.iccProfileName ? String(options.iccProfileName) : 'sRGB IEC61966-2.1',
      channels: info.channels,
      colorSpace: info.colorSpace,
    };
  }
  if (typeof options.iccProfile !== 'string' || !options.iccProfile.trim()) {
    throw new Error('iccProfile must be a base64-encoded ICC profile string');
  }
  const clean = options.iccProfile.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) {
    throw new Error('iccProfile is not valid base64');
  }
  const bytes = Buffer.from(clean, 'base64');
  const info = validateIccProfileBytes(bytes);
  const name = options.iccProfileName != null ? String(options.iccProfileName).trim() : 'Custom';
  if (!name) throw new Error('iccProfileName must be non-empty when provided');
  return {
    base64: clean,
    bytes,
    name,
    description: name,
    channels: info.channels,
    colorSpace: info.colorSpace,
  };
}

/**
 * Validate and normalize print-profile options. Pure; throws with a clear
 * message on bad values or conflicting claims. Called before any render work
 * by convert() and the CLI.
 * @param {object} options
 * @returns {object} normalized print spec (with `print: false` when inactive)
 */
export function normalizePrintOptions(options = {}) {
  if (options.print != null && typeof options.print !== 'boolean') {
    throw new Error('print must be a boolean');
  }
  if (options.cropMarks != null && typeof options.cropMarks !== 'boolean') {
    throw new Error('cropMarks must be a boolean');
  }
  const flagged =
    options.print === true ||
    options.profile === 'print' ||
    options.pdfx != null ||
    options.bleed != null ||
    options.cropMarks != null ||
    options.iccProfile != null ||
    options.iccProfileName != null ||
    (Array.isArray(options.spotColors) ? options.spotColors.length > 0 : options.spotColors != null);
  if (!flagged) {
    return {
      print: false,
      pdfx: null,
      standard: null,
      bleed: 0,
      bleedPt: 0,
      cropMarks: false,
      iccProfile: null,
      spotColors: [],
    };
  }
  if (options.einvoice === true || options.einvoiceXml != null || options.profile === 'einvoice') {
    throw new Error('print cannot combine with einvoice: pick one standards contract (PDF/X print or Factur-X e-invoice)');
  }
  if (options.pdfa) throw new Error('print cannot combine with pdfa (PDF/A-2b): pick one standards contract');
  if (options.pdfa4) throw new Error('print cannot combine with pdfa4 (PDF/A-4): pick one standards contract');
  if (options.tagged) throw new Error('print cannot combine with tagged (PDF/UA-1): pick one standards contract');
  if (options.tagged2) throw new Error('print cannot combine with tagged2 (PDF/UA-2): pick one standards contract');
  if (Array.isArray(options.attachments) && options.attachments.length) {
    throw new Error('print cannot combine with attachments: embedded files belong to the PDF 2.0 pack');
  }
  const pdfx = normalizePdfxVersion(options.pdfx ?? PRINT_DEFAULT_PDFX);
  let bleed = options.bleed ?? PRINT_DEFAULT_BLEED_IN;
  if (typeof bleed === 'string') bleed = Number(bleed);
  if (typeof bleed !== 'number' || !Number.isFinite(bleed) || bleed < 0 || bleed > PRINT_MAX_BLEED_IN) {
    throw new Error(`bleed must be a number of inches between 0 and ${PRINT_MAX_BLEED_IN} (got ${JSON.stringify(options.bleed)})`);
  }
  const cropMarks = options.cropMarks ?? true;
  const iccProfile = normalizeIccOption(options);
  const spotColors = normalizeSpotColors(options.spotColors);
  return {
    print: true,
    pdfx,
    standard: pdfxLabel(pdfx),
    bleed: round4(bleed),
    bleedPt: round4(bleed * 72),
    cropMarks,
    iccProfile,
    spotColors,
  };
}

/** Build the deterministic PDF/X XMP packet. */
export function buildPrintXmp(opts = {}) {
  const producer = opts.producer ?? PRODUCER;
  const standard = opts.standard || pdfxLabel(normalizePdfxVersion(opts.pdfx || PRINT_DEFAULT_PDFX));
  const lines = [
    '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>',
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
    ' <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    '  <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:pdfxid="http://www.npes.org/pdfx/ns/id/">',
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
    '   <pdf:Trapped>False</pdf:Trapped>',
    `   <pdfxid:GTS_PDFXVersion>${standard}</pdfxid:GTS_PDFXVersion>`,
    '  </rdf:Description>',
    ' </rdf:RDF>',
    '</x:xmpmeta>',
    '<?xpacket end="w"?>'
  );
  return lines.join('\n') + '\n';
}

/* ------------------------------------------------------ content streams */

function filterNames(value) {
  if (!value) return [];
  if (value instanceof PDFArray) {
    const names = [];
    for (let i = 0; i < value.size(); i++) {
      const item = value.get(i);
      if (item instanceof PDFName) names.push(String(item).replace(/^\//, ''));
      else if (item && typeof item === 'object' && typeof item.decodeText === 'function') names.push(item.decodeText());
    }
    return names;
  }
  if (value instanceof PDFName) return [String(value).replace(/^\//, '')];
  return [];
}

/** Decode a raw page content stream to bytes, or null when unsupported. */
function decodedStreamBytes(stream) {
  if (!stream || !stream.contents) return null;
  const raw = Buffer.from(stream.contents);
  const filters = filterNames(stream.dict && stream.dict.get(PDFName.of('Filter')));
  if (!filters.length) return raw;
  if (filters.length === 1 && filters[0] === 'FlateDecode') {
    try {
      return zlib.inflateSync(raw);
    } catch {
      // PDFFlateStream instances hold decoded bytes; parsed streams inflate.
      return raw;
    }
  }
  return null;
}

function isDelimiter(byte) {
  return (
    byte === 0x28 || byte === 0x29 || byte === 0x3c || byte === 0x3e || byte === 0x5b ||
    byte === 0x5d || byte === 0x7b || byte === 0x7d || byte === 0x2f || byte === 0x25
  );
}

function isWhitespace(byte) {
  return byte === 0x00 || byte === 0x09 || byte === 0x0a || byte === 0x0c || byte === 0x0d || byte === 0x20;
}

/**
 * Tokenize a PDF content stream, preserving each token's byte span so a
 * selective rewrite leaves every other byte (and string) untouched.
 */
function tokenizeContent(buf) {
  const tokens = [];
  const len = buf.length;
  let i = 0;
  const push = (type, start, end, extra = {}) => tokens.push({ type, start, end, ...extra });
  while (i < len) {
    const b = buf[i];
    if (isWhitespace(b)) { i++; continue; }
    if (b === 0x25) { // % comment
      while (i < len && buf[i] !== 0x0a && buf[i] !== 0x0d) i++;
      continue;
    }
    if (b === 0x28) { // ( literal string )
      const start = i;
      let depth = 1;
      i++;
      while (i < len && depth > 0) {
        const c = buf[i];
        if (c === 0x5c) { i += 2; continue; }
        if (c === 0x28) depth++;
        else if (c === 0x29) depth--;
        i++;
      }
      push('string', start, Math.min(i, len));
      continue;
    }
    if (b === 0x3c) {
      if (buf[i + 1] === 0x3c) { push('punct', i, i + 2); i += 2; continue; }
      const start = i;
      i++;
      while (i < len && buf[i] !== 0x3e) i++;
      if (i < len) i++;
      push('string', start, i);
      continue;
    }
    if (b === 0x3e && buf[i + 1] === 0x3e) { push('punct', i, i + 2); i += 2; continue; }
    if (b === 0x5b || b === 0x5d || b === 0x7b || b === 0x7d || b === 0x3e) {
      push('punct', i, i + 1);
      i++;
      continue;
    }
    if (b === 0x2f) { // /Name
      const start = i;
      i++;
      while (i < len && !isWhitespace(buf[i]) && !isDelimiter(buf[i])) i++;
      push('name', start, i, { value: buf.subarray(start + 1, i).toString('latin1') });
      continue;
    }
    if (b === 0x2b || b === 0x2d || b === 0x2e || (b >= 0x30 && b <= 0x39)) {
      const start = i;
      i++;
      while (i < len && !isWhitespace(buf[i]) && !isDelimiter(buf[i])) i++;
      const text = buf.subarray(start, i).toString('latin1');
      if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)) {
        push('number', start, i, { number: Number(text) });
      } else {
        push('operator', start, i, { value: text });
      }
      continue;
    }
    const start = i;
    i++;
    while (i < len && !isWhitespace(buf[i]) && !isDelimiter(buf[i])) i++;
    push('operator', start, i, { value: buf.subarray(start, i).toString('latin1') });
  }
  return tokens;
}

function spotForRgb(spots, r, g, b) {
  for (let i = 0; i < spots.length; i++) {
    const s = spots[i];
    if (
      Math.abs(r - s.rgb.r) <= SPOT_RGB_TOLERANCE &&
      Math.abs(g - s.rgb.g) <= SPOT_RGB_TOLERANCE &&
      Math.abs(b - s.rgb.b) <= SPOT_RGB_TOLERANCE
    ) {
      return { index: i, spot: s };
    }
  }
  return null;
}

/**
 * Rewrite matching DeviceRGB `rg`/`RG` operators to Separation spot colors.
 * Pure over the supplied bytes; returns the rewritten buffer and counts.
 */
export function rewriteSpotColors(buf, spotColors) {
  const spots = Array.isArray(spotColors) ? spotColors : [];
  const source = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  const tokens = tokenizeContent(source);
  const chunks = [];
  const hits = new Array(spots.length).fill(0);
  let last = 0;
  let rgbOperators = 0;
  let replacements = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== 'operator' || (t.value !== 'rg' && t.value !== 'RG')) continue;
    const a = tokens[i - 3];
    const b = tokens[i - 2];
    const c = tokens[i - 1];
    if (!a || !b || !c || a.type !== 'number' || b.type !== 'number' || c.type !== 'number') continue;
    rgbOperators++;
    if (!spots.length) continue;
    const match = spotForRgb(spots, a.number, b.number, c.number);
    if (!match) continue;
    chunks.push(source.subarray(last, a.start));
    const stroke = t.value === 'RG';
    const text = `/${'ColophonSpot'}${match.index} ${stroke ? 'CS' : 'cs'}\n1 ${stroke ? 'SCN' : 'scn'}\n`;
    chunks.push(Buffer.from(text, 'latin1'));
    last = t.end;
    replacements++;
    hits[match.index]++;
  }
  chunks.push(source.subarray(last));
  return {
    bytes: Buffer.concat(chunks),
    rgbOperators,
    replacements,
    hits,
  };
}

function pageContentEntries(doc, page) {
  const ctx = doc.context;
  const val = page.node.get(PDFName.of('Contents'));
  if (val === undefined) return [];
  if (val instanceof PDFRef) {
    const resolved = ctx.lookup(val);
    if (resolved instanceof PDFArray) {
      const out = [];
      for (let i = 0; i < resolved.size(); i++) out.push(resolved.get(i));
      return out;
    }
    return [val];
  }
  if (val instanceof PDFArray) {
    const out = [];
    for (let i = 0; i < val.size(); i++) out.push(val.get(i));
    return out;
  }
  return [val];
}

function resolveStream(doc, entry) {
  const ctx = doc.context;
  if (entry instanceof PDFRef) {
    try {
      return ctx.lookup(entry) || null;
    } catch {
      return null;
    }
  }
  return entry && entry.dict ? entry : null;
}

function setPageContents(doc, page, entries) {
  const ctx = doc.context;
  if (!entries.length) return;
  if (entries.length === 1) page.node.set(PDFName.of('Contents'), entries[0]);
  else page.node.set(PDFName.of('Contents'), ctx.obj(entries));
}

function addContentStream(doc, bytes) {
  return doc.context.register(doc.context.flateStream(Buffer.from(bytes, 'latin1'), {}));
}

/* --------------------------------------------------------------- the tail */

/**
 * Apply the print tail to a loaded PDF document, in place.
 * @param {import('pdf-lib').PDFDocument} doc
 * @param {object} spec normalizePrintOptions() output (print: true)
 * @param {object} [meta] { title, author, subject, creator, bgColor, producer }
 * @returns {object} applied-tail info (without preflight; finalize adds it)
 */
export function applyPrintTail(doc, spec, meta = {}) {
  if (!spec || !spec.print) throw new Error('applyPrintTail requires normalized print options');
  const ctx = doc.context;
  const standard = spec.standard || pdfxLabel(spec.pdfx);
  const offset = round4(spec.bleedPt + (spec.cropMarks ? PRINT_MARK_MARGIN_PT : 0));
  const markMargin = spec.cropMarks ? PRINT_MARK_MARGIN_PT : 0;

  // 1. XMP packet (replaces Chromium's own metadata stream).
  const xmpRef = ctx.nextRef();
  ctx.assign(
    xmpRef,
    PDFRawStream.of(
      ctx.obj({ Type: PDFName.of('Metadata'), Subtype: PDFName.of('XML') }),
      Buffer.from(buildPrintXmp({ ...meta, pdfx: spec.pdfx, standard }), 'utf8')
    )
  );
  doc.catalog.set(PDFName.of('Metadata'), xmpRef);

  // 2. GTS_PDFX output intent with the embedded ICC profile.
  const profileRef = ctx.nextRef();
  ctx.assign(
    profileRef,
    PDFRawStream.of(ctx.obj({ N: spec.iccProfile.channels }), Buffer.from(spec.iccProfile.bytes))
  );
  const condition = String(spec.iccProfile.name || 'sRGB').replace(/[^\x20-\x7E]/g, '?').slice(0, 63);
  const intentRef = ctx.nextRef();
  ctx.assign(
    intentRef,
    ctx.obj({
      Type: 'OutputIntent',
      S: PRINT_OUTPUT_INTENT,
      OutputConditionIdentifier: PDFString.of(condition),
      Info: PDFString.of(String(spec.iccProfile.description || condition).replace(/[^\x20-\x7E]/g, '?').slice(0, 127)),
      RegistryName: PDFString.of('http://www.color.org'),
      DestOutputProfile: profileRef,
    })
  );
  doc.catalog.set(PDFName.of('OutputIntents'), ctx.obj([intentRef]));

  // 3. Spot color resources (one Separation colorspace per configured color).
  const spotResources = [];
  for (let i = 0; i < spec.spotColors.length; i++) {
    const spot = spec.spotColors[i];
    const fn = ctx.obj({
      FunctionType: 2,
      Domain: [0, 1],
      C0: [0, 0, 0, 0],
      C1: spot.cmyk,
      N: 1,
    });
    const fnRef = ctx.register(fn);
    const separation = ctx.obj([
      PDFName.of('Separation'),
      PDFName.of(String(spot.name).replace(/[^\x20-\x7E]/g, ' ')),
      PDFName.of('DeviceCMYK'),
      fnRef,
    ]);
    spotResources.push({ key: `ColophonSpot${i}`, separation, spot });
  }

  const stats = {
    replacements: 0,
    rgbOperators: 0,
    hits: new Array(spec.spotColors.length).fill(0),
    pages: 0,
  };

  // 4. Per page: rewrite spot colors, translate, expand boxes, bleed fill,
  //    crop marks.
  for (const page of doc.getPages()) {
    stats.pages++;
    const width = page.getWidth();
    const height = page.getHeight();
    let entries = pageContentEntries(doc, page);

    if (spotResources.length) {
      if (!entries.length) {
        // No content stream to rewrite, but keep the colorspace resource and
        // counts consistent (configured spot colors stay visible to preflight).
      }
      let resources = page.node.Resources ? page.node.Resources() : null;
      if (!resources) {
        resources = ctx.obj({});
        page.node.set(PDFName.of('Resources'), resources);
      }
      const csVal = resources.get(PDFName.of('ColorSpace'));
      let colorSpaces = csVal instanceof PDFRef ? ctx.lookupMaybe(csVal, PDFDict) : csVal instanceof PDFDict ? csVal : null;
      if (!colorSpaces) {
        colorSpaces = ctx.obj({});
        resources.set(PDFName.of('ColorSpace'), colorSpaces);
      }
      for (const sr of spotResources) colorSpaces.set(PDFName.of(sr.key), sr.separation);
      if (entries.length) {
        const rewritten = [];
        for (const entry of entries) {
          const stream = resolveStream(doc, entry);
          const decoded = stream ? decodedStreamBytes(stream) : null;
          if (!decoded) {
            rewritten.push(entry);
            continue;
          }
          const result = rewriteSpotColors(decoded, spec.spotColors);
          stats.rgbOperators += result.rgbOperators;
          stats.replacements += result.replacements;
          for (let i = 0; i < result.hits.length; i++) stats.hits[i] += result.hits[i];
          if (result.replacements > 0) {
            const ref = ctx.register(ctx.flateStream(result.bytes, {}));
            rewritten.push(ref);
          } else {
            rewritten.push(entry);
          }
        }
        entries = rewritten;
      }
    } else if (entries.length) {
      // No spot rewrite requested: still count DeviceRGB operators for preflight.
      for (const entry of entries) {
        const stream = resolveStream(doc, entry);
        const decoded = stream ? decodedStreamBytes(stream) : null;
        if (!decoded) continue;
        const result = rewriteSpotColors(decoded, []);
        stats.rgbOperators += result.rgbOperators;
      }
    }

    // Page geometry numbers (needed before painting the bleed background).
    const mediaW = round4(width + 2 * offset);
    const mediaH = round4(height + 2 * offset);
    const trimX = round4(offset);
    const trimY = round4(offset);
    const trimW = round4(width);
    const trimH = round4(height);
    const bleedX = round4(offset - spec.bleedPt);
    const bleedY = round4(offset - spec.bleedPt);
    const bleedW = round4(width + 2 * spec.bleedPt);
    const bleedH = round4(height + 2 * spec.bleedPt);

    // Bleed background fill (in DeviceCMYK, painted inside BleedBox only so
    // the crop-mark margin stays white and marks remain visible on dark sheets).
    const bgRefs = [];
    if (meta.bgColor && typeof meta.bgColor === 'object') {
      const { r = 1, g = 1, b = 1 } = meta.bgColor;
      const max = Math.max(r, g, b);
      const k = 1 - max;
      const c = max >= 1 - 1e-9 ? 0 : (1 - r - k) / max;
      const m = max >= 1 - 1e-9 ? 0 : (1 - g - k) / max;
      const y = max >= 1 - 1e-9 ? 0 : (1 - b - k) / max;
      const stream = `q\n${PDF_NUMBER(c)} ${PDF_NUMBER(m)} ${PDF_NUMBER(y)} ${PDF_NUMBER(k)} k\n${PDF_NUMBER(bleedX)} ${PDF_NUMBER(bleedY)} ${PDF_NUMBER(bleedW)} ${PDF_NUMBER(bleedH)} re\nf\nQ\n`;
      bgRefs.push(addContentStream(doc, stream));
    }

    // Translate the original content into the trim box with q/cm ... Q.
    let translated = entries;
    if (offset > 0 && entries.length) {
      const prefix = addContentStream(doc, `q\n1 0 0 1 ${PDF_NUMBER(offset)} ${PDF_NUMBER(offset)} cm\n`);
      const suffix = addContentStream(doc, 'Q\n');
      translated = [prefix, ...entries, suffix];
    }

    // Crop marks: eight short DeviceCMYK black rules outside the bleed area.
    const marksRefs = [];
    if (spec.cropMarks) {
      const x0 = offset;
      const y0 = offset;
      const x1 = offset + width;
      const y1 = offset + height;
      const outerStart = Math.max(0, markMargin - 1);
      const line = (xA, yA, xB, yB) =>
        `${PDF_NUMBER(xA)} ${PDF_NUMBER(yA)} m ${PDF_NUMBER(xB)} ${PDF_NUMBER(yB)} l S\n`;
      const ops = [
        'q',
        '0.25 w',
        '0 0 0 1 K',
        // lower-left / lower-right (horizontal rules aligned to y0)
        line(0, y0, outerStart, y0),
        line(width + offset + offset - outerStart, y0, width + 2 * offset, y0),
        // upper-left / upper-right (horizontal rules aligned to y1)
        line(0, y1, outerStart, y1),
        line(width + 2 * offset - outerStart, y1, width + 2 * offset, y1),
        // lower-left / upper-left (vertical rules aligned to x0)
        line(x0, 0, x0, outerStart),
        line(x0, height + 2 * offset - outerStart, x0, height + 2 * offset),
        // lower-right / upper-right (vertical rules aligned to x1)
        line(x1, 0, x1, outerStart),
        line(x1, height + 2 * offset - outerStart, x1, height + 2 * offset),
        'Q',
      ];
      marksRefs.push(addContentStream(doc, ops.join('\n') + '\n'));
    }

    const finalContents = [...bgRefs, ...translated, ...marksRefs];
    setPageContents(doc, page, finalContents);

    // Page boxes: MediaBox expands, TrimBox is the original sheet, BleedBox
    // is trim plus bleed on every side; CropBox mirrors MediaBox.
    const setBox = (name, arr) => page.node.set(PDFName.of(name), ctx.obj(arr));
    setBox('MediaBox', [0, 0, mediaW, mediaH]);
    setBox('CropBox', [0, 0, mediaW, mediaH]);
    setBox('BleedBox', [bleedX, bleedY, round4(bleedX + bleedW), round4(bleedY + bleedH)]);
    setBox('TrimBox', [trimX, trimY, round4(trimX + trimW), round4(trimY + trimH)]);
  }

  // ISO 15930-7 (PDF/X-4) expects /Trapped in /Info; ISO 15930-9 (PDF/X-6,
  // PDF 2.0) forbids trailer /Info without catalog /PieceInfo.
  if (spec.pdfx === 'X-6') {
    stripTrailerInfo(doc);
  } else if (ctx.trailerInfo && ctx.trailerInfo.Info) {
    const infoDict =
      ctx.trailerInfo.Info instanceof PDFRef
        ? ctx.lookupMaybe(ctx.trailerInfo.Info, PDFDict)
        : ctx.trailerInfo.Info instanceof PDFDict
          ? ctx.trailerInfo.Info
          : null;
    if (infoDict) infoDict.set(PDFName.of('Trapped'), PDFName.of('False'));
  }

  // Keep the unused helper referenced for linting clarity.
  void markMargin;

  return {
    applied: true,
    standard,
    pdfx: spec.pdfx,
    headerVersion: spec.pdfx === 'X-6' ? '2.0' : '1.6',
    bleedIn: spec.bleed,
    bleedPt: spec.bleedPt,
    cropMarks: spec.cropMarks,
    markMarginPt: markMargin,
    offsetPt: offset,
    iccProfile: {
      name: spec.iccProfile.name,
      description: spec.iccProfile.description,
      channels: spec.iccProfile.channels,
      colorSpace: spec.iccProfile.colorSpace,
    },
    outputIntent: PRINT_OUTPUT_INTENT,
    spotColors: spec.spotColors.map((s, i) => ({
      name: s.name,
      hex: s.hex,
      cmyk: s.cmyk,
      replacements: stats.hits[i] || 0,
    })),
    pages: stats.pages,
    content: {
      rgbOperators: stats.rgbOperators,
      replacements: stats.replacements,
    },
  };
}

/* ------------------------------------------------------------ preflight */

function getBox(doc, page, name) {
  const ctx = doc.context;
  let val = page.node.get(PDFName.of(name));
  if (val instanceof PDFRef) {
    try {
      val = ctx.lookup(val);
    } catch {
      return null;
    }
  }
  if (!(val instanceof PDFArray) || val.size() !== 4) return null;
  const nums = [];
  for (let i = 0; i < 4; i++) {
    const item = val.get(i);
    let n = null;
    if (typeof item === 'number') n = item;
    else if (item && typeof item.asNumber === 'function') n = item.asNumber();
    else if (item && typeof item.value === 'number') n = item.value;
    else if (item && typeof item.numberValue === 'number') n = item.numberValue;
    else if (item && typeof item.valueOf === 'function') {
      const v = item.valueOf();
      if (typeof v === 'number') n = v;
      else if (v && typeof v.asNumber === 'function') n = v.asNumber();
      else if (v && typeof v.numberValue === 'number') n = v.numberValue;
    }
    if (!Number.isFinite(n)) return null;
    nums.push(n);
  }
  return nums;
}

function boxInside(inner, outer, eps = 0.01) {
  return (
    inner[0] >= outer[0] - eps &&
    inner[1] >= outer[1] - eps &&
    inner[2] <= outer[2] + eps &&
    inner[3] <= outer[3] + eps
  );
}

function resolveObjDict(ctx, value) {
  if (value instanceof PDFDict) return value;
  if (value instanceof PDFRawStream) return value.dict;
  if (value instanceof PDFRef) {
    try {
      const looked = ctx.lookup(value);
      if (looked instanceof PDFDict) return looked;
      if (looked && looked.dict instanceof PDFDict) return looked.dict;
    } catch {
      return null;
    }
  }
  if (value && value.dict instanceof PDFDict) return value.dict;
  return null;
}

function scanTransparency(doc) {
  const ctx = doc.context;
  let alphaStates = 0;
  let softMasks = 0;
  const seen = new Set();
  const seenResources = new Set();
  const visitResources = (resources) => {
    if (!resources) return;
    if (seenResources.has(resources)) return;
    seenResources.add(resources);
    const gsDict = resources.lookupMaybe(PDFName.of('ExtGState'), PDFDict);
    if (gsDict) {
      for (const [, value] of gsDict.entries()) {
        const gs = resolveObjDict(ctx, value);
        if (!gs) continue;
        const ref = ctx.getObjectRef(gs);
        const key = ref ? String(ref) : null;
        if (key && seen.has(key)) continue;
        if (key) seen.add(key);
        for (const k of ['CA', 'ca']) {
          const v = gs.get(PDFName.of(k));
          const num =
            v && typeof v.asNumber === 'function'
              ? v.asNumber()
              : v && typeof v.value === 'number'
                ? v.value
                : v && typeof v.numberValue === 'number'
                  ? v.numberValue
                  : typeof v === 'number'
                    ? v
                    : null;
          if (num != null && num < 1) { alphaStates++; break; }
        }
        if (gs.has(PDFName.of('SMask')) && String(gs.get(PDFName.of('SMask'))) !== '/None') softMasks++;
      }
    }
    const xobjects = resources.lookupMaybe(PDFName.of('XObject'), PDFDict);
    if (xobjects) {
      for (const [, value] of xobjects.entries()) {
        const xo = resolveObjDict(ctx, value);
        if (!xo) continue;
        if (xo.has(PDFName.of('SMask')) && String(xo.get(PDFName.of('SMask'))) !== '/None') softMasks++;
        const subtype = String(xo.get(PDFName.of('Subtype')) || '').replace(/^\//, '');
        if (subtype === 'Form') {
          const nested = resolveObjDict(ctx, xo.get(PDFName.of('Resources')));
          if (nested) visitResources(nested);
        }
      }
    }
  };
  for (const page of doc.getPages()) {
    visitResources(page.node.Resources ? page.node.Resources() : null);
  }
  return { alphaStates, softMasks, total: alphaStates + softMasks };
}

function scanPageRgb(doc) {
  let rgbOperators = 0;
  for (const page of doc.getPages()) {
    for (const entry of pageContentEntries(doc, page)) {
      const stream = resolveStream(doc, entry);
      const decoded = stream ? decodedStreamBytes(stream) : null;
      if (!decoded) continue;
      rgbOperators += rewriteSpotColors(decoded, []).rgbOperators;
    }
  }
  return rgbOperators;
}

/**
 * Structural preflight for the print claim. Errors fail the standards gate;
 * warnings are recorded and shown in the receipt.
 * @param {import('pdf-lib').PDFDocument} doc
 * @param {object} spec normalized print options
 * @param {object} [extra] { tail }
 * @returns {{ok: boolean, findings: object[], structure: object}}
 */
export function checkPrintStructure(doc, spec, extra = {}) {
  const ctx = doc.context;
  const standard = spec.standard || pdfxLabel(spec.pdfx || PRINT_DEFAULT_PDFX);
  const claim = standard;
  const findings = [];
  const add = (severity, code, description, detail) => {
    findings.push({ severity, claim, code, description, detail: detail ?? null });
  };
  const xmp = extra && extra.tail && extra.tail.xmpText ? extra.tail.xmpText : null;
  const xmpText = xmp != null ? String(xmp) : (() => {
    const metaVal = doc.catalog.get(PDFName.of('Metadata'));
    const stream = metaVal instanceof PDFRef
      ? ctx.lookupMaybe(metaVal, PDFRawStream) || ctx.lookup(metaVal)
      : metaVal;
    if (!stream || !stream.contents) return '';
    return Buffer.from(stream.contents).toString('utf8');
  })();

  // XMP identification.
  if (!doc.catalog.has(PDFName.of('Metadata'))) {
    add('error', 'xmp-missing', 'catalog /Metadata XMP packet is missing');
  } else {
    if (!xmpText.includes(`<pdfxid:GTS_PDFXVersion>${standard}</pdfxid:GTS_PDFXVersion>`)) {
      add('error', 'xmp-pdfx-version', `XMP does not identify ${standard} (pdfxid:GTS_PDFXVersion)`);
    }
    if (!/<pdf:Trapped>\s*(?:True|False|Unknown)\s*<\/pdf:Trapped>/.test(xmpText)) {
      add('error', 'xmp-trapped', 'XMP lacks pdf:Trapped (True, False or Unknown) required by PDF/X');
    }
    if (!/<dc:title>[\s\S]*?<rdf:li\b[^>]*>[\s\S]*?<\/rdf:li>/.test(xmpText)) {
      add('error', 'xmp-title', 'PDF/X requires a document title (dc:title); pass --title or give the source a <title>');
    }
  }

  // Output intent.
  let intent = null;
  const intents = (() => {
    const v = doc.catalog.get(PDFName.of('OutputIntents'));
    if (v instanceof PDFRef) return ctx.lookupMaybe(v, PDFArray) || ctx.lookup(v);
    return v;
  })();
  if (intents instanceof PDFArray && intents.size() > 0) {
    const first = intents.get(0);
    intent = first instanceof PDFRef ? ctx.lookupMaybe(first, PDFDict) : first instanceof PDFDict ? first : null;
  }
  const intentSubtype = intent ? String(intent.get(PDFName.of('S')) || '').replace(/^\//, '') : null;
  const condition = intent ? intent.get(PDFName.of('OutputConditionIdentifier')) : null;
  const conditionText = condition && typeof condition.asString === 'function' ? condition.asString() : condition ? String(condition) : null;
  if (!intent || intentSubtype !== PRINT_OUTPUT_INTENT) {
    add('error', 'output-intent', `PDF/X output intent (${PRINT_OUTPUT_INTENT} + DestOutputProfile) is missing`);
  } else if (!intent.has(PDFName.of('DestOutputProfile')) || !conditionText) {
    add('error', 'output-intent-profile', 'PDF/X output intent lacks DestOutputProfile or OutputConditionIdentifier');
  }

  // Embedded fonts (pages + Form XObjects, shared with pdf2.js).
  const fontReport = inspectFonts(doc);
  const unembedded = fontReport.unembedded;
  if (unembedded.length) {
    add('error', 'font-not-embedded', `font(s) not embedded: ${unembedded.join(', ')}`, { unembedded: unembedded.slice(0, 20) });
  }

  // Encryption and PDF/X-6 /Info restriction.
  if (ctx.trailerInfo && ctx.trailerInfo.Encrypt) {
    add('error', 'encrypted', 'PDF/X requires an unencrypted PDF (trailer /Encrypt is present)');
  }
  if (spec.pdfx === 'X-6' && ctx.trailerInfo && ctx.trailerInfo.Info && !doc.catalog.has(PDFName.of('PieceInfo'))) {
    add(
      'error',
      'info-dictionary-present',
      'PDF/X-6 (ISO 15930-9 / PDF 2.0) forbids trailer /Info without catalog /PieceInfo'
    );
  }

  // Page boxes.
  let pagesChecked = 0;
  const pages = doc.getPages();
  const boxIssues = [];
  for (let i = 0; i < pages.length; i++) {
    pagesChecked++;
    const media = getBox(doc, pages[i], 'MediaBox');
    const trim = getBox(doc, pages[i], 'TrimBox');
    const bleed = getBox(doc, pages[i], 'BleedBox');
    const crop = getBox(doc, pages[i], 'CropBox');
    if (!media) boxIssues.push(`page ${i + 1}: MediaBox missing or invalid`);
    if (!trim) boxIssues.push(`page ${i + 1}: TrimBox missing or invalid`);
    if (!bleed) boxIssues.push(`page ${i + 1}: BleedBox missing or invalid`);
    if (media && trim && !boxInside(trim, media)) boxIssues.push(`page ${i + 1}: TrimBox exceeds MediaBox`);
    if (media && bleed && !boxInside(bleed, media)) boxIssues.push(`page ${i + 1}: BleedBox exceeds MediaBox`);
    if (trim && bleed && !boxInside(trim, bleed)) boxIssues.push(`page ${i + 1}: TrimBox exceeds BleedBox`);
    if (crop && media && !boxInside(crop, media)) boxIssues.push(`page ${i + 1}: CropBox exceeds MediaBox`);
  }
  if (!pagesChecked) add('error', 'page-boxes-missing', 'document has no pages');
  if (boxIssues.length) {
    add('error', 'page-boxes', boxIssues.join('; '), { issues: boxIssues.slice(0, 20) });
  }

  // Warnings: RGB content, transparency, unused spot colors, CMYK intent + RGB.
  const rgbOperators = scanPageRgb(doc);
  const configuredSpots = Array.isArray(spec.spotColors) ? spec.spotColors : [];
  const spotReplacements = extra && extra.tail && Array.isArray(extra.tail.spotColors)
    ? extra.tail.spotColors.map((s) => Number(s.replacements) || 0)
    : new Array(configuredSpots.length).fill(0);
  if (rgbOperators > 0) {
    add(
      'warning',
      'rgb-content',
      `${rgbOperators} DeviceRGB color operator(s) remain in page content; convert to CMYK or map exact colors with --spot-color`,
      { operators: rgbOperators }
    );
  }
  const transparency = scanTransparency(doc);
  if (transparency.total > 0) {
    add(
      'warning',
      'transparency',
      `transparency present (${transparency.alphaStates} alpha state(s), ${transparency.softMasks} soft mask(s)); flatten if the printer requires opaque artwork`,
      transparency
    );
  }
  for (let i = 0; i < configuredSpots.length; i++) {
    if ((spotReplacements[i] || 0) === 0) {
      add(
        'warning',
        'spot-color-unused',
        `spot color "${configuredSpots[i].name}" (${configuredSpots[i].hex}) was configured but no matching RGB color operator was found`,
        { name: configuredSpots[i].name, hex: configuredSpots[i].hex }
      );
    }
  }
  if (spec.iccProfile && spec.iccProfile.channels === 4 && rgbOperators > 0) {
    add(
      'warning',
      'cmyk-intent-rgb-content',
      `CMYK output intent is paired with ${rgbOperators} DeviceRGB color operator(s) in page content`,
      { operators: rgbOperators }
    );
  }

  const structure = {
    standard,
    pdfx: spec.pdfx || null,
    fonts: { unembedded: unembedded.slice(0, 20) },
    outputIntent: {
      subtype: intentSubtype,
      condition: conditionText,
      channels: spec.iccProfile ? spec.iccProfile.channels : null,
      profile: spec.iccProfile ? spec.iccProfile.name : null,
    },
    pageBoxes: { pages: pagesChecked, ok: boxIssues.length === 0 },
    content: { rgbOperators },
    transparency,
    spotColors: configuredSpots.map((s, i) => ({
      name: s.name,
      hex: s.hex,
      replacements: spotReplacements[i] || 0,
    })),
    xmp: {
      present: doc.catalog.has(PDFName.of('Metadata')),
      standard,
      trapped: /<pdf:Trapped>\s*False\s*<\/pdf:Trapped>/.test(xmpText),
    },
    bleedIn: spec.bleed ?? null,
    bleedPt: spec.bleedPt ?? null,
    cropMarks: spec.cropMarks === true,
  };
  return {
    ok: findings.every((f) => f.severity !== 'error'),
    findings,
    structure,
  };
}
