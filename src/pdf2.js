/**
 * pdf2.js — the PDF 2.0 standards pack: structure/attachment rules, XMP/tail
 * support, and structural preflight for PDF/A-4 (4/4f/4e) and PDF/UA-2.
 *
 * What this module owns (in addition to `tagged.js`, which writes the XMP and
 * applies the metadata tail):
 *
 *   - PDF/A-4 / 4f / 4e embedded-file rules: FileSpec with F + UF +
 *     AFRelationship, an EmbeddedFile stream carrying MIME subtype +
 *     deterministic Params dates, a name-tree entry, and catalog /AF
 *     association. Attachments are sufficient data for 4f; without them the
 *     profile claims base PDF/A-4.
 *   - PDF/A-4e engineering rules: 3D streams use U3D or PRC, source
 *     `data-engineering-model` `.u3d`/`.prc` files become 3D annotations with
 *     `/3DD` and an Associated File carrying `AFRelationship /Source`,
 *     annotation types are restricted to the Annex B set
 *     (3D/RichMedia/Projection allowed), and engineering-file Associated Files
 *     carry a valid AFRelationship.
 *   - PDF/UA-2 structure rules the engine cannot provide: a single Document
 *     root element in the PDF 2.0 namespace (`http://iso.org/pdf2/ssn`), a
 *     root /Namespaces list, notes normalised to `/FENote` with stable IDs,
 *     MathML captured from the source attached as Associated Files on Formula
 *     elements (with Alt text from the source's aria-label/alt/text), and
 *     structure destinations (`/SD`) for internal links, OpenAction and
 *     outline bookmarks.
 *   - A structural preflight checked before saving. Failures here and in the
 *     external validator both fail the conversion's verification gate.
 *
 * The source-feature collector (`collectPdf2SourceInPage`) is serialized into
 * the browser and therefore self-contained: no imports, no Node scope.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  PDFArray,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFString,
} from 'pdf-lib';

/** PDF 2.0 output path (header written by finalize.js). */
export const PDF2_VERSION = '2.0';
export const PDF2_HEADER = '%PDF-2.0';
/** PDF 2.0 standard structure namespace URI. */
export const PDF2_NAMESPACE = 'http://iso.org/pdf2/ssn';

/** PDF/A-4 identification (base 4 has no conformance; 4f uses F, 4e uses E). */
export const PDF_A4_PART = '4';
export const PDF_A4_REV = '2020';
export const PDF_A4F_CONFORMANCE = 'F';
export const PDF_A4E_CONFORMANCE = 'E';

/** PDF/UA-2 identification. */
export const PDF_UA2_VERSION = '2';
export const PDF_UA2_REV = '2024';

/** The fixed PDF date string matching finalize.js's FIXED_DATE. */
export const PDF2_FIXED_DATE = 'D:20000101000000Z';

/** Engineering models supported by archive4e (PDF/A-4e 3D annotations). */
export const ENGINEERING_MODEL_FORMATS = Object.freeze({
  '.u3d': Object.freeze({ extension: '.u3d', subtype: 'U3D', mimeType: 'model/u3d' }),
  '.prc': Object.freeze({ extension: '.prc', subtype: 'PRC', mimeType: 'application/vnd.prc' }),
});
export const MAX_ENGINEERING_MODELS = 16;
export const MAX_ENGINEERING_MODEL_BYTES = 64 * 1024 * 1024;

/** Allowed /AFRelationship names for Associated Files. */
export const AF_RELATIONSHIPS = Object.freeze([
  'Source',
  'Data',
  'Alternative',
  'Supplement',
  'EncryptedPayload',
  'FormData',
  'Schema',
  'Unspecified',
]);

/**
 * In-page source feature collector (serialized into page.evaluate).
 * Reads only the DOM and returns a small, bounded object:
 *   - `math`: MathML elements, their source text alternative and outer HTML
 *   - `notes`: note-like elements (footnote/endnote/note/aside)
 *   - `models`: elements referencing a local engineering model through
 *     `data-engineering-model` (resolved on the archive4e path)
 * @returns {{math: Array<object>, notes: Array<object>, models: Array<object>}}
 */
export function collectPdf2SourceInPage() {
  const CAP_MATH = 64;
  const CAP_NOTES = 128;
  const CAP_MODELS = 16;
  const clip = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
  const describe = (el) => {
    const id = el.id ? `#${el.id}` : '';
    const cls = el.className && typeof el.className === 'string'
      ? '.' + el.className.trim().split(/\s+/)[0]
      : '';
    return `${el.tagName.toLowerCase()}${id}${cls}`.slice(0, 80);
  };
  const math = [];
  for (const el of Array.from(document.querySelectorAll('math'))) {
    if (math.length >= CAP_MATH) break;
    const alt = clip(
      el.getAttribute('alt') || el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent,
      500
    );
    math.push({
      index: math.length,
      id: el.id || null,
      alt,
      text: clip(el.textContent, 500),
      html: String(el.outerHTML || '').slice(0, 50000),
    });
  }
  const notes = [];
  const noteEls = document.querySelectorAll(
    '[role="doc-footnote"], [role="doc-endnote"], [role="note"], aside, [data-footnote], .footnote, .endnote'
  );
  for (const el of Array.from(noteEls)) {
    if (notes.length >= CAP_NOTES) break;
    const role = el.getAttribute('role');
    const cls = `${el.className && typeof el.className === 'string' ? el.className : ''} ${el.id || ''}`.toLowerCase();
    let kind = 'note';
    if (/endnote/.test(role || '') || /endnote/.test(cls)) kind = 'endnote';
    else if (/footnote/.test(role || '') || /footnote/.test(cls) || el.hasAttribute('data-footnote')) kind = 'footnote';
    else if (el.tagName.toLowerCase() === 'aside') kind = 'aside';
    notes.push({
      index: notes.length,
      kind,
      id: el.id || null,
      describe: describe(el),
      text: clip(el.textContent, 300),
    });
  }
  const models = [];
  for (const el of Array.from(document.querySelectorAll('[data-engineering-model]'))) {
    if (models.length >= CAP_MODELS) break;
    const raw = el.getAttribute('data-engineering-model');
    let desc =
      el.getAttribute('data-engineering-description') ||
      el.getAttribute('aria-label') ||
      el.getAttribute('title') ||
      el.getAttribute('alt') ||
      '';
    if (!desc && el.tagName.toLowerCase() === 'figure') {
      const cap = el.querySelector('figcaption');
      if (cap) desc = cap.textContent || '';
    }
    models.push({
      index: models.length,
      id: el.id || null,
      describe: describe(el),
      src: String(raw == null ? '' : raw).trim().slice(0, 1000),
      description: clip(desc, 500) || null,
      name: el.getAttribute('data-colophon-engineering-name') || null,
      data: el.getAttribute('data-colophon-engineering-data') || null,
    });
  }
  return { math, notes, models };
}

/**
 * In-page capture helper (serialized into page.evaluate): attach resolved
 * model bytes beside the source reference so a capture bundle snapshot can
 * replay the 3D annotation without reading the original directory.
 * @param {Array<{name: string, data: string}>} models
 * @returns {number}
 */
export function inlineEngineeringModelsInPage(models) {
  const els = Array.from(document.querySelectorAll('[data-engineering-model]'));
  let inlined = 0;
  for (let i = 0; i < els.length && i < models.length; i++) {
    const model = models[i];
    if (!model || typeof model.data !== 'string') continue;
    els[i].setAttribute('data-colophon-engineering-name', String(model.name || ''));
    els[i].setAttribute('data-colophon-engineering-data', model.data);
    inlined++;
  }
  return inlined;
}

/** Normalize a source MathML fragment into a standalone XML document. */
export function normalizeMathMlText(math) {
  const html = math && typeof math.html === 'string' ? math.html.trim() : '';
  if (!html) return null;
  if (/^<math\b/i.test(html)) {
    if (/\bxmlns\s*=/.test(html)) return html;
    return html.replace(/^<math\b/i, '<math xmlns="http://www.w3.org/1998/Math/MathML"');
  }
  return null;
}

/**
 * Validate and normalize `options.attachments`. Pure; throws with a clear
 * message for a malformed attachment or a claim combination the PDF 2.0 pack
 * cannot honour.
 * @param {Array<object>|null|undefined} list
 * @returns {Array<{name: string, data: string, encoding: string, mimeType: string, description: string|null, afRelationship: string}>}
 */
