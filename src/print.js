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
export const PRINT_IMPOSE_MODES = Object.freeze(['grid', 'booklet']);
export const PRINT_MAX_GRID_SIDE = 4;
export const PRINT_DEFAULT_GUTTER_IN = 0.125;
export const PRINT_MAX_GUTTER_IN = 2;
export const PRINT_BOOKLET_FOLD_PAGES = 4;
export const PRINT_IMPOSE_TICK_PT = 6;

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

/** Validate grid sides for fixed N-up imposition. */
function gridImpose(columns, rows) {
  if (!Number.isInteger(columns) || columns < 1 || columns > PRINT_MAX_GRID_SIDE) {
    throw new Error(`impose grid columns must be an integer from 1 to ${PRINT_MAX_GRID_SIDE} (got ${JSON.stringify(columns)})`);
  }
  if (!Number.isInteger(rows) || rows < 1 || rows > PRINT_MAX_GRID_SIDE) {
    throw new Error(`impose grid rows must be an integer from 1 to ${PRINT_MAX_GRID_SIDE} (got ${JSON.stringify(rows)})`);
  }
  return { mode: 'grid', columns, rows };
}

/**
 * Normalize the `impose` option: a fixed N-up grid string such as `"2x2"`
 * (`COLUMNSxROWS`), `"booklet"` for saddle-stitch, or an object
 * `{ mode: 'grid', columns, rows }` / `{ mode: 'booklet' }`.
 * @param {unknown} value
 * @returns {{mode: 'grid', columns: number, rows: number}|{mode: 'booklet', columns: 2, rows: 1}|null}
 */
export function normalizeImposeOption(value) {
  if (value == null) return null;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (!text) throw new Error('impose cannot be empty; use "2x2" or "booklet"');
    if (text === 'booklet' || text === 'saddle-stitch') return { mode: 'booklet', columns: 2, rows: 1 };
    const match = /^(\d+)\s*[x×]\s*(\d+)$/.exec(text);
    if (!match) {
      throw new Error(`impose must be a COLSxROWS grid such as "2x2" or "booklet" (got ${JSON.stringify(value)})`);
    }
    return gridImpose(Number(match[1]), Number(match[2]));
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const mode = typeof value.mode === 'string' ? value.mode.trim().toLowerCase() : '';
    if (mode === 'booklet' || mode === 'saddle-stitch') return { mode: 'booklet', columns: 2, rows: 1 };
    if (mode === 'grid') return gridImpose(value.columns, value.rows);
    throw new Error(`impose.mode must be "grid" or "booklet" (got ${JSON.stringify(value.mode)})`);
  }
  throw new Error('impose must be a grid string ("2x2"), "booklet", or an object with mode');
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
    options.impose != null ||
    options.gutter != null ||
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
      impose: null,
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
  const imposeMode = normalizeImposeOption(options.impose);
  let impose = null;
  if (imposeMode) {
    let gutter = PRINT_DEFAULT_GUTTER_IN;
    if (options.gutter != null) {
      let raw = options.gutter;
      if (typeof raw === 'string') {
        if (!raw.trim()) throw new Error(`gutter must be a number of inches between 0 and ${PRINT_MAX_GUTTER_IN}`);
        raw = Number(raw);
      }
      if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > PRINT_MAX_GUTTER_IN) {
        throw new Error(
          `gutter must be a number of inches between 0 and ${PRINT_MAX_GUTTER_IN} (got ${JSON.stringify(options.gutter)})`
        );
      }
      gutter = round4(raw);
    }
    impose = {
      ...imposeMode,
      gutter,
      gutterPt: round4(gutter * 72),
      slotsPerSheet: imposeMode.mode === 'booklet' ? 2 : imposeMode.columns * imposeMode.rows,
    };
  } else if (options.gutter != null) {
    throw new Error('gutter requires impose (for example impose: "2x2" or "booklet")');
  }
  return {
    print: true,
    pdfx,
    standard: pdfxLabel(pdfx),
    bleed: round4(bleed),
    bleedPt: round4(bleed * 72),
    cropMarks,
    iccProfile,
    spotColors,
    impose,
  };
}

/**
 * Pure imposition sheet math: fixed N-up grids (`grid`, row-major from the
 * top-left slot) and saddle-stitch booklet spreads (`booklet`, two pages per
 * side, front/back pairs). All coordinates are PDF points with the origin at
 * the bottom-left of the press-sheet trim area; page and sheet numbers are
 * 1-based, and rows count from the top. Source pages are placed at trim size
 * (1:1, never scaled).
 *
 * @param {object} spec { pageCount, pageWidth, pageHeight, impose }
 *   `impose` is the normalized option from normalizePrintOptions().
 * @returns {object} imposition plan
 */