export function normalizeAttachments(list) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw new Error('attachments must be an array');
  const MAX_ATTACHMENTS = 64;
  if (list.length > MAX_ATTACHMENTS) {
    throw new Error(`attachments supports at most ${MAX_ATTACHMENTS} files`);
  }
  const seen = new Set();
  return list.map((item, i) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`attachments[${i}] must be an object`);
    }
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!name) throw new Error(`attachments[${i}].name must be a non-empty string`);
    if (/[\/\\\0]/.test(name) || name === '.' || name === '..') {
      throw new Error(`attachments[${i}].name must be a plain file name (no path separators)`);
    }
    if (seen.has(name)) throw new Error(`attachments must have unique names (duplicate: ${name})`);
    seen.add(name);
    const encoding = item.encoding == null ? 'utf8' : String(item.encoding);
    if (encoding !== 'utf8' && encoding !== 'base64') {
      throw new Error(`attachments[${i}].encoding must be "utf8" or "base64"`);
    }
    if (typeof item.data !== 'string') {
      throw new Error(`attachments[${i}].data must be a string (base64 for binary files)`);
    }
    if (encoding === 'base64' && !/^[A-Za-z0-9+/=\s]*$/.test(item.data)) {
      throw new Error(`attachments[${i}].data is not valid base64`);
    }
    const mimeType = item.mimeType == null ? 'application/octet-stream' : String(item.mimeType);
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(mimeType)) {
      throw new Error(`attachments[${i}].mimeType must be a MIME type`);
    }
    const description = item.description == null ? null : String(item.description);
    const afRelationship = item.afRelationship == null ? 'Unspecified' : String(item.afRelationship);
    if (!AF_RELATIONSHIPS.includes(afRelationship)) {
      throw new Error(
        `attachments[${i}].afRelationship must be one of ${AF_RELATIONSHIPS.join(', ')}`
      );
    }
    return { name, data: item.data, encoding, mimeType, description, afRelationship };
  });
}

/**
 * Validate and normalize the PDF 2.0 claim options. Pure; called before any
 * browser launch by convert() and the CLI.
 * @param {object} options
 * @returns {{pdfa4: boolean, pdfa4Conformance: '4'|'4e'|'4f'|null, tagged2: boolean, attachments: Array<object>}}
 */
export function normalizePdf2Options(options = {}) {
  if (options.pdfa4 != null && typeof options.pdfa4 !== 'boolean') {
    throw new Error('pdfa4 must be a boolean');
  }
  if (options.tagged2 != null && typeof options.tagged2 !== 'boolean') {
    throw new Error('tagged2 must be a boolean');
  }
  const pdfa4 = options.pdfa4 === true;
  const tagged2 = options.tagged2 === true;
  if (options.pdfa && pdfa4) {
    throw new Error('pdfa and pdfa4 cannot combine: pick one archival claim (PDF/A-2b or PDF/A-4)');
  }
  if (options.tagged && tagged2) {
    throw new Error('tagged and tagged2 cannot combine: pick one accessibility claim (PDF/UA-1 or PDF/UA-2)');
  }
  if (pdfa4 && options.tagged) {
    throw new Error('pdfa4 cannot combine with tagged (PDF/UA-1): use tagged2 for the PDF 2.0 accessibility claim');
  }
  if (options.pdfa && tagged2) {
    throw new Error('pdfa (PDF/A-2b) cannot combine with tagged2 (PDF/UA-2): use pdfa4 with tagged2');
  }
  if (options.pdfa4Conformance != null) {
    if (!pdfa4) throw new Error('pdfa4Conformance requires pdfa4');
    if (options.pdfa4Conformance !== '4' && options.pdfa4Conformance !== '4e' && options.pdfa4Conformance !== '4f') {
      throw new Error("pdfa4Conformance must be '4', '4e' or '4f'");
    }
  }
  const attachments = normalizeAttachments(options.attachments);
  if (attachments.length && !pdfa4 && !tagged2) {
    throw new Error('attachments require pdfa4 or tagged2: embedded files are part of the PDF 2.0 standards pack');
  }
  let conformance = null;
  if (pdfa4) {
    conformance = options.pdfa4Conformance ?? (attachments.length ? '4f' : '4');
    if (attachments.length && conformance === '4') {
      throw new Error("attachments under pdfa4 require pdfa4Conformance '4f' or '4e' (omit it to select 4f automatically)");
    }
  }
  return { pdfa4, pdfa4Conformance: conformance, tagged2, attachments };
}

/** Decode one normalized attachment's data to bytes. */
export function attachmentBytes(att) {
  return Buffer.from(att.data, att.encoding === 'base64' ? 'base64' : 'utf8');
}

/** Format descriptor for an engineering model file name, or null. */
export function engineeringModelFormat(name) {
  const ext = path.extname(String(name || '')).toLowerCase();
  return ENGINEERING_MODEL_FORMATS[ext] || null;
}

/**
 * Validate and normalize engineering models for PDF/A-4e 3D annotations.
 * Pure; accepts `{ name, bytes }` or `{ name, data, encoding }` entries and
 * rejects unsupported formats, empty data and collisions before tail work.
 * @param {Array<object>|null|undefined} list
 * @returns {Array<{name: string, bytes: Buffer, subtype: 'U3D'|'PRC', mimeType: string, description: string|null}>}
 */
export function normalizeEngineeringModels(list) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw new Error('engineeringModels must be an array');
  if (list.length > MAX_ENGINEERING_MODELS) {
    throw new Error(`engineeringModels supports at most ${MAX_ENGINEERING_MODELS} models`);
  }
  const MAX_ATTACHMENTS = 64;
  if (list.length > MAX_ATTACHMENTS) {
    throw new Error(`attachments supports at most ${MAX_ATTACHMENTS} files`);
  }
  const seen = new Set();
  return list.map((item, i) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`engineeringModels[${i}] must be an object`);
    }
    let name;
    if (item.name != null) {
      name = typeof item.name === 'string' ? item.name.trim() : '';
      if (!name) throw new Error(`engineeringModels[${i}].name must be a non-empty string`);
      if (/[\/\\\0]/.test(name) || name === '.' || name === '..') {
        throw new Error(`engineeringModels[${i}].name must be a plain file name (no path separators)`);
      }
    } else {
      const rawName = item.path != null ? item.path : item.src;
      name = typeof rawName === 'string'
        ? String(rawName).replace(/\\/g, '/').split('/').pop().trim()
        : '';
      if (!name) throw new Error(`engineeringModels[${i}].name must be a non-empty string`);
      if (/[\/\\\0]/.test(name) || name === '.' || name === '..') {
        throw new Error(`engineeringModels[${i}].name must be a plain file name (no path separators)`);
      }
    }
    const format = engineeringModelFormat(name);
    if (!format) {
      throw new Error(
        `Unsupported engineering model format for "${name}": expected .u3d or .prc (PDF/A-4e 3D streams)`
      );
    }
    if (seen.has(name)) {
      throw new Error(`engineeringModels must have unique names (duplicate: ${name})`);
    }
    seen.add(name);
    let bytes;
    if (item.bytes != null) {
      if (!(item.bytes instanceof Uint8Array)) {
        throw new Error(`engineeringModels[${i}].bytes must be a Buffer or Uint8Array`);
      }
      bytes = Buffer.from(item.bytes);
    } else if (typeof item.data === 'string') {
      const encoding = item.encoding == null ? 'base64' : String(item.encoding);
      if (encoding !== 'base64' && encoding !== 'utf8') {
        throw new Error(`engineeringModels[${i}].encoding must be "base64" or "utf8"`);
      }
      if (encoding === 'base64' && !/^[A-Za-z0-9+/=\s]*$/.test(item.data)) {
        throw new Error(`engineeringModels[${i}].data is not valid base64`);
      }
      bytes = Buffer.from(item.data, encoding === 'base64' ? 'base64' : 'utf8');
    } else {
      throw new Error(`engineeringModels[${i}] requires bytes or data`);
    }
    if (!bytes.length) throw new Error(`engineeringModels[${i}] (${name}) is empty`);
    if (bytes.length > MAX_ENGINEERING_MODEL_BYTES) {
      throw new Error(
        `engineeringModels[${i}] (${name}) is larger than ${MAX_ENGINEERING_MODEL_BYTES} bytes`
      );
    }
    const description = item.description == null ? null : String(item.description);
    return { name, bytes, subtype: format.subtype, mimeType: format.mimeType, description };
  });
}

/**
 * Resolve `data-engineering-model` references collected from source HTML.
 * Local paths (relative or absolute inside the source directory, symlinks
 * included) are confined to the source document's real directory, mirroring
 * the local-image asset rule; inline model data captured in a bundle snapshot
 * needs no directory. `.u3d` and `.prc` only; missing, empty, oversized,
 * escaping and unsupported references throw.
 * @param {Array<{src?: string, name?: string|null, data?: string|null, description?: string|null}>} list
 * @param {{baseDir?: string, maxBytes?: number, stat?: (p: string) => fs.Stats,
 *          read?: (p: string) => Buffer, realpath?: (p: string) => string}} [io]
 * @returns {Array<{name: string, bytes: Buffer, subtype: 'U3D'|'PRC', mimeType: string,
 *   description: string|null, source?: string}>}
 */
export function resolveEngineeringModels(list, io = {}) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw new Error('engineering models must be an array');
  if (list.length > MAX_ENGINEERING_MODELS) {
    throw new Error(`engineering models support at most ${MAX_ENGINEERING_MODELS} models`);
  }
  if (!list.length) return [];
  const maxBytes = io.maxBytes ?? MAX_ENGINEERING_MODEL_BYTES;
  const read = io.read || ((p) => fs.readFileSync(p));
  const statOf = io.stat || ((p) => fs.statSync(p));
  const realpathOf = io.realpath || ((p) => fs.realpathSync(p));
  const seen = new Set();
  const out = [];

  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`engineering model reference[${i}] must be an object`);
    }
    const description = item.description == null ? null : String(item.description);
    if (typeof item.data === 'string' && item.data.trim()) {
      const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : '';
      if (!name) throw new Error(`engineering model reference[${i}] is missing its file name`);
      if (seen.has(name)) {
        throw new Error(`engineering models must have unique names (duplicate: ${name})`);
      }
      seen.add(name);
      const [model] = normalizeEngineeringModels([
        { name, data: item.data, encoding: 'base64', description },
      ]);
      out.push(model);
      continue;
    }
    const src = typeof item.src === 'string'
      ? item.src.trim()
      : typeof item.path === 'string'
        ? item.path.trim()
        : '';
    if (!src) {
      throw new Error(`engineering model reference[${i}] is missing its path (data-engineering-model)`);
    }
    if (src.includes('\0')) throw new Error(`engineering model path contains a NUL byte: ${src}`);
    const windowsAbsolute = /^[A-Za-z]:[\\/]/.test(src);
    if (/^[a-z][a-z0-9+.-]*:/i.test(src) && !windowsAbsolute) {
      throw new Error(`Engineering model "${src}" must be a local path (no URL scheme)`);
    }
    const srcPath = src.replace(/\\/g, '/');
    const format = engineeringModelFormat(srcPath);
    if (!format) {
      const ext = path.extname(srcPath).toLowerCase() || '(none)';
      throw new Error(
        `Unsupported engineering model format "${ext}" for "${src}": expected .u3d or .prc (PDF/A-4e 3D streams)`
      );
    }
    if (!io.baseDir) {
      throw new Error(
        `Engineering model "${src}" requires a local HTML input (no source directory is available for URL, replay or service inputs)`
      );
    }
    let baseReal;
    try {
      baseReal = realpathOf(path.resolve(io.baseDir));
    } catch {
      throw new Error(`Engineering model source directory not found: ${io.baseDir}`);
    }
    const p = path.isAbsolute(srcPath) || windowsAbsolute
      ? path.resolve(srcPath)
      : path.resolve(baseReal, srcPath);
    const name = path.basename(p);
    if (seen.has(name)) {
      throw new Error(`engineering models must have unique names (duplicate: ${name})`);
    }
    seen.add(name);
    const lexicalRel = path.relative(baseReal, p);
    if (lexicalRel === '..' || lexicalRel.startsWith(`..${path.sep}`) || path.isAbsolute(lexicalRel)) {
      throw new Error(`Engineering model "${src}" is outside the source document directory`);
    }
    let real;
    try {
      real = realpathOf(p);
    } catch {
      throw new Error(`Engineering model "${src}" not found in the source document directory`);
    }
    const rel = path.relative(baseReal, real);
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      throw new Error(`Engineering model "${src}" is outside the source document directory`);
    }
    let stat = null;
    try {
      stat = statOf(real);
    } catch {
      /* missing handled below */
    }
    if (!stat) throw new Error(`Engineering model "${src}" not found in the source document directory`);
    if (typeof stat.isFile === 'function' && !stat.isFile()) {
      throw new Error(`Engineering model "${src}" is not a regular file`);
    }
    if (stat.size === 0) throw new Error(`Engineering model "${src}" is empty`);
    if (stat.size > maxBytes) {
      throw new Error(`Engineering model "${src}" is larger than ${maxBytes} bytes`);
    }
    let bytes;
    try {
      bytes = Buffer.from(read(real));
    } catch {
      throw new Error(`Engineering model "${src}" could not be read`);
    }
    if (!bytes.length) throw new Error(`Engineering model "${src}" is empty`);
    if (bytes.length > maxBytes) {
      throw new Error(`Engineering model "${src}" is larger than ${maxBytes} bytes`);
    }
    out.push({
      name,
      bytes,
      subtype: format.subtype,
      mimeType: format.mimeType,
      description,
      source: src,
    });
  }
  return out;
}

/** Read the PDF header version from bytes (null when not a PDF). */
export function readPdfVersion(bytes) {
  const head = Buffer.from(bytes).subarray(0, 8).toString('latin1');
  const m = /^%PDF-(\d+\.\d+)/.exec(head);
  return m ? m[1] : null;
}

/** Rewrite the PDF header to `%PDF-2.0` in place on a copy. */
export function setPdf2Header(bytes) {
  return setPdfHeaderVersion(bytes, '2.0');
}

/** Rewrite the PDF header to any version in place on a copy. */
export function setPdfHeaderVersion(bytes, version) {
  const out = Buffer.from(bytes);
  if (out.subarray(0, 5).toString('latin1') === '%PDF-') {
    const label = `%PDF-${String(version)}`;
    out.write(label, 0, 'latin1');
  }
  return out;
}

/**
 * Remove the trailer `/Info` dictionary when the document does not carry
 * catalog `/PieceInfo` (ISO 19005-4 §6.1.3 / PDF/A-4 and ISO 15930-9 /
 * PDF/X-6 forbid `/Info` without `/PieceInfo`). Returns true when removed.
 */
export function stripTrailerInfo(doc) {
  const ctx = doc.context;
  if (!ctx || !ctx.trailerInfo || !ctx.trailerInfo.Info) return false;
  if (doc.catalog.has(PDFName.of('PieceInfo'))) return false;
  const infoRef = ctx.trailerInfo.Info;
  delete ctx.trailerInfo.Info;
  if (infoRef instanceof PDFRef) {
    try { ctx.delete(infoRef); } catch { /* already gone */ }
  }
  return true;
}

/* ----------------------------------------------------- structure helpers */

const DICT = (ctx, value) => {
  if (value instanceof PDFDict) return value;
  if (value instanceof PDFRef) {
    try {
      return ctx.lookupMaybe(value, PDFDict) || null;
    } catch {
      return null;
    }
  }
  return null;
};

const ARRAY = (ctx, value) => {
  if (value instanceof PDFArray) return value;
  if (value instanceof PDFRef) {
    try {
      return ctx.lookupMaybe(value, PDFArray) || null;
    } catch {
      return null;
    }
  }
  return null;
};