export function planImposition(spec = {}) {
  const { pageCount, pageWidth, pageHeight, impose } = spec;
  if (!Number.isInteger(pageCount) || pageCount < 1) {
    throw new Error(`imposition requires at least one page (got ${JSON.stringify(pageCount)})`);
  }
  if (!Number.isFinite(pageWidth) || pageWidth <= 0 || !Number.isFinite(pageHeight) || pageHeight <= 0) {
    throw new Error(`imposition requires positive page dimensions (got ${pageWidth}x${pageHeight} pt)`);
  }
  if (!impose || typeof impose !== 'object' || Array.isArray(impose)) {
    throw new Error('planImposition requires normalized impose options');
  }
  const mode = String(impose.mode || '').toLowerCase();
  if (mode !== 'grid' && mode !== 'booklet') {
    throw new Error(`impose.mode must be "grid" or "booklet" (got ${JSON.stringify(impose.mode)})`);
  }
  let columns;
  let rows;
  if (mode === 'grid') {
    ({ columns, rows } = gridImpose(impose.columns, impose.rows));
  } else {
    columns = 2;
    rows = 1;
  }
  const W = round4(pageWidth);
  const H = round4(pageHeight);
  const G = round4(Number(impose.gutterPt) || 0);
  if (G < 0) throw new Error('imposition gutter cannot be negative');
  const gutterIn = round4(Number.isFinite(Number(impose.gutter)) ? Number(impose.gutter) : G / 72);
  const slotsPerSheet = columns * rows;
  const sheetWidthPt = round4(columns * W + (columns - 1) * G);
  const sheetHeightPt = round4(rows * H + (rows - 1) * G);

  let sheets;
  let blankSlots;
  let foldedSheets = null;
  if (mode === 'grid') {
    sheets = Math.ceil(pageCount / slotsPerSheet);
    blankSlots = sheets * slotsPerSheet - pageCount;
  } else {
    if (pageCount % PRINT_BOOKLET_FOLD_PAGES !== 0 || pageCount < PRINT_BOOKLET_FOLD_PAGES) {
      throw new Error(
        `saddle-stitch booklet requires a page count divisible by ${PRINT_BOOKLET_FOLD_PAGES} ` +
          `(got ${pageCount}); pad with blank pages to a multiple of ${PRINT_BOOKLET_FOLD_PAGES}`
      );
    }
    foldedSheets = pageCount / PRINT_BOOKLET_FOLD_PAGES;
    sheets = pageCount / 2;
    blankSlots = 0;
  }

  const placements = [];
  if (mode === 'grid') {
    for (let sourcePage = 1; sourcePage <= pageCount; sourcePage++) {
      const zero = sourcePage - 1;
      const sheet = Math.floor(zero / slotsPerSheet) + 1;
      const slot = (zero % slotsPerSheet) + 1;
      const column = ((slot - 1) % columns) + 1;
      const row = Math.floor((slot - 1) / columns) + 1;
      placements.push({
        sheet,
        slot,
        sourcePage,
        row,
        column,
        x: round4((column - 1) * (W + G)),
        y: round4((rows - row) * (H + G)),
        width: W,
        height: H,
      });
    }
  } else {
    for (let s = 0; s < foldedSheets; s++) {
      const frontSheet = 2 * s + 1;
      const backSheet = 2 * s + 2;
      const frontLeft = pageCount - 2 * s;
      const frontRight = 1 + 2 * s;
      const backLeft = 2 + 2 * s;
      const backRight = pageCount - 1 - 2 * s;
      const places = [
        [frontSheet, 1, frontLeft, 1],
        [frontSheet, 2, frontRight, 2],
        [backSheet, 1, backLeft, 1],
        [backSheet, 2, backRight, 2],
      ];
      for (const [sheet, slot, sourcePage, column] of places) {
        placements.push({
          sheet,
          slot,
          sourcePage,
          row: 1,
          column,
          x: column === 1 ? 0 : round4(W + G),
          y: 0,
          width: W,
          height: H,
        });
      }
    }
  }
  const order = new Set(placements.map((p) => p.sourcePage));
  if (order.size !== pageCount || [...order].some((p) => p < 1 || p > pageCount)) {
    throw new Error('internal imposition ordering error: source pages are not covered exactly once');
  }

  return {
    mode,
    columns,
    rows,
    slotsPerSheet,
    gutterIn,
    gutterPt: G,
    sourcePages: pageCount,
    pageWidthPt: W,
    pageHeightPt: H,
    sheetWidthPt,
    sheetHeightPt,
    sheets,
    foldedSheets,
    blankSlots,
    placements,
  };
}