const NAME = (value) => (value == null ? null : String(value).replace(/^\//, ''));

function addCatalogAF(doc, ref) {
  const ctx = doc.context;
  let af = ARRAY(ctx, doc.catalog.get(PDFName.of('AF')));
  if (!af) {
    af = ctx.obj([]);
    doc.catalog.set(PDFName.of('AF'), af);
  }
  af.push(ref);
}

function addElementAF(ctx, dict, ref) {
  let af = ARRAY(ctx, dict.get(PDFName.of('AF')));
  if (!af) {
    af = ctx.obj([]);
    dict.set(PDFName.of('AF'), af);
  }
  af.push(ref);
}

function nameTreeKeyBytes(key) {
  if (key instanceof PDFHexString) {
    const hex = key.asString();
    const padded = hex.length % 2 === 0 ? hex : `${hex}0`;
    return Buffer.from(padded, 'hex');
  }
  if (key instanceof PDFString) return Buffer.from(key.asString(), 'latin1');
  return Buffer.from(String(key ?? ''), 'latin1');
}

function addEmbeddedFileName(doc, name, specRef) {
  const ctx = doc.context;
  let names = DICT(ctx, doc.catalog.get(PDFName.of('Names')));
  if (!names) {
    names = ctx.obj({});
    doc.catalog.set(PDFName.of('Names'), names);
  }
  let ef = DICT(ctx, names.get(PDFName.of('EmbeddedFiles')));
  if (!ef) {
    ef = ctx.obj({});
    names.set(PDFName.of('EmbeddedFiles'), ef);
  }
  let arr = ARRAY(ctx, ef.get(PDFName.of('Names')));
  if (!arr) {
    const kids = ARRAY(ctx, ef.get(PDFName.of('Kids')));
    if (kids) {
      const leaf = ctx.obj({ Names: [PDFHexString.fromText(name), specRef] });
      kids.push(ctx.register(leaf));
      return;
    }
    arr = ctx.obj([]);
    ef.set(PDFName.of('Names'), arr);
  }
  arr.push(PDFHexString.fromText(name));
  arr.push(specRef);
  // ISO 32000-2 §7.9.6: Name tree /Names keys must be sorted in ascending
  // unsigned byte order.
  const pairs = [];
  for (let i = 0; i + 1 < arr.size(); i += 2) {
    pairs.push([arr.get(i), arr.get(i + 1)]);
  }
  pairs.sort((a, b) => Buffer.compare(nameTreeKeyBytes(a[0]), nameTreeKeyBytes(b[0])));
  const sorted = ctx.obj([]);
  for (const [k, v] of pairs) {
    sorted.push(k);
    sorted.push(v);
  }
  ef.set(PDFName.of('Names'), sorted);
}

function asciiFallback(name) {
  return String(name).replace(/[^\x20-\x7E]/g, '?');
}

/**
 * Attach one file using the PDF/A-4 / 4f / 4e Associated Files rules: FileSpec
 * with F + UF + AFRelationship, EmbeddedFile stream with subtype + fixed
 * Params dates, name-tree entry, and catalog /AF association.
 */
export function addEmbeddedFile(doc, spec) {
  const ctx = doc.context;
  const bytes = Buffer.isBuffer(spec.bytes) ? spec.bytes : Buffer.from(spec.bytes);
  const stream = ctx.flateStream(bytes, {
    Type: 'EmbeddedFile',
    Subtype: spec.mimeType || 'application/octet-stream',
    Params: {
      Size: bytes.length,
      CreationDate: PDFString.of(PDF2_FIXED_DATE),
      ModDate: PDFString.of(PDF2_FIXED_DATE),
    },
  });
  const streamRef = ctx.register(stream);
  const fileSpec = ctx.obj({
    Type: 'Filespec',
    F: PDFString.of(asciiFallback(spec.name)),
    UF: PDFHexString.fromText(spec.name),
    EF: { F: streamRef, UF: streamRef },
    Desc: spec.description ? PDFHexString.fromText(String(spec.description)) : undefined,
    AFRelationship: spec.afRelationship || 'Unspecified',
  });
  const specRef = ctx.register(fileSpec);
  addEmbeddedFileName(doc, spec.name, specRef);
  addCatalogAF(doc, specRef);
  return specRef;
}

function findOrCreatePdf2Namespace(doc, root) {
  const ctx = doc.context;
  const namespaces = ARRAY(ctx, root.get(PDFName.of('Namespaces')));
  if (namespaces) {
    for (let i = 0; i < namespaces.size(); i++) {
      const entry = namespaces.get(i);
      const nsDict = DICT(ctx, entry);
      if (!nsDict) continue;
      const uri = nsDict.get(PDFName.of('NS'));
      if (uri instanceof PDFString && uri.asString() === PDF2_NAMESPACE) {
        if (entry instanceof PDFRef) return entry;
        const ref = ctx.register(nsDict);
        namespaces.set(i, ref);
        return ref;
      }
    }
  }
  const nsDict = ctx.obj({ Type: 'Namespace', NS: PDFString.of(PDF2_NAMESPACE) });
  const nsRef = ctx.register(nsDict);
  let list = namespaces;
  if (!list) {
    list = ctx.obj([]);
    root.set(PDFName.of('Namespaces'), list);
  }
  list.push(nsRef);
  return nsRef;
}

/** Walk structure elements (resolving refs, registering inline children) and
 * build the page -> first structure element map used for /SD destinations. */
function scanStructureTree(ctx, root, rootRef) {
  const elements = [];
  const pageMap = new Map();
  const seen = new Set();

  const pageFromValue = (value, depth = 0) => {
    if (!value || depth > 3) return null;
    if (value instanceof PDFRef) {
      const d = DICT(ctx, value);
      if (d) {
        const pg = d.get(PDFName.of('Pg'));
        if (pg instanceof PDFRef) return pg;
        if (NAME(d.get(PDFName.of('S')))) {
          const nested = pageFromValue(d.get(PDFName.of('K')), depth + 1);
          if (nested) return nested;
        }
      }
      const arr = ARRAY(ctx, value);
      if (arr) {
        for (let i = 0; i < arr.size(); i++) {
          const found = pageFromValue(arr.get(i), depth + 1);
          if (found) return found;
        }
      }
      return null;
    }
    if (value instanceof PDFDict) {
      const pg = value.get(PDFName.of('Pg'));
      if (pg instanceof PDFRef) return pg;
      return pageFromValue(value.get(PDFName.of('K')), depth + 1);
    }
    if (value instanceof PDFArray) {
      for (let i = 0; i < value.size(); i++) {
        const found = pageFromValue(value.get(i), depth + 1);
        if (found) return found;
      }
    }
    return null;
  };

  const visitElem = (dict, ref, parentRef, inheritedPage) => {
    if (!dict) return;
    const refKey = ref ? String(ref) : null;
    if (refKey) {
      if (seen.has(refKey)) return;
      seen.add(refKey);
    }
    const type = NAME(dict.get(PDFName.of('S')));
    if (!type) return;
    if (!dict.has(PDFName.of('Type'))) dict.set(PDFName.of('Type'), PDFName.of('StructElem'));
    if (parentRef && !dict.has(PDFName.of('P'))) dict.set(PDFName.of('P'), parentRef);
    const pgVal = dict.get(PDFName.of('Pg'));
    let page = null;
    if (pgVal instanceof PDFRef) page = String(pgVal);
    if (!page) {
      const kidPage = pageFromValue(dict.get(PDFName.of('K')));
      if (kidPage) page = String(kidPage);
    }
    if (!page) page = inheritedPage || null;
    const element = { ref, dict, type, page };
    elements.push(element);
    if (page && ref && type !== 'Document' && !pageMap.has(page)) pageMap.set(page, element);

    const handleKid = (kid, container, key) => {
      if (kid instanceof PDFRef) {
        const d = DICT(ctx, kid);
        if (d && NAME(d.get(PDFName.of('S')))) {
          if (!d.has(PDFName.of('P'))) d.set(PDFName.of('P'), ref);
          visitElem(d, kid, ref, page);
        } else {
          const arr = ARRAY(ctx, kid);
          if (arr) for (let i = 0; i < arr.size(); i++) handleKid(arr.get(i), arr, i);
        }
        return;
      }
      if (kid instanceof PDFDict) {
        if (!NAME(kid.get(PDFName.of('S')))) return;
        const childRef = ctx.register(kid);
        if (container instanceof PDFArray) container.set(key, childRef);
        else if (container instanceof PDFDict) container.set(key, childRef);
        if (!kid.has(PDFName.of('P'))) kid.set(PDFName.of('P'), ref);
        visitElem(kid, childRef, ref, page);
      }
    };

    const k = dict.get(PDFName.of('K'));
    if (k instanceof PDFArray) {
      for (let i = 0; i < k.size(); i++) handleKid(k.get(i), k, i);
    } else if (k instanceof PDFDict) {
      handleKid(k, dict, PDFName.of('K'));
    } else if (k instanceof PDFRef) {
      const kd = DICT(ctx, k);
      if (kd && NAME(kd.get(PDFName.of('S')))) {
        if (!kd.has(PDFName.of('P'))) kd.set(PDFName.of('P'), ref);
        visitElem(kd, k, ref, page);
      } else {
        const ka = ARRAY(ctx, k);
        if (ka) for (let i = 0; i < ka.size(); i++) handleKid(ka.get(i), ka, i);
      }
    }
  };

  const handleRootKid = (kid, container, key) => {
    if (kid instanceof PDFRef) {
      const d = DICT(ctx, kid);
      if (d && NAME(d.get(PDFName.of('S')))) {
        if (!d.has(PDFName.of('P'))) d.set(PDFName.of('P'), rootRef);
        visitElem(d, kid, rootRef, null);
      } else {
        const arr = ARRAY(ctx, kid);
        if (arr) for (let i = 0; i < arr.size(); i++) handleRootKid(arr.get(i), arr, i);
      }
      return;
    }
    if (kid instanceof PDFDict) {
      if (!NAME(kid.get(PDFName.of('S')))) return;
      const childRef = ctx.register(kid);
      if (container instanceof PDFArray) container.set(key, childRef);
      else if (container instanceof PDFDict) container.set(key, childRef);
      if (!kid.has(PDFName.of('P'))) kid.set(PDFName.of('P'), rootRef);
      visitElem(kid, childRef, rootRef, null);
    }
  };

  const rootK = root.get(PDFName.of('K'));
  if (rootK instanceof PDFArray) {
    for (let i = 0; i < rootK.size(); i++) handleRootKid(rootK.get(i), rootK, i);
  } else if (rootK instanceof PDFDict) {
    handleRootKid(rootK, root, PDFName.of('K'));
  } else if (rootK instanceof PDFRef) {
    const kd = DICT(ctx, rootK);
    if (kd && NAME(kd.get(PDFName.of('S')))) {
      if (!kd.has(PDFName.of('P'))) kd.set(PDFName.of('P'), rootRef);
      visitElem(kd, rootK, rootRef, null);
    } else {
      const ka = ARRAY(ctx, rootK);
      if (ka) for (let i = 0; i < ka.size(); i++) handleRootKid(ka.get(i), ka, i);
    }
  }
  return { elements, pageMap };
}

/** Normalize the structure tree to PDF/UA-2 shape, then apply notes/MathML. */
function normalizeStructureTree(doc, opts, info) {
  const ctx = doc.context;
  let rootEntry = doc.catalog.get(PDFName.of('StructTreeRoot'));
  let root = DICT(ctx, rootEntry);
  let rootRef;
  if (!root) {
    root = ctx.obj({ Type: 'StructTreeRoot' });
    rootRef = ctx.register(root);
    doc.catalog.set(PDFName.of('StructTreeRoot'), rootRef);
  } else if (rootEntry instanceof PDFRef) {
    rootRef = rootEntry;
    if (!root.has(PDFName.of('Type'))) root.set(PDFName.of('Type'), PDFName.of('StructTreeRoot'));
  } else {
    rootRef = ctx.register(root);
    doc.catalog.set(PDFName.of('StructTreeRoot'), rootRef);
    if (!root.has(PDFName.of('Type'))) root.set(PDFName.of('Type'), PDFName.of('StructTreeRoot'));
  }
  const nsRef = findOrCreatePdf2Namespace(doc, root);

  // Ensure MarkInfo/Marked true on the catalog (UA-2 requires tagged output).
  const markInfo = DICT(ctx, doc.catalog.get(PDFName.of('MarkInfo')));
  if (markInfo) markInfo.set(PDFName.of('Marked'), ctx.obj(true));
  else doc.catalog.set(PDFName.of('MarkInfo'), ctx.obj({ Marked: true }));

  // Collect top-level kids and wrap them in one Document element if needed.
  const topKids = [];
  const pushKid = (entry, container, key) => {
    const dict = DICT(ctx, entry);
    if (!dict || !NAME(dict.get(PDFName.of('S')))) return;
    let ref;
    if (entry instanceof PDFRef) {
      ref = entry;
    } else {
      ref = ctx.register(dict);
      if (container instanceof PDFArray) container.set(key, ref);
      else if (container instanceof PDFDict) container.set(key, ref);
    }
    topKids.push({ ref, dict });
  };
  const collectArrayKids = (arr) => {
    for (let i = 0; i < arr.size(); i++) pushKid(arr.get(i), arr, i);
  };
  const kVal = root.get(PDFName.of('K'));
  if (kVal instanceof PDFArray) {
    collectArrayKids(kVal);
  } else if (kVal instanceof PDFDict) {
    if (NAME(kVal.get(PDFName.of('S')))) {
      const ref = ctx.register(kVal);
      root.set(PDFName.of('K'), ref);
      topKids.push({ ref, dict: kVal });
    }
  } else if (kVal instanceof PDFRef) {
    const kd = DICT(ctx, kVal);
    if (kd && NAME(kd.get(PDFName.of('S')))) topKids.push({ ref: kVal, dict: kd });
    else {
      const ka = ARRAY(ctx, kVal);
      if (ka) collectArrayKids(ka);
    }
  }

  let docElem = null;
  if (topKids.length === 1 && NAME(topKids[0].dict.get(PDFName.of('S'))) === 'Document') {
    docElem = topKids[0];
    docElem.dict.set(PDFName.of('S'), PDFName.of('Document'));
    docElem.dict.set(PDFName.of('NS'), nsRef);
    if (!docElem.dict.has(PDFName.of('P'))) docElem.dict.set(PDFName.of('P'), rootRef);
    root.set(PDFName.of('K'), docElem.ref);
  } else {
    const docDict = ctx.obj({ Type: 'StructElem', S: 'Document', NS: nsRef, P: rootRef, K: [] });
    const docRef = ctx.register(docDict);
    const arr = docDict.get(PDFName.of('K'));
    for (const kid of topKids) {
      kid.dict.set(PDFName.of('P'), docRef);
      arr.push(kid.ref);
    }
    root.set(PDFName.of('K'), docRef);
    docElem = { ref: docRef, dict: docDict };
  }

  const { elements, pageMap } = scanStructureTree(ctx, root, rootRef);

  // Notes: normalise Note/Footnote/Endnote to PDF 2.0 FENote, and pair the
  // first N Aside elements with source-declared notes when supplied.
  const sourceNotes = opts.sourceFeatures && Array.isArray(opts.sourceFeatures.notes)
    ? opts.sourceFeatures.notes
    : [];
  let noteIndex = 0;
  const converted = new Set();
  for (const el of elements) {
    if (!el.ref || converted.has(String(el.ref))) continue;
    const baseNote = ['Note', 'FENote', 'Footnote', 'Endnote'].includes(el.type);
    const pairedAside = el.type === 'Aside' && noteIndex < sourceNotes.length;
    if (!baseNote && !pairedAside) continue;
    converted.add(String(el.ref));
    noteIndex++;
    el.dict.set(PDFName.of('S'), PDFName.of('FENote'));
    el.dict.set(PDFName.of('NS'), nsRef);
    if (!el.dict.has(PDFName.of('ID'))) {
      el.dict.set(PDFName.of('ID'), PDFString.of(`colophon-note-${noteIndex}`));
    }
  }
  info.notes = {
    source: sourceNotes.length,
    tagged: noteIndex,
    unmapped: Math.max(0, sourceNotes.length - noteIndex),
  };

  // MathML: embed each source <math> as a MathML Associated File and attach
  // it to the matching Formula structure element in document order.
  const sourceMath = opts.sourceFeatures && Array.isArray(opts.sourceFeatures.math)
    ? opts.sourceFeatures.math
    : [];
  const formulas = elements.filter((el) => el.type === 'Formula');
  info.mathml = { source: sourceMath.length, attached: 0, mapped: 0 };
  sourceMath.forEach((math, i) => {
    const xml = normalizeMathMlText(math);
    if (!xml) return;
    const alt = String((math && (math.alt || math.text)) || '').trim();
    const ref = addEmbeddedFile(doc, {
      name: `mathml-${String(i + 1).padStart(3, '0')}.mml`,
      bytes: Buffer.from(xml, 'utf8'),
      mimeType: 'application/mathml+xml',
      description: alt || `MathML formula ${i + 1}`,
      afRelationship: 'Supplement',
    });
    info.mathml.attached++;
    const formula = formulas[i];
    if (formula) {
      addElementAF(ctx, formula.dict, ref);
      formula.dict.set(PDFName.of('NS'), nsRef);
      if (!formula.dict.has(PDFName.of('Alt')) && alt) {
        formula.dict.set(PDFName.of('Alt'), PDFHexString.fromText(alt.slice(0, 1000)));
      }
      info.mathml.mapped++;
    }
  });

  info.structure = {
    documentRoot: true,
    pdf2Namespace: PDF2_NAMESPACE,
    elements: elements.length,
    notes: noteIndex,
    formulas: formulas.length,
    pageElements: pageMap.size,
  };
  return { root, rootRef, nsRef, docElem, elements, pageMap };
}

/**
 * Add one engineering model as a PDF 3D annotation on a page: a `/Type /3D`
 * stream (Subtype U3D or PRC), a FileSpec Associated File with
 * `/AFRelationship /Source` attached to the annotation (and catalog), a
 * non-empty Rect, Print flag and an appearance Form XObject so the annotation
 * satisfies PDF/A-4e annotation rules. Object creation order is deterministic.
 */
function add3DModelAnnotation(doc, model, slot) {
  const ctx = doc.context;
  const pages = doc.getPages();
  if (!pages.length) throw new Error('engineering 3D annotation requires at least one page');
  const page = pages[slot % pages.length];
  const size = 48;
  const baseStream = ctx.flateStream(model.bytes, {
    Type: '3D',
    Subtype: model.subtype,
  });
  const streamRef = ctx.register(baseStream);
  const specRef = addEmbeddedFile(doc, {
    name: model.name,
    bytes: model.bytes,
    mimeType: model.mimeType,
    description: model.description || `Engineering model ${model.name}`,
    afRelationship: 'Source',
  });
  const appearanceRef = ctx.register(
    ctx.flateStream(Buffer.from('q\nQ\n', 'latin1'), {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, size, size],
      Resources: ctx.obj({}),
    })
  );
  const { width, height } = page.getSize();
  const stack = Math.floor(slot / pages.length);
  const margin = 12;
  const step = size + 6;
  const rawX = margin + (stack % 4) * step;
  const rawY = margin + Math.floor(stack / 4) * step;
  const x = Math.max(0, Math.min(rawX, Math.max(0, width - size)));
  const y = Math.max(0, Math.min(rawY, Math.max(0, height - size)));
  const label = model.description || `Engineering model ${model.name}`;
  const annot = ctx.obj({
    Type: 'Annot',
    Subtype: '3D',
    Rect: [x, y, x + size, y + size],
    F: 4,
    T: PDFString.of(`colophon-3d-${slot + 1}`),
    NM: PDFString.of(`colophon-3d-${slot + 1}`),
    Contents: PDFHexString.fromText(String(label).slice(0, 1000)),
    '3DD': streamRef,
    AF: [specRef],
    AP: { N: appearanceRef },
  });
  const pageRef = page.ref || page.indirectReference;
  if (pageRef) annot.set(PDFName.of('P'), pageRef);
  const annotRef = ctx.register(annot);
  let annots = page.node.Annots ? page.node.Annots() : null;
  if (!annots) {
    annots = ctx.obj([]);
    page.node.set(PDFName.of('Annots'), annots);
  }
  annots.push(annotRef);
  return { streamRef, specRef, annotRef };
}

/**
 * Apply the PDF 2.0 tail pieces owned by this module: attachments, 3D
 * engineering annotations (archive4e), structure normalization (for tagged2),
 * notes and MathML Associated Files. Called from tagged.js only for
 * pdfa4/tagged2 outputs.
 */
export function applyPdf2Tail(doc, opts = {}) {
  const info = {
    attachments: 0,
    engineeringModels: [],
    notes: { source: 0, tagged: 0, unmapped: 0 },
    mathml: { source: 0, attached: 0, mapped: 0 },
    structure: null,
  };
  const structure = opts.tagged2 ? normalizeStructureTree(doc, opts, info) : null;
  const attachments = Array.isArray(opts.attachments) ? opts.attachments : [];
  const attachmentNames = new Set();
  for (const att of attachments) {
    addEmbeddedFile(doc, {
      name: att.name,
      bytes: attachmentBytes(att),
      mimeType: att.mimeType,
      description: att.description,
      afRelationship: att.afRelationship,
    });
    attachmentNames.add(att.name);
    info.attachments++;
  }
  const wantsEngineering = opts.pdfa4 && opts.pdfa4Conformance === '4e';
  const sourceModels = opts.sourceFeatures && Array.isArray(opts.sourceFeatures.models)
    ? opts.sourceFeatures.models
    : [];
  if (wantsEngineering && sourceModels.length) {
    const models = normalizeEngineeringModels(sourceModels);
    for (let i = 0; i < models.length; i++) {
      if (attachmentNames.has(models[i].name)) {
        throw new Error(
          `Engineering model "${models[i].name}" collides with an attachment of the same name`
        );
      }
      add3DModelAnnotation(doc, models[i], i);
      info.engineeringModels.push(models[i].name);
    }
  }
  if (opts.pdfa4) stripTrailerInfo(doc);
  return { ...info, hasStructureRoot: !!structure };
}

/**
 * Patch internal destinations to PDF 2.0 structure destinations (`/SD`) using
 * the page -> first structure element map. Works on link annotations (GoTo
 * actions and explicit /Dest arrays), catalog /OpenAction, and outline items.
 * @returns {{destinations: number, structureDestinations: number, missing: number}}
 */
export function applyPdf2Destinations(doc) {
  const ctx = doc.context;
  const stats = { destinations: 0, structureDestinations: 0, missing: 0 };
  const rootEntry = doc.catalog.get(PDFName.of('StructTreeRoot'));
  const root = DICT(ctx, rootEntry);
  if (!root) return stats;
  const rootRef = rootEntry instanceof PDFRef ? rootEntry : null;
  const { pageMap } = scanStructureTree(ctx, root, rootRef);
  const sdFor = (pageRef) => {
    const elem = pageMap.get(String(pageRef));
    if (!elem || !elem.ref) return null;
    return ctx.obj([elem.ref, PDFName.of('Fit')]);
  };
  const destName = (value) => {
    if (value instanceof PDFString || value instanceof PDFHexString) return value.decodeText();
    if (value instanceof PDFName) return NAME(value);
    return null;
  };
  const lookupNameTree = (node, name, depth = 0) => {
    if (!node || depth > 8) return null;
    const dict = DICT(ctx, node);
    if (!dict) return null;
    const names = ARRAY(ctx, dict.get(PDFName.of('Names')));
    if (names) {
      for (let i = 0; i + 1 < names.size(); i += 2) {
        const key = names.get(i);
        const text = key instanceof PDFString || key instanceof PDFHexString
          ? key.decodeText()
          : NAME(key);
        if (text === name) return names.get(i + 1);
      }
    }
    const kids = ARRAY(ctx, dict.get(PDFName.of('Kids')));
    if (kids) {
      for (let i = 0; i < kids.size(); i++) {
        const found = lookupNameTree(kids.get(i), name, depth + 1);
        if (found) return found;
      }
    }
    return null;
  };
  const resolveDestArray = (value, depth = 0) => {
    if (!value || depth > 4) return null;
    const arr = ARRAY(ctx, value);
    if (arr) return arr;
    const name = destName(value);
    if (!name) return null;
    const dests = DICT(ctx, doc.catalog.get(PDFName.of('Dests')));
    if (dests) {
      const entry = dests.get(PDFName.of(name));
      if (entry) {
        const entryDict = DICT(ctx, entry);
        if (entryDict && entryDict.has(PDFName.of('D'))) {
          return resolveDestArray(entryDict.get(PDFName.of('D')), depth + 1);
        }
        const entryArr = ARRAY(ctx, entry);
        if (entryArr) return entryArr;
      }
    }
    const names = DICT(ctx, doc.catalog.get(PDFName.of('Names')));
    const destsTree = names ? names.get(PDFName.of('Dests')) : null;
    if (destsTree) {
      const found = lookupNameTree(destsTree, name);
      if (found) {
        const foundDict = DICT(ctx, found);
        if (foundDict && foundDict.has(PDFName.of('D'))) {
          return resolveDestArray(foundDict.get(PDFName.of('D')), depth + 1);
        }
        const foundArr = ARRAY(ctx, found);
        if (foundArr) return foundArr;
      }
    }
    return null;
  };
  const patchDest = (value, container) => {
    const arr = resolveDestArray(value);
    if (!arr || arr.size() === 0) return false;
    const first = arr.get(0);
    if (!(first instanceof PDFRef)) return false;
    const sd = sdFor(first);
    if (!sd) return false;
    container.set(PDFName.of('SD'), sd);
    return true;
  };
  const patchAction = (actionVal) => {
    const action = DICT(ctx, actionVal);
    if (!action || NAME(action.get(PDFName.of('S'))) !== 'GoTo') return;
    const d = action.get(PDFName.of('D'));
    if (d === undefined) return;
    stats.destinations++;
    if (patchDest(d, action)) stats.structureDestinations++;
    else stats.missing++;
  };

  // Link annotations on every page.
  for (const page of doc.getPages()) {
    const annots = page.node.Annots ? page.node.Annots() : null;
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      const annot = DICT(ctx, annots.get(i));
      if (!annot || NAME(annot.get(PDFName.of('Subtype'))) !== 'Link') continue;
      const a = annot.get(PDFName.of('A'));
      if (a !== undefined) {
        patchAction(a);
        continue;
      }
      const dest = annot.get(PDFName.of('Dest'));
      if (dest === undefined) continue;
      stats.destinations++;
      const arr = resolveDestArray(dest);
      const first = arr && arr.size() ? arr.get(0) : null;
      const sd = first instanceof PDFRef ? sdFor(first) : null;
      if (!sd) {
        stats.missing++;
        continue;
      }
      // Convert the explicit page destination into a backward-compatible
      // GoTo action carrying both /D (PDF 1.x) and /SD (PDF 2.0 / UA-2).
      annot.delete(PDFName.of('Dest'));
      annot.set(PDFName.of('A'), ctx.obj({ Type: 'Action', S: 'GoTo', D: arr, SD: sd }));
      stats.structureDestinations++;
    }
  }

  // Catalog OpenAction, when it is an internal destination/action.
  const openAction = doc.catalog.get(PDFName.of('OpenAction'));
  if (openAction !== undefined) {
    const action = DICT(ctx, openAction);
    if (action) {
      patchAction(openAction);
    } else {
      const arr = resolveDestArray(openAction);
      if (arr && arr.size() && arr.get(0) instanceof PDFRef) {
        stats.destinations++;
        const sd = sdFor(arr.get(0));
        if (sd) {
          doc.catalog.set(
            PDFName.of('OpenAction'),
            ctx.obj({ Type: 'Action', S: 'GoTo', D: arr, SD: sd })
          );
          stats.structureDestinations++;
        } else {
          stats.missing++;
        }
      }
    }
  }

  // Outline bookmarks: keep /Dest for PDF 1.x readers and add /SD recursively
  // across both sibling (/Next) and child (/First) chains.
  const outlines = DICT(ctx, doc.catalog.get(PDFName.of('Outlines')));
  if (outlines) {
    const seenItems = new Set();
    const walkOutline = (firstVal) => {
      let item = DICT(ctx, firstVal);
      while (item) {
        const itemRef = ctx.getObjectRef(item);
        const key = itemRef ? String(itemRef) : null;
        if (key) {
          if (seenItems.has(key)) break;
          seenItems.add(key);
        }
        const a = item.get(PDFName.of('A'));
        if (a !== undefined) {
          patchAction(a);
        } else {
          const dest = item.get(PDFName.of('Dest'));
          if (dest !== undefined) {
            stats.destinations++;
            const arr = resolveDestArray(dest);
            const first = arr && arr.size() ? arr.get(0) : null;
            const sd = first instanceof PDFRef ? sdFor(first) : null;
            if (sd) {
              item.set(PDFName.of('SD'), sd);
              stats.structureDestinations++;
            } else {
              stats.missing++;
            }
          }
        }
        const child = item.get(PDFName.of('First'));
        if (child !== undefined) walkOutline(child);
        item = DICT(ctx, item.get(PDFName.of('Next')));
      }
    };
    walkOutline(outlines.get(PDFName.of('First')));
  }
  return stats;
}