/**
 * Validate an imposition plan's arithmetic, page order, and geometry. Pure;
 * returns a list of problems (empty means valid). Used by print preflight and
 * tests so a tampered or stale plan cannot pass silently.
 * @param {object} plan
 * @returns {string[]}
 */
export function validateImpositionPlan(plan) {
  const issues = [];
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return ['imposition plan is missing'];
  const mode = plan.mode;
  if (mode !== 'grid' && mode !== 'booklet') issues.push(`mode is ${JSON.stringify(mode)}`);
  const columns = plan.columns;
  const rows = plan.rows;
  const columnsOk = Number.isInteger(columns) && columns >= 1 && columns <= PRINT_MAX_GRID_SIDE;
  const rowsOk = Number.isInteger(rows) && rows >= 1 && rows <= PRINT_MAX_GRID_SIDE;
  if (!columnsOk) issues.push(`columns is ${JSON.stringify(columns)}`);
  if (!rowsOk) issues.push(`rows is ${JSON.stringify(rows)}`);
  if (mode === 'booklet' && (columns !== 2 || rows !== 1)) issues.push('booklet must use 2 columns and 1 row');
  const slotsPerSheet = plan.slotsPerSheet;
  if (!Number.isInteger(slotsPerSheet) || slotsPerSheet < 1) {
    issues.push(`slotsPerSheet is ${JSON.stringify(slotsPerSheet)}`);
  } else if (columnsOk && rowsOk && slotsPerSheet !== columns * rows) {
    issues.push('slotsPerSheet does not equal columns * rows');
  }
  const W = Number(plan.pageWidthPt);
  const H = Number(plan.pageHeightPt);
  const G = Number(plan.gutterPt);
  const gutterIn = Number(plan.gutterIn);
  const pageWidthOk = Number.isFinite(W) && W > 0;
  const pageHeightOk = Number.isFinite(H) && H > 0;
  if (!pageWidthOk) issues.push(`pageWidthPt is ${JSON.stringify(plan.pageWidthPt)}`);
  if (!pageHeightOk) issues.push(`pageHeightPt is ${JSON.stringify(plan.pageHeightPt)}`);
  if (!Number.isFinite(G) || G < 0) issues.push(`gutterPt is ${JSON.stringify(plan.gutterPt)}`);
  if (!Number.isFinite(gutterIn) || gutterIn < 0 || gutterIn > PRINT_MAX_GUTTER_IN) {
    issues.push(`gutterIn is ${JSON.stringify(plan.gutterIn)}`);
  } else if (Number.isFinite(G) && Math.abs(gutterIn * 72 - G) > 0.02) {
    issues.push('gutterIn and gutterPt disagree');
  }
  const sourcePages = plan.sourcePages;
  if (!Number.isInteger(sourcePages) || sourcePages < 1) issues.push(`sourcePages is ${JSON.stringify(sourcePages)}`);
  const sheets = plan.sheets;
  if (!Number.isInteger(sheets) || sheets < 1) issues.push(`sheets is ${JSON.stringify(sheets)}`);
  if (!Number.isInteger(plan.blankSlots) || plan.blankSlots < 0) {
    issues.push(`blankSlots is ${JSON.stringify(plan.blankSlots)}`);
  }
  if (mode === 'booklet') {
    if (Number.isInteger(sourcePages)) {
      if (sourcePages < PRINT_BOOKLET_FOLD_PAGES || sourcePages % PRINT_BOOKLET_FOLD_PAGES !== 0) {
        issues.push(`booklet sourcePages ${sourcePages} is not a multiple of ${PRINT_BOOKLET_FOLD_PAGES}`);
      } else {
        if (plan.foldedSheets !== sourcePages / PRINT_BOOKLET_FOLD_PAGES) {
          issues.push(`foldedSheets is ${JSON.stringify(plan.foldedSheets)}, expected ${sourcePages / PRINT_BOOKLET_FOLD_PAGES}`);
        }
        if (sheets !== sourcePages / 2) issues.push(`sheets is ${sheets}, expected ${sourcePages / 2}`);
      }
    }
    if (plan.blankSlots !== 0) issues.push(`booklet blankSlots is ${JSON.stringify(plan.blankSlots)}, expected 0`);
  } else if (mode === 'grid') {
    if (plan.foldedSheets !== null) issues.push(`grid foldedSheets is ${JSON.stringify(plan.foldedSheets)}, expected null`);
    if (columnsOk && rowsOk && Number.isInteger(sourcePages)) {
      const expectedSheets = Math.ceil(sourcePages / (columns * rows));
      if (sheets !== expectedSheets) issues.push(`sheets is ${sheets}, expected ${expectedSheets}`);
      if (plan.blankSlots !== expectedSheets * columns * rows - sourcePages) {
        issues.push(`blankSlots is ${JSON.stringify(plan.blankSlots)}, expected ${expectedSheets * columns * rows - sourcePages}`);
      }
    }
  }
  if (columnsOk && rowsOk && pageWidthOk && pageHeightOk && Number.isFinite(G)) {
    const expectedW = round4(columns * W + (columns - 1) * G);
    const expectedH = round4(rows * H + (rows - 1) * G);
    if (Math.abs(Number(plan.sheetWidthPt) - expectedW) > 0.02) {
      issues.push(`sheetWidthPt is ${JSON.stringify(plan.sheetWidthPt)}, expected ${expectedW}`);
    }
    if (Math.abs(Number(plan.sheetHeightPt) - expectedH) > 0.02) {
      issues.push(`sheetHeightPt is ${JSON.stringify(plan.sheetHeightPt)}, expected ${expectedH}`);
    }
  }
  const placements = plan.placements;
  if (!Array.isArray(placements)) {
    issues.push('placements is not an array');
    return issues;
  }
  if (Number.isInteger(sourcePages) && placements.length !== sourcePages) {
    issues.push(`placements length is ${placements.length}, expected ${sourcePages}`);
  }
  const seenPages = new Set();
  const seenCells = new Set();
  for (let i = 0; i < placements.length; i++) {
    const p = placements[i];
    const label = `placement ${i + 1}`;
    if (!p || typeof p !== 'object') {
      issues.push(`${label} is not an object`);
      continue;
    }
    if (!Number.isInteger(p.sourcePage) || p.sourcePage < 1 || (Number.isInteger(sourcePages) && p.sourcePage > sourcePages)) {
      issues.push(`${label} sourcePage is ${JSON.stringify(p.sourcePage)}`);
    } else if (seenPages.has(p.sourcePage)) {
      issues.push(`${label} repeats sourcePage ${p.sourcePage}`);
    } else {
      seenPages.add(p.sourcePage);
    }
    if (!Number.isInteger(p.sheet) || p.sheet < 1 || (Number.isInteger(sheets) && p.sheet > sheets)) {
      issues.push(`${label} sheet is ${JSON.stringify(p.sheet)}`);
    }
    if (!Number.isInteger(p.slot) || p.slot < 1 || (Number.isInteger(slotsPerSheet) && p.slot > slotsPerSheet)) {
      issues.push(`${label} slot is ${JSON.stringify(p.slot)}`);
    }
    const cellKey = `${p.sheet}:${p.slot}`;
    if (seenCells.has(cellKey)) issues.push(`${label} repeats sheet/slot ${cellKey}`);
    else seenCells.add(cellKey);
    if (!Number.isInteger(p.row) || p.row < 1 || (rowsOk && p.row > rows)) issues.push(`${label} row is ${JSON.stringify(p.row)}`);
    if (!Number.isInteger(p.column) || p.column < 1 || (columnsOk && p.column > columns)) {
      issues.push(`${label} column is ${JSON.stringify(p.column)}`);
    }
    if (Math.abs(Number(p.width) - W) > 0.02 || Math.abs(Number(p.height) - H) > 0.02) {
      issues.push(`${label} size does not match the trim page ${W}x${H}`);
    }
    const x = Number(p.x);
    const y = Number(p.y);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < -0.01 || y < -0.01) {
      issues.push(`${label} has invalid coordinates ${JSON.stringify([p.x, p.y])}`);
    } else if (
      pageWidthOk &&
      pageHeightOk &&
      Number.isFinite(Number(plan.sheetWidthPt)) &&
      Number.isFinite(Number(plan.sheetHeightPt)) &&
      (x + W > Number(plan.sheetWidthPt) + 0.05 || y + H > Number(plan.sheetHeightPt) + 0.05)
    ) {
      issues.push(`${label} exceeds the press sheet`);
    }
  }
  if (Number.isInteger(sourcePages) && seenPages.size !== sourcePages) {
    issues.push(`placements cover ${seenPages.size} of ${sourcePages} source page(s)`);
  }

  // Exact page order / slot math (regenerated independently from the plan).
  if (
    (mode === 'grid' || mode === 'booklet') &&
    columnsOk &&
    rowsOk &&
    pageWidthOk &&
    pageHeightOk &&
    Number.isFinite(G) &&
    G >= 0 &&
    Number.isInteger(sourcePages) &&
    sourcePages >= 1 &&
    (mode !== 'booklet' || sourcePages % PRINT_BOOKLET_FOLD_PAGES === 0)
  ) {
    try {
      const expected = planImposition({
        pageCount: sourcePages,
        pageWidth: W,
        pageHeight: H,
        impose: {
          mode,
          columns,
          rows,
          gutter: gutterIn,
          gutterPt: G,
        },
      }).placements;
      if (expected.length !== placements.length) {
        issues.push('placement count does not match the imposition arithmetic');
      } else {
        for (let i = 0; i < expected.length; i++) {
          const a = expected[i];
          const b = placements[i];
          if (!b || typeof b !== 'object') continue;
          if (
            a.sheet !== b.sheet ||
            a.slot !== b.slot ||
            a.sourcePage !== b.sourcePage ||
            a.row !== b.row ||
            a.column !== b.column ||
            Math.abs(a.x - Number(b.x)) > 0.02 ||
            Math.abs(a.y - Number(b.y)) > 0.02
          ) {
            issues.push(`placement ${i + 1} breaks the ${mode} page order or slot math`);
            break;
          }
        }
      }
    } catch (e) {
      issues.push(e && e.message ? e.message : String(e));
    }
  }
  return issues;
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

/** Ensure Separation color spaces from the print configuration exist on a
 * resources dictionary (shared by page content and imposed Form XObjects). */
function ensureSpotColorSpaces(ctx, resources, spotResources) {
  if (!resources || !spotResources.length) return;
  const csVal = resources.get(PDFName.of('ColorSpace'));
  let colorSpaces =
    csVal instanceof PDFRef ? ctx.lookupMaybe(csVal, PDFDict) : csVal instanceof PDFDict ? csVal : null;
  if (!colorSpaces) {
    colorSpaces = ctx.obj({});
    resources.set(PDFName.of('ColorSpace'), colorSpaces);
  }
  for (const sr of spotResources) colorSpaces.set(PDFName.of(sr.key), sr.separation);
}

function pageRotationDegrees(page) {
  const val = page.node.get(PDFName.of('Rotate'));
  if (val === undefined) return 0;
  let n = null;
  if (typeof val === 'number') n = val;
  else if (val && typeof val.asNumber === 'function') n = val.asNumber();
  else if (val && typeof val.numberValue === 'number') n = val.numberValue();
  else if (val && typeof val.value === 'number') n = val.value;
  else n = Number(String(val));
  if (!Number.isFinite(n)) return 0;
  return ((Math.round(n) % 360) + 360) % 360;
}