/* ------------------------------------------------------ structural checks */

export function inspectFonts(doc) {
  const ctx = doc.context;
  const seen = new Set();
  const seenXObjects = new Set();
  const unembedded = [];
  let total = 0;
  const objDict = (value) => {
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
  };
  const checkFont = (fontDict) => {
    if (!fontDict) return;
    const ref = ctx.getObjectRef(fontDict);
    const key = ref ? String(ref) : null;
    if (key) {
      if (seen.has(key)) return;
      seen.add(key);
    }
    total++;
    const subtype = NAME(fontDict.get(PDFName.of('Subtype')));
    const base = fontDict.get(PDFName.of('BaseFont'));
    const name = base ? String(base).replace(/^\//, '') : '(unnamed)';
    if (subtype === 'Type3') return;
    if (subtype === 'Type0') {
      const descendants = ARRAY(ctx, fontDict.get(PDFName.of('DescendantFonts')));
      if (!descendants || descendants.size() === 0) {
        unembedded.push(name);
        return;
      }
      let allEmbedded = true;
      for (let i = 0; i < descendants.size(); i++) {
        const d = DICT(ctx, descendants.get(i));
        if (!isSimpleFontEmbedded(ctx, d)) allEmbedded = false;
      }
      if (!allEmbedded) unembedded.push(name);
      return;
    }
    if (!isSimpleFontEmbedded(ctx, fontDict)) unembedded.push(name);
  };
  const inspectResources = (resources) => {
    if (!resources) return;
    const fonts = DICT(ctx, resources.get(PDFName.of('Font')));
    if (fonts) {
      for (const [, value] of fonts.entries()) checkFont(DICT(ctx, value));
    }
    const xobjects = DICT(ctx, resources.get(PDFName.of('XObject')));
    if (xobjects) {
      for (const [, value] of xobjects.entries()) {
        const key = value instanceof PDFRef ? String(value) : null;
        if (key) {
          if (seenXObjects.has(key)) continue;
          seenXObjects.add(key);
        }
        const xo = objDict(value);
        if (!xo || NAME(xo.get(PDFName.of('Subtype'))) !== 'Form') continue;
        inspectResources(DICT(ctx, xo.get(PDFName.of('Resources'))));
      }
    }
  };
  for (const page of doc.getPages()) {
    inspectResources(page.node.Resources ? page.node.Resources() : null);
  }
  return { total, embedded: total - unembedded.length, unembedded: unembedded.slice(0, 20) };
}

function isSimpleFontEmbedded(ctx, fontDict) {
  if (!fontDict) return false;
  const subtype = NAME(fontDict.get(PDFName.of('Subtype')));
  if (subtype === 'Type3') return true;
  const desc = DICT(ctx, fontDict.get(PDFName.of('FontDescriptor')));
  if (!desc) return false;
  return ['FontFile', 'FontFile2', 'FontFile3'].some((key) => desc.has(PDFName.of(key)));
}

function collectNameTree(ctx, node, out) {
  const dict = DICT(ctx, node);
  if (!dict) return;
  const names = ARRAY(ctx, dict.get(PDFName.of('Names')));
  if (names) {
    for (let i = 0; i + 1 < names.size(); i += 2) {
      const key = names.get(i);
      const value = names.get(i + 1);
      const name = key instanceof PDFString || key instanceof PDFHexString ? key.decodeText() : String(key);
      out.push({ name, value, ref: value instanceof PDFRef ? value : null });
    }
  }
  const kids = ARRAY(ctx, dict.get(PDFName.of('Kids')));
  if (kids) for (let i = 0; i < kids.size(); i++) collectNameTree(ctx, kids.get(i), out);
}

export function inspectEmbeddedFiles(doc) {
  const ctx = doc.context;
  const names = DICT(ctx, doc.catalog.get(PDFName.of('Names')));
  const ef = names ? DICT(ctx, names.get(PDFName.of('EmbeddedFiles'))) : null;
  const entries = [];
  if (ef) collectNameTree(ctx, ef, entries);
  const catalogAF = ARRAY(ctx, doc.catalog.get(PDFName.of('AF')));
  const afRefs = new Set();
  if (catalogAF) {
    for (let i = 0; i < catalogAF.size(); i++) {
      const v = catalogAF.get(i);
      if (v instanceof PDFRef) afRefs.add(String(v));
    }
  }
  const issues = [];
  const files = [];
  for (const entry of entries) {
    const spec = DICT(ctx, entry.value);
    if (!spec) {
      issues.push(`${entry.name}: FileSpec is missing`);
      continue;
    }
    const missing = [];
    const invalid = [];
    if (!spec.has(PDFName.of('F'))) missing.push('F');
    if (!spec.has(PDFName.of('UF'))) missing.push('UF');
    const afVal = spec.get(PDFName.of('AFRelationship'));
    const afRelationship = afVal ? NAME(afVal) : null;
    if (!afVal) missing.push('AFRelationship');
    else if (!AF_RELATIONSHIPS.includes(afRelationship)) {
      invalid.push(`AFRelationship (got ${afRelationship})`);
    }
    const efDict = DICT(ctx, spec.get(PDFName.of('EF')));
    const streamVal = efDict ? efDict.get(PDFName.of('F')) : null;
    const stream = streamVal instanceof PDFRef
      ? ctx.lookupMaybe(streamVal, PDFRawStream)
      : streamVal instanceof PDFRawStream
        ? streamVal
        : null;
    if (!efDict || !stream) missing.push('EF/F stream');
    else {
      if (NAME(stream.dict.get(PDFName.of('Type'))) !== 'EmbeddedFile') missing.push('Type=EmbeddedFile');
      if (!stream.dict.has(PDFName.of('Subtype'))) missing.push('Subtype');
      const params = DICT(ctx, stream.dict.get(PDFName.of('Params')));
      if (!params || !params.has(PDFName.of('ModDate'))) missing.push('Params/ModDate');
    }
    if (entry.ref && !afRefs.has(String(entry.ref))) missing.push('catalog AF');
    if (missing.length) issues.push(`${entry.name}: missing ${missing.join(', ')}`);
    if (invalid.length) issues.push(`${entry.name}: invalid ${invalid.join(', ')}`);
    files.push({
      name: entry.name,
      afRelationship,
      valid: missing.length === 0 && invalid.length === 0,
    });
  }
  return { count: entries.length, files, issues };
}

/** Annotation subtypes permitted for a PDF/A-4e conforming file. */
const PDFA4E_ANNOTATION_SUBTYPES = Object.freeze([
  'Text',
  'Link',
  'FreeText',
  'Line',
  'Square',
  'Circle',
  'Polygon',
  'PolyLine',
  'Highlight',
  'Underline',
  'Squiggly',
  'StrikeOut',
  'Stamp',
  'Caret',
  'Ink',
  'Popup',
  'Widget',
  'PrinterMark',
  'TrapNet',
  'Watermark',
  'Redact',
  '3D',
  'Projection',
  'RichMedia',
]);

/**
 * Inspect PDF/A-4e engineering content: 3D streams must use U3D or PRC
 * (ISO 19005-4 §6.1.6.1), annotation types are restricted to the Annex B
 * set (3D, RichMedia and Projection are the 4e additions; Sound, Screen, Movie
 * and FileAttachment are not permitted in 4e), and each 3D annotation must
 * reference a valid 3D stream (`/3DD`) plus an Associated File carrying
 * `/AFRelationship /Source`.
 */
export function inspectEngineeringContent(doc) {
  const ctx = doc.context;
  const streams = [];
  const annotations = [];
  const issues = [];
  const streamDictOf = (value) => {
    if (value instanceof PDFRawStream) return value.dict;
    if (value instanceof PDFDict) return value;
    if (value instanceof PDFRef) {
      try {
        const looked = ctx.lookup(value);
        if (looked instanceof PDFRawStream) return looked.dict;
        if (looked instanceof PDFDict) return looked;
      } catch {
        return null;
      }
    }
    if (value && value.dict instanceof PDFDict) return value.dict;
    return null;
  };
  for (const [, obj] of ctx.enumerateIndirectObjects()) {
    const dict = obj instanceof PDFDict ? obj : obj && obj.dict instanceof PDFDict ? obj.dict : null;
    if (!dict) continue;
    if (NAME(dict.get(PDFName.of('Type'))) === '3D') {
      const subtype = NAME(dict.get(PDFName.of('Subtype')));
      streams.push(subtype || null);
      if (subtype !== 'U3D' && subtype !== 'PRC') {
        issues.push(`3D stream Subtype must be U3D or PRC (got ${subtype || 'none'})`);
      }
    }
  }
  const seen = new Set();
  const checkAnnot = (value) => {
    const annot = DICT(ctx, value);
    if (!annot) return;
    const ref = ctx.getObjectRef(annot);
    if (ref) {
      if (seen.has(String(ref))) return;
      seen.add(String(ref));
    }
    const subtype = NAME(annot.get(PDFName.of('Subtype')));
    if (!subtype) return;
    annotations.push(subtype);
    if (!PDFA4E_ANNOTATION_SUBTYPES.includes(subtype)) {
      issues.push(`annotation subtype ${subtype} is not permitted in PDF/A-4e`);
    }
    if (subtype === '3D') {
      const dd = streamDictOf(annot.get(PDFName.of('3DD')));
      if (!dd || NAME(dd.get(PDFName.of('Type'))) !== '3D') {
        issues.push('3D annotation is missing a /3DD 3D stream');
      }
      const af = ARRAY(ctx, annot.get(PDFName.of('AF')));
      let hasSource = false;
      if (af) {
        for (let i = 0; i < af.size(); i++) {
          const spec = DICT(ctx, af.get(i));
          if (spec && NAME(spec.get(PDFName.of('AFRelationship'))) === 'Source') {
            hasSource = true;
            break;
          }
        }
      }
      if (!hasSource) {
        issues.push('3D annotation is missing an Associated File with AFRelationship /Source');
      }
    }
  };
  for (const page of doc.getPages()) {
    const annots = page.node.Annots ? page.node.Annots() : null;
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) checkAnnot(annots.get(i));
  }
  return { streams, annotations, issues };
}

export function inspectXmpBytes(doc) {
  const ctx = doc.context;
  const metaVal = doc.catalog.get(PDFName.of('Metadata'));
  const stream = metaVal instanceof PDFRef
    ? ctx.lookupMaybe(metaVal, PDFRawStream)
    : metaVal instanceof PDFRawStream
      ? metaVal
      : null;
  if (!stream) return '';
  return Buffer.from(stream.contents || []).toString('utf8');
}

/**
 * Structural preflight before saving/writing the artifact. Returns findings
 * and a compact structure summary for the receipt. Any error finding fails
 * the standards gate even if an external validator is unavailable.
 */
export function checkPdf2Structure(doc, opts = {}, extra = {}) {
  const ctx = doc.context;
  const findings = [];
  const add = (severity, claim, code, description, detail) => {
    findings.push({ severity, claim, code, description, detail: detail ?? null });
  };
  const xmp = inspectXmpBytes(doc);
  const fonts = inspectFonts(doc);
  const embedded = inspectEmbeddedFiles(doc);
  const engineering = opts.pdfa4 && opts.pdfa4Conformance === '4e'
    ? inspectEngineeringContent(doc)
    : null;

  if (opts.pdfa4) {
    const conformance = opts.pdfa4Conformance === '4f'
      ? '4f'
      : opts.pdfa4Conformance === '4e'
        ? '4e'
        : null;
    const claim = conformance === '4f' ? 'PDF/A-4f' : conformance === '4e' ? 'PDF/A-4e' : 'PDF/A-4';
    if (!doc.catalog.has(PDFName.of('Metadata'))) {
      add('error', claim, 'xmp-missing', 'catalog /Metadata XMP packet is missing');
    } else {
      if (!xmp.includes(`<pdfaid:part>${PDF_A4_PART}</pdfaid:part>`)) {
        add('error', claim, 'xmp-pdfaid-part', `XMP does not identify pdfaid:part ${PDF_A4_PART}`);
      }
      if (!xmp.includes(`<pdfaid:rev>${PDF_A4_REV}</pdfaid:rev>`)) {
        add('error', claim, 'xmp-pdfaid-rev', `XMP does not carry pdfaid:rev ${PDF_A4_REV}`);
      }
      const expected = conformance === '4f'
        ? PDF_A4F_CONFORMANCE
        : conformance === '4e'
          ? PDF_A4E_CONFORMANCE
          : null;
      if (expected && !xmp.includes(`<pdfaid:conformance>${expected}</pdfaid:conformance>`)) {
        add(
          'error',
          claim,
          conformance === '4f' ? 'xmp-pdfa4f-conformance' : 'xmp-pdfa4e-conformance',
          `XMP does not identify ${claim} conformance ${expected}`
        );
      }
    }
    const intents = ARRAY(ctx, doc.catalog.get(PDFName.of('OutputIntents')));
    const firstIntent = intents && intents.size() ? DICT(ctx, intents.get(0)) : null;
    const intentSubtype = firstIntent ? NAME(firstIntent.get(PDFName.of('S'))) : null;
    if (!firstIntent || intentSubtype !== 'GTS_PDFA1' || !firstIntent.has(PDFName.of('DestOutputProfile'))) {
      add('error', claim, 'output-intent', 'PDF/A output intent (GTS_PDFA1 + DestOutputProfile) is missing');
    }
    if (fonts.unembedded.length) {
      add(
        'error',
        claim,
        'font-not-embedded',
        `font(s) not embedded: ${fonts.unembedded.join(', ')}`,
        { unembedded: fonts.unembedded }
      );
    }
    if (embedded.issues.length) {
      add('error', claim, 'embedded-file-rules', embedded.issues.join('; '), { issues: embedded.issues });
    }
    if (engineering && engineering.issues.length) {
      add('error', claim, 'engineering-rules', engineering.issues.join('; '), { issues: engineering.issues });
    }
    if (ctx.trailerInfo && ctx.trailerInfo.Info && !doc.catalog.has(PDFName.of('PieceInfo'))) {
      add(
        'error',
        claim,
        'info-dictionary-present',
        'PDF/A-4 (ISO 19005-4 §6.1.3) forbids trailer /Info without catalog /PieceInfo'
      );
    }
  }

  if (opts.tagged2) {
    const claim = 'PDF/UA-2';
    if (!xmp.includes(`<pdfuaid:part>${PDF_UA2_VERSION}</pdfuaid:part>`)) {
      add('error', claim, 'xmp-pdfuaid-part', `XMP does not identify pdfuaid:part ${PDF_UA2_VERSION}`);
    }
    if (!xmp.includes(`<pdfuaid:rev>${PDF_UA2_REV}</pdfuaid:rev>`)) {
      add('error', claim, 'xmp-pdfuaid-rev', `XMP does not carry pdfuaid:rev ${PDF_UA2_REV}`);
    }
    const root = DICT(ctx, doc.catalog.get(PDFName.of('StructTreeRoot')));
    let top = [];
    if (root) {
      const k = root.get(PDFName.of('K'));
      if (k instanceof PDFArray) {
        for (let i = 0; i < k.size(); i++) {
          const d = DICT(ctx, k.get(i));
          if (d && NAME(d.get(PDFName.of('S')))) top.push(d);
        }
      } else {
        const d = DICT(ctx, k);
        if (d && NAME(d.get(PDFName.of('S')))) top.push(d);
      }
    }
    const docElem = top.length === 1 ? top[0] : null;
    const nsDict = docElem ? DICT(ctx, docElem.get(PDFName.of('NS'))) : null;
    const nsVal = nsDict ? nsDict.get(PDFName.of('NS')) : null;
    const nsUri = nsVal instanceof PDFString ? nsVal.asString() : null;
    if (top.length !== 1 || NAME(docElem && docElem.get(PDFName.of('S'))) !== 'Document' || nsUri !== PDF2_NAMESPACE) {
      add(
        'error',
        claim,
        'structure-root',
        'StructTreeRoot must contain a single Document element in the PDF 2.0 namespace'
      );
    }
    if (fonts.unembedded.length) {
      add(
        'error',
        claim,
        'font-not-embedded',
        `font(s) not embedded: ${fonts.unembedded.join(', ')}`,
        { unembedded: fonts.unembedded }
      );
    }
    if (embedded.issues.length) {
      add('error', claim, 'associated-file-rules', embedded.issues.join('; '), { issues: embedded.issues });
    }
    const tailInfo = extra && extra.tail ? extra.tail : null;
    const mathInfo = (tailInfo && tailInfo.mathml) || { source: 0, attached: 0, mapped: 0 };
    const noteInfo = (tailInfo && tailInfo.notes) || { source: 0, tagged: 0, unmapped: 0 };
    if (mathInfo.source > 0 && mathInfo.mapped < mathInfo.source) {
      add(
        'warning',
        claim,
        'mathml-unmapped',
        `${mathInfo.source - mathInfo.mapped} source MathML element(s) had no matching Formula structure element; files were embedded as document-level Associated Files`
      );
    }
    if (noteInfo.unmapped > 0) {
      add(
        'warning',
        claim,
        'notes-unmapped',
        `${noteInfo.unmapped} source note element(s) had no matching note structure element`
      );
    }
    const dest = (extra && extra.destinations) || { destinations: 0, structureDestinations: 0, missing: 0 };
    if (dest.destinations > 0 && dest.missing > 0) {
      add(
        'error',
        claim,
        'structure-destination',
        `${dest.missing} of ${dest.destinations} internal destination(s) have no structure destination (/SD)`
      );
    }
  }

  const tailInfo = extra && extra.tail ? extra.tail : null;
  const structure = {
    fonts,
    embeddedFiles: { count: embedded.count, files: embedded.files, issues: embedded.issues },
    engineering,
    structure: tailInfo ? tailInfo.structure : null,
    notes: tailInfo ? tailInfo.notes : null,
    mathml: tailInfo ? tailInfo.mathml : null,
    destinations: (extra && extra.destinations) || null,
    attachments: tailInfo ? tailInfo.attachments : 0,
  };
  return { ok: findings.every((f) => f.severity !== 'error'), findings, structure };
}