/** Concatenate and decode every content stream of a page (for imposition). */
function decodedPageContent(doc, page, pageNumber) {
  const entries = pageContentEntries(doc, page);
  const chunks = [];
  for (let i = 0; i < entries.length; i++) {
    const stream = resolveStream(doc, entries[i]);
    const decoded = stream ? decodedStreamBytes(stream) : null;
    if (!decoded) {
      throw new Error(
        `imposition could not decode page ${pageNumber} content stream (unsupported filter)`
      );
    }
    if (i > 0) chunks.push(Buffer.from('\n'));
    chunks.push(decoded);
  }
  return Buffer.concat(chunks);
}

/**
 * Impose the document's trim-size pages onto press sheets in place. Source
 * pages become Form XObjects (one per page, spot-rewritten there when spot
 * colors are configured) drawn 1:1 at the plan coordinates; press-sheet pages
 * replace the originals and the print tail then adds bleed, marks and boxes.
 */
function applyImposition(doc, spec, spotResources, stats) {
  const ctx = doc.context;
  const pages = doc.getPages();
  if (!pages.length) throw new Error('imposition requires at least one page');
  const firstW = pages[0].getWidth();
  const firstH = pages[0].getHeight();
  if (!(firstW > 0) || !(firstH > 0)) {
    throw new Error(`imposition requires positive page dimensions (got ${firstW}x${firstH} pt)`);
  }
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const w = page.getWidth();
    const h = page.getHeight();
    if (!(w > 0) || !(h > 0)) {
      throw new Error(`imposition page ${i + 1} has invalid dimensions ${w}x${h} pt`);
    }
    if (Math.abs(w - firstW) > 0.05 || Math.abs(h - firstH) > 0.05) {
      throw new Error(
        `imposition requires uniform source page sizes (page 1 is ${PDF_NUMBER(firstW)}x${PDF_NUMBER(firstH)} pt, ` +
          `page ${i + 1} is ${PDF_NUMBER(w)}x${PDF_NUMBER(h)} pt)`
      );
    }
    const rotation = pageRotationDegrees(page);
    if (rotation !== 0) {
      throw new Error(`imposition does not support rotated source pages (page ${i + 1} has /Rotate ${rotation})`);
    }
  }
  const plan = planImposition({
    pageCount: pages.length,
    pageWidth: firstW,
    pageHeight: firstH,
    impose: spec.impose,
  });
  if (plan.sheets > pages.length) {
    throw new Error('internal imposition error: more press sheets than source pages');
  }

  const forms = [];
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    let content = decodedPageContent(doc, page, i + 1);
    const result = rewriteSpotColors(content, spec.spotColors);
    stats.rgbOperators += result.rgbOperators;
    stats.replacements += result.replacements;
    for (let k = 0; k < result.hits.length; k++) stats.hits[k] += result.hits[k];
    if (result.replacements > 0) content = result.bytes;
    let resources = page.node.Resources ? page.node.Resources() : null;
    if (!resources) resources = ctx.obj({});
    ensureSpotColorSpaces(ctx, resources, spotResources);
    const dict = {
      Type: PDFName.of('XObject'),
      Subtype: PDFName.of('Form'),
      FormType: 1,
      BBox: ctx.obj([0, 0, plan.pageWidthPt, plan.pageHeightPt]),
      Resources: resources,
    };
    const group = page.node.get(PDFName.of('Group'));
    if (group !== undefined) dict.Group = group;
    forms.push({
      name: 'ColophonPage' + (i + 1),
      ref: ctx.register(ctx.flateStream(content, dict)),
    });
  }

  const bySheet = new Map();
  for (const p of plan.placements) {
    if (!bySheet.has(p.sheet)) bySheet.set(p.sheet, []);
    bySheet.get(p.sheet).push(p);
  }
  for (let s = 0; s < plan.sheets; s++) {
    const page = pages[s];
    const node = page.node;
    for (const key of [
      'Contents',
      'Resources',
      'Annots',
      'Group',
      'Rotate',
      'CropBox',
      'BleedBox',
      'TrimBox',
      'ArtBox',
      'StructParents',
      'Tabs',
      'Metadata',
      'PieceInfo',
    ]) {
      node.delete(PDFName.of(key));
    }
    const placements = bySheet.get(s + 1) || [];
    const xobjects = ctx.obj({});
    const ops = [];
    for (const p of placements) {
      const form = forms[p.sourcePage - 1];
      xobjects.set(PDFName.of(form.name), form.ref);
      ops.push(`q 1 0 0 1 ${PDF_NUMBER(p.x)} ${PDF_NUMBER(p.y)} cm /${form.name} Do Q`);
    }
    node.set(PDFName.of('Contents'), addContentStream(doc, ops.join('\n') + (ops.length ? '\n' : '')));
    node.set(PDFName.of('Resources'), ctx.obj({ XObject: xobjects }));
    node.set(PDFName.of('MediaBox'), ctx.obj([0, 0, plan.sheetWidthPt, plan.sheetHeightPt]));
  }

  const removed = [];
  if (pages.length > plan.sheets) {
    for (let i = pages.length - 1; i >= plan.sheets; i--) {
      removed.push(pages[i]);
      doc.removePage(i);
    }
  }
  // pdf-lib caches the page list; refresh it after removing leaves so later
  // getPages() calls (and the print tail loop) see only the press sheets.
  if (doc.pageCache && typeof doc.pageCache.invalidate === 'function') doc.pageCache.invalidate();
  doc.pageCount = plan.sheets;
  for (const page of removed) {
    const ref = page.ref || page.indirectReference;
    if (ref && typeof ctx.delete === 'function') ctx.delete(ref);
  }
  return plan;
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

  // Prepress imposition runs before the per-sheet geometry tail: source pages
  // become trim-size Form XObjects on press sheets, then the loop below adds
  // bleed, marks, and MediaBox/BleedBox/TrimBox to those sheets.
  let impositionPlan = null;
  if (spec.impose) {
    impositionPlan = applyImposition(doc, spec, spotResources, stats);
  }

  // 4. Per page: rewrite spot colors, translate, expand boxes, bleed fill,
  //    crop marks.
  const pressSheets = doc.getPages();
  for (let sheetIndex = 0; sheetIndex < pressSheets.length; sheetIndex++) {
    const page = pressSheets[sheetIndex];
    stats.pages++;
    const width = page.getWidth();
    const height = page.getHeight();
    let entries = pageContentEntries(doc, page);

    if (spotResources.length) {
      // No content stream to rewrite is still fine: keep the colorspace
      // resource so configured spot colors stay visible to preflight.
      let resources = page.node.Resources ? page.node.Resources() : null;
      if (!resources) {
        resources = ctx.obj({});
        page.node.set(PDFName.of('Resources'), resources);
      }
      ensureSpotColorSpaces(ctx, resources, spotResources);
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

    // Bleed background fill, painted inside BleedBox only so the crop-mark
    // margin stays white and marks remain visible on dark sheets. Kept in
    // DeviceRGB with the source background's exact values so it matches the
    // Chromium page fill (the output intent color-manages both together);
    // naive RGB→CMYK math visibly shifts dark backgrounds.
    const bgRefs = [];
    if (meta.bgColor && typeof meta.bgColor === 'object') {
      const { r = 1, g = 1, b = 1 } = meta.bgColor;
      const stream = `q\n${PDF_NUMBER(r)} ${PDF_NUMBER(g)} ${PDF_NUMBER(b)} rg\n${PDF_NUMBER(bleedX)} ${PDF_NUMBER(bleedY)} ${PDF_NUMBER(bleedW)} ${PDF_NUMBER(bleedH)} re\nf\nQ\n`;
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
      ];
      if (impositionPlan) {
        // Per-placement trim ticks for THIS press sheet only. Outer edges
        // start outside BleedBox (at markOffset) so black registration ink
        // never crosses into bleed; interior edges draw strictly inside the
        // gutter.
        const tickMax = PRINT_IMPOSE_TICK_PT;
        const markStart = Math.max(spec.bleedPt, 6);
        const outerLen = Math.min(tickMax, Math.max(0, offset - markStart));
        const gutterAvail =
          impositionPlan.gutterPt > 0
            ? Math.min(tickMax, Math.max(0, impositionPlan.gutterPt / 2 - 0.5))
            : 0;
        const sheetPlacements = impositionPlan.placements.filter(
          (p) => p.sheet === sheetIndex + 1
        );
        for (const p of sheetPlacements) {
          const left = offset + p.x;
          const bottom = offset + p.y;
          const right = left + p.width;
          const top = bottom + p.height;
          // Left edge
          if (p.column === 1) {
            if (outerLen > 0.4) {
              if (p.row !== impositionPlan.rows) {
                ops.push(line(left - markStart, bottom, left - markStart - outerLen, bottom));
              }
              if (p.row !== 1) {
                ops.push(line(left - markStart, top, left - markStart - outerLen, top));
              }
            }
          } else if (gutterAvail > 0.4) {
            ops.push(line(left - 0.5, bottom, left - 0.5 - gutterAvail, bottom));
            ops.push(line(left - 0.5, top, left - 0.5 - gutterAvail, top));
          }
          // Right edge
          if (p.column === impositionPlan.columns) {
            if (outerLen > 0.4) {
              if (p.row !== impositionPlan.rows) {
                ops.push(line(right + markStart, bottom, right + markStart + outerLen, bottom));
              }
              if (p.row !== 1) {
                ops.push(line(right + markStart, top, right + markStart + outerLen, top));
              }
            }
          } else if (gutterAvail > 0.4) {
            ops.push(line(right + 0.5, bottom, right + 0.5 + gutterAvail, bottom));
            ops.push(line(right + 0.5, top, right + 0.5 + gutterAvail, top));
          }
          // Bottom edge
          if (p.row === impositionPlan.rows) {
            if (outerLen > 0.4) {
              if (p.column !== 1) {
                ops.push(line(left, bottom - markStart, left, bottom - markStart - outerLen));
              }
              if (p.column !== impositionPlan.columns) {
                ops.push(line(right, bottom - markStart, right, bottom - markStart - outerLen));
              }
            }
          } else if (gutterAvail > 0.4) {
            ops.push(line(left, bottom - 0.5, left, bottom - 0.5 - gutterAvail));
            ops.push(line(right, bottom - 0.5, right, bottom - 0.5 - gutterAvail));
          }
          // Top edge
          if (p.row === 1) {
            if (outerLen > 0.4) {
              if (p.column !== 1) {
                ops.push(line(left, top + markStart, left, top + markStart + outerLen));
              }
              if (p.column !== impositionPlan.columns) {
                ops.push(line(right, top + markStart, right, top + markStart + outerLen));
              }
            }
          } else if (gutterAvail > 0.4) {
            ops.push(line(left, top + 0.5, left, top + 0.5 + gutterAvail));
            ops.push(line(right, top + 0.5, right, top + 0.5 + gutterAvail));
          }
        }
      }
      ops.push('Q');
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
    imposition: impositionPlan,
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
  const ctx = doc.context;
  let rgbOperators = 0;
  const seenForms = new WeakSet();
  const countEntries = (entries) => {
    for (const entry of entries) {
      const stream = resolveStream(doc, entry);
      const decoded = stream ? decodedStreamBytes(stream) : null;
      if (!decoded) continue;
      rgbOperators += rewriteSpotColors(decoded, []).rgbOperators;
    }
  };
  const visitResources = (resources) => {
    if (!resources) return;
    const xobjects = resources.lookupMaybe(PDFName.of('XObject'), PDFDict);
    if (!xobjects) return;
    for (const [, value] of xobjects.entries()) {
      const xo = resolveObjDict(ctx, value);
      if (!xo) continue;
      const subtype = String(xo.get(PDFName.of('Subtype')) || '').replace(/^\//, '');
      if (subtype !== 'Form' || seenForms.has(xo)) continue;
      seenForms.add(xo);
      const stream = resolveStream(doc, value);
      const decoded = stream ? decodedStreamBytes(stream) : null;
      if (decoded) rgbOperators += rewriteSpotColors(decoded, []).rgbOperators;
      visitResources(resolveObjDict(ctx, xo.get(PDFName.of('Resources'))));
    }
  };
  for (const page of doc.getPages()) {
    countEntries(pageContentEntries(doc, page));
    visitResources(page.node.Resources ? page.node.Resources() : null);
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
  const imposed =
    spec.impose && extra && extra.tail && extra.tail.imposition && typeof extra.tail.imposition === 'object'
      ? extra.tail.imposition
      : null;
  if (spec.impose) {
    if (!imposed) {
      add('error', 'imposition-missing', 'imposition options were requested but the print tail recorded no plan');
    } else {
      if (
        imposed.mode !== spec.impose.mode ||
        imposed.columns !== spec.impose.columns ||
        imposed.rows !== spec.impose.rows ||
        Math.abs(Number(imposed.gutterPt) - Number(spec.impose.gutterPt)) > 0.02
      ) {
        add('error', 'imposition-spec', 'imposition plan does not match the requested mode, grid, or gutter');
      }
      const planIssues = validateImpositionPlan(imposed);
      if (planIssues.length) {
        add('error', 'imposition-plan', `imposition plan is invalid: ${planIssues.join('; ')}`, {
          issues: planIssues.slice(0, 20),
        });
      }
    }
  }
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
  const impositionBoxIssues = [];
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
    if (imposed && trim && Number.isFinite(Number(imposed.sheetWidthPt)) && Number.isFinite(Number(imposed.sheetHeightPt))) {
      const trimW = round4(trim[2] - trim[0]);
      const trimH = round4(trim[3] - trim[1]);
      if (
        Math.abs(trimW - Number(imposed.sheetWidthPt)) > 0.05 ||
        Math.abs(trimH - Number(imposed.sheetHeightPt)) > 0.05
      ) {
        impositionBoxIssues.push(
          `sheet ${i + 1}: TrimBox ${trimW}x${trimH} pt does not match imposed sheet ${imposed.sheetWidthPt}x${imposed.sheetHeightPt} pt`
        );
      }
    }
  }
  if (!pagesChecked) add('error', 'page-boxes-missing', 'document has no pages');
  if (boxIssues.length) {
    add('error', 'page-boxes', boxIssues.join('; '), { issues: boxIssues.slice(0, 20) });
  }
  if (imposed) {
    if (Number.isInteger(imposed.sheets) && pages.length !== imposed.sheets) {
      add(
        'error',
        'imposition-pages',
        `imposed document has ${pages.length} press sheet(s), expected ${imposed.sheets}`
      );
    }
    if (impositionBoxIssues.length) {
      add('error', 'imposition-boxes', impositionBoxIssues.join('; '), {
        issues: impositionBoxIssues.slice(0, 20),
      });
    }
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
    imposition: imposed
      ? {
          mode: imposed.mode,
          columns: imposed.columns,
          rows: imposed.rows,
          gutterIn: imposed.gutterIn,
          gutterPt: imposed.gutterPt,
          sourcePages: imposed.sourcePages,
          sheets: imposed.sheets,
          foldedSheets: imposed.foldedSheets,
          blankSlots: imposed.blankSlots,
          sheetWidthPt: imposed.sheetWidthPt,
          sheetHeightPt: imposed.sheetHeightPt,
          placements: Array.isArray(imposed.placements) ? imposed.placements.length : null,
        }
      : null,
  };
  return {
    ok: findings.every((f) => f.severity !== 'error'),
    findings,
    structure,
  };
}
