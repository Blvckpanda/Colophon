/**
 * bundle.js — capture bundles and deterministic replay.
 *
 * A bundle is one JSON file holding everything needed to reproduce a render
 * offline in the same pinned runtime:
 *
 *   - the captured source snapshot HTML (post-script, local images inlined,
 *     original base URL pinned, scripts removed so replay cannot re-run
 *     time- or network-dependent code);
 *   - every allowed HTTP(S) response the conversion used (status, sanitized
 *     headers, base64 body), keyed by absolute URL;
 *   - the effective render options (producers, drop paths/runtime handles);
 *   - the content hash, the expected PDF hash/size/page count and the expected
 *     receipt id;
 *   - the Colophon + Playwright versions and the captured Chromium version;
 *   - an unkeyed integrity hash over the whole record (tamper-evident, not a
 *     signature).
 *
 * Replay writes the snapshot to a temp file, passes the captured response map
 * into the request gate (no live network: misses fail closed as "not in
 * bundle"), forces the original content hash, and verifies the resulting PDF
 * bytes, page count and receipt id against the bundle's expectations.
 *
 * The integrity hash detects accidental or naive modification; it is not a
 * signature. A party who can rewrite the bundle can recompute the hash. For
 * provenance, sign the receipt/bundle with your own records system.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { PRODUCT_NAME, PACKAGE_NAME, VERSION } from './brand.js';
import { convert } from './pipeline.js';
import { buildReceipt } from './receipt.js';

const require = createRequire(import.meta.url);

/** File format identifier written into every bundle. */
export const BUNDLE_FORMAT = 'colophon-bundle';
/** Format version; bump on breaking bundle layout changes. */
export const BUNDLE_FORMAT_VERSION = 1;
/** Default extension appended to a source name for a bundle. */
export const BUNDLE_EXTENSION = '.colophon.json';

/** Defensive limits for untrusted bundle files. */
export const MAX_BUNDLE_BYTES = 256 * 1024 * 1024;
export const MAX_SOURCE_HTML_BYTES = 64 * 1024 * 1024;

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function playwrightVersion() {
  try {
    return require('playwright/package.json').version;
  } catch {
    return null;
  }
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key]);
    return out;
  }
  return value;
}

/**
 * Deterministic JSON: recursively sorted object keys. Used for the bundle
 * integrity hash so key order cannot change the digest.
 */
export function stableStringify(value) {
  return JSON.stringify(canonicalize(value));
}

/**
 * Integrity hash of a bundle record (everything except `bundleHash`).
 * @param {object} bundle
 * @returns {string} lowercase sha-256 hex
 */
export function computeBundleHash(bundle) {
  const copy = { ...(bundle || {}) };
  delete copy.bundleHash;
  return sha256Hex(stableStringify(copy));
}

/**
 * Default bundle path for an input: `<basename>.colophon.json` next to a local
 * input (resolved against `cwd`); URL inputs use their last path segment (or
 * `document`) in `cwd`.
 */
export function defaultBundlePath(input, cwd = process.cwd()) {
  const str = String(input);
  if (/^https?:\/\//i.test(str)) {
    let base;
    try {
      const seg = decodeURIComponent(new URL(str).pathname.split('/').filter(Boolean).pop() || '');
      base = seg.replace(/\.html?$/i, '') || 'document';
    } catch {
      base = 'document';
    }
    return path.join(cwd, base + BUNDLE_EXTENSION);
  }
  const abs = path.resolve(cwd, str);
  const stem = /\.html?$/i.test(abs) ? abs.replace(/\.html?$/i, '') : abs;
  return stem + BUNDLE_EXTENSION;
}

/** Default replay output: bundle.json -> bundle.pdf. */
export function defaultReplayPath(bundlePath) {
  const abs = path.resolve(bundlePath);
  if (/\.json$/i.test(abs)) return abs.replace(/\.json$/i, '.pdf');
  return `${abs}.pdf`;
}

/**
 * Pure rendering options a bundle may carry and replay. Deliberately an
 * allowlist, not a denylist: a bundle is untrusted input, and spreading its
 * stored options into convert() would otherwise let a crafted bundle set
 * `executablePath` (arbitrary binary launch), `browser`, `emailOut` (arbitrary
 * file write), `_allowEngineMismatch` (pin bypass), or any future runtime hook.
 * Output paths, runtime handles and internal (`_`-prefixed) options are never
 * read from the bundle; `replay()` supplies them itself.
 */
const BUNDLE_OPTION_KEYS = new Set([
  'selector',
  'format',
  'orientation',
  'background',
  'margins',
  'contentWidth',
  'contentMaxWidth',
  'email',
  'emailMaxWidth',
  'emailQuality',
  'probe',
  'teaser',
  'outline',
  'minify',
  'watermark',
  'title',
  'author',
  'subject',
  'creator',
  'waitFor',
  'waitTimeout',
  'flow',
  'pageNumbers',
  'layout',
  'fill',
  'pageFooter',
  'footerFromTitle',
  'pageHeader',
  'pageHeaderSkipFirst',
  'skipFirstPageHeader',
  'pageHeaderSkipFirstPage',
  'skipFirstPage',
  'toc',
  'preset',
  'profile',
  'maxPages',
  'fit',
  'tagged',
  'pdfa',
  'pdfa4',
  'pdfa4Conformance',
  'tagged2',
  'attachments',
  'print',
  'pdfx',
  'bleed',
  'cropMarks',
  'iccProfile',
  'iccProfileName',
  'spotColors',
  'impose',
  'gutter',
  'einvoice',
  'einvoiceXml',
  'invoiceData',
  'einvoiceFileName',
  'einvoiceConformance',
  'einvoiceVersion',
  'verify',
  'contentCheck',
  'contentThreshold',
  'allowMissingAssets',
  'showHidden',
  'targetFill',
]);

function defaultSourceLabel(input) {
  const str = String(input);
  if (/^https?:\/\//i.test(str)) return str;
  if (str === '-') return str;
  return path.basename(str);
}

function normalizeOptions(options = {}) {
  const out = {};
  for (const [key, value] of Object.entries(options || {})) {
    if (!BUNDLE_OPTION_KEYS.has(key) || value === undefined) continue;
    if (key === 'probe' && value instanceof RegExp) {
      out.probe = { __colophonRegExp: true, source: value.source, flags: value.flags };
      continue;
    }
    if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') continue;
    try {
      const cloned = JSON.parse(JSON.stringify(value));
      if (cloned !== undefined) out[key] = cloned;
    } catch {
      /* unserializable optional value: omit rather than corrupt JSON */
    }
  }
  return out;
}

function reviveOptions(stored = {}) {
  const out = {};
  for (const key of Object.keys(stored || {})) {
    if (!BUNDLE_OPTION_KEYS.has(key)) continue;
    const value = stored[key];
    if (value === undefined) continue;
    if (key === 'probe' && value && typeof value === 'object' && value.__colophonRegExp) {
      try {
        out.probe = new RegExp(String(value.source || ''), String(value.flags || ''));
      } catch {
        /* malformed pattern: drop rather than crash before rendering */
      }
      continue;
    }
    try {
      const cloned = JSON.parse(JSON.stringify(value));
      if (cloned !== undefined) out[key] = cloned;
    } catch {
      /* omit unserializable optional value */
    }
  }
  return out;
}

function serializeRequests(entries) {
  const list = entries instanceof Map ? [...entries.entries()] : Object.entries(entries || {});
  list.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const out = {};
  for (const [url, entry] of list) {
    const headers = {};
    for (const key of Object.keys((entry && entry.headers) || {}).sort()) {
      headers[key] = entry.headers[key];
    }
    out[url] = {
      status: Number(entry && entry.status) || 200,
      headers,
      body: String((entry && entry.body) || ''),
    };
  }
  return out;
}

function deserializeRequests(obj) {
  const map = new Map();
  for (const [url, entry] of Object.entries(obj || {})) {
    if (!entry || typeof entry !== 'object') continue;
    map.set(url, {
      status: Number(entry.status) || 200,
      headers: entry.headers && typeof entry.headers === 'object' ? entry.headers : {},
      body: String(entry.body || ''),
    });
  }
  return map;
}

function masterPages(result) {
  if (result && Array.isArray(result.pages) && result.pages.length) return result.pages.length;
  const v = result && result.verification;
  if (v && v.mode === 'flow' && Number.isFinite(v.pages)) return v.pages;
  if (v && Array.isArray(v.outputs) && v.outputs.length) return Math.max(...v.outputs.map((o) => Number(o.pages) || 0));
  return 0;
}

/**
 * Validate a parsed bundle object, including its integrity hash.
 * @param {object} bundle
 * @returns {{ok: boolean, errors: string[]}}
 */
export function validateBundle(bundle) {
  const errors = [];
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
    return { ok: false, errors: ['bundle must be a JSON object'] };
  }
  if (bundle.format !== BUNDLE_FORMAT) {
    errors.push(`unsupported bundle format: ${JSON.stringify(bundle.format)} (expected ${BUNDLE_FORMAT})`);
  }
  if (bundle.formatVersion !== BUNDLE_FORMAT_VERSION) {
    errors.push(`unsupported bundle formatVersion: ${JSON.stringify(bundle.formatVersion)} (expected ${BUNDLE_FORMAT_VERSION})`);
  }
  if (!bundle.createdBy || typeof bundle.createdBy !== 'object' || typeof bundle.createdBy.version !== 'string') {
    errors.push('bundle.createdBy.version is required');
  }
  if (!bundle.engine || typeof bundle.engine !== 'object' || typeof bundle.engine.playwright !== 'string') {
    errors.push('bundle.engine.playwright is required');
  }
  if (!bundle.source || typeof bundle.source !== 'object' || typeof bundle.source.html !== 'string' || !bundle.source.html.length) {
    errors.push('bundle.source.html must be a non-empty string');
  } else if (Buffer.byteLength(bundle.source.html, 'utf8') > MAX_SOURCE_HTML_BYTES) {
    errors.push(`bundle.source.html exceeds ${MAX_SOURCE_HTML_BYTES} bytes`);
  }
  if (!bundle.options || typeof bundle.options !== 'object' || Array.isArray(bundle.options)) {
    errors.push('bundle.options must be an object');
  }
  if (typeof bundle.contentHash !== 'string' || !/^[0-9a-f]{16}$/.test(bundle.contentHash)) {
    errors.push('bundle.contentHash must be 16 lowercase hex characters');
  }
  if (!bundle.assets || typeof bundle.assets !== 'object' || !bundle.assets.requests || typeof bundle.assets.requests !== 'object' || Array.isArray(bundle.assets.requests)) {
    errors.push('bundle.assets.requests must be an object');
  } else {
    const count = Object.keys(bundle.assets.requests).length;
    if (count > 20000) errors.push('bundle.assets.requests has too many entries');
    for (const [url, entry] of Object.entries(bundle.assets.requests)) {
      if (!entry || typeof entry !== 'object' || typeof entry.body !== 'string') {
        errors.push(`bundle asset ${url}: body must be a base64 string`);
        break;
      }
    }
  }
  const exp = bundle.expected;
  if (!exp || typeof exp !== 'object') {
    errors.push('bundle.expected is required');
  } else {
    if (typeof exp.pdfSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(exp.pdfSha256)) errors.push('bundle.expected.pdfSha256 must be 64 lowercase hex characters');
    if (!Number.isInteger(exp.pdfBytes) || exp.pdfBytes < 1) errors.push('bundle.expected.pdfBytes must be a positive integer');
    if (!Number.isInteger(exp.pages) || exp.pages < 1) errors.push('bundle.expected.pages must be a positive integer');
    if (typeof exp.receiptId !== 'string' || !/^rcpt_[0-9a-f]{24}$/.test(exp.receiptId)) errors.push('bundle.expected.receiptId must be a receipt id');
  }
  if (errors.length === 0) {
    const actual = computeBundleHash(bundle);
    if (bundle.bundleHash !== actual) {
      errors.push(`bundle integrity hash mismatch: computed ${actual}, found ${bundle.bundleHash || '(missing)'} — the bundle was modified or corrupted`);
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Load and validate a bundle file. Throws with a clear code on bad JSON,
 * structural errors, tampering, or unsupported format versions.
 */
export function loadBundle(bundlePath) {
  const file = path.resolve(bundlePath);
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    const err = new Error(`bundle not found: ${file}`);
    err.code = 'BUNDLE_NOT_FOUND';
    throw err;
  }
  if (!stat.isFile()) {
    const err = new Error(`bundle is not a file: ${file}`);
    err.code = 'BUNDLE_INVALID';
    throw err;
  }
  if (stat.size > MAX_BUNDLE_BYTES) {
    const err = new Error(`bundle is larger than ${MAX_BUNDLE_BYTES} bytes: ${file}`);
    err.code = 'BUNDLE_INVALID';
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    const err = new Error(`bundle is not valid JSON: ${(e && e.message) || e}`);
    err.code = 'BUNDLE_INVALID';
    throw err;
  }
  const check = validateBundle(parsed);
  if (!check.ok) {
    const integrity = check.errors.some((m) => m.includes('integrity hash'));
    const err = new Error(`Bundle validation failed: ${check.errors.join('; ')}`);
    err.code = integrity ? 'BUNDLE_TAMPERED' : 'BUNDLE_INVALID';
    err.errors = check.errors;
    throw err;
  }
  return parsed;
}

/**
 * Compare the installed runtime with the bundle's creation runtime.
 * @returns {{compatible: boolean, problems: string[], current: object}}
 */
export function assertEngineCompatible(bundle, { allowEngineMismatch = false } = {}) {
  const current = {
    colophon: VERSION,
    playwright: playwrightVersion(),
  };
  const problems = [];
  if (bundle.createdBy.version !== current.colophon) {
    problems.push(`Colophon ${bundle.createdBy.version} -> ${current.colophon}`);
  }
  if (bundle.engine.playwright !== current.playwright) {
    problems.push(`Playwright ${bundle.engine.playwright} -> ${current.playwright || 'unknown'}`);
  }
  const compatible = problems.length === 0;
  if (!compatible && !allowEngineMismatch) {
    const err = new Error(
      `Bundle engine mismatch: captured with ${problems.join('; ')}. ` +
      'Replay in the pinned runtime, or pass allowEngineMismatch to inspect a drifting replay.'
    );
    err.code = 'ENGINE_MISMATCH';
    throw err;
  }
  return { compatible, problems, current };
}

/**
 * Capture a bundle from a conversion. Writes the rendered PDF (normal convert
 * output) and a `.colophon.json` bundle, and attaches `result.bundle` metadata.
 *
 * @param {string} input file path or http(s) URL
 * @param {object} [options] convert options plus:
 *   bundleOut?: string  bundle path (default `defaultBundlePath(input)`)
 *   _label?: string     internal CLI label (e.g. '-' for stdin); not stored in options
 * @returns {Promise<object>} convert result with `bundle` metadata
 */
export async function bundle(input, options = {}) {
  const label = typeof options._label === 'string' ? options._label : defaultSourceLabel(input);
  const bundlePath = path.resolve(options.bundleOut || defaultBundlePath(input));
  const capture = { entries: new Map(), snapshotHtml: null, baseUrl: null, browserVersion: null };
  const convertOptions = { ...options, _capture: capture };
  delete convertOptions.bundleOut;

  const result = await convert(input, convertOptions);

  if (typeof capture.snapshotHtml !== 'string' || !capture.snapshotHtml) {
    const err = new Error('bundle: conversion did not capture a source snapshot');
    err.code = 'BUNDLE_CAPTURE_FAILED';
    throw err;
  }
  if (!result.contentHash) {
    const err = new Error('bundle: conversion result did not expose a content hash');
    err.code = 'BUNDLE_CAPTURE_FAILED';
    throw err;
  }
  if (path.resolve(result.master) === bundlePath) {
    const err = new Error(`bundle: bundle path collides with the PDF output: ${bundlePath}`);
    err.code = 'BUNDLE_INVALID';
    throw err;
  }

  const pdfBytes = fs.readFileSync(result.master);
  const pdfSha256 = sha256Hex(pdfBytes);
  const pages = masterPages(result);
  const originalReceipt = buildReceipt(result, { input: label });
  const html = capture.snapshotHtml;
  const requests = serializeRequests(capture.entries);

  const record = {
    format: BUNDLE_FORMAT,
    formatVersion: BUNDLE_FORMAT_VERSION,
    createdBy: { name: PRODUCT_NAME, package: PACKAGE_NAME, version: VERSION },
    engine: {
      name: 'playwright-chromium',
      playwright: playwrightVersion(),
      chromiumVersion: capture.browserVersion || null,
    },
    source: {
      label,
      kind: /^https?:\/\//i.test(String(input)) ? 'url' : label === '-' ? 'stdin' : 'file',
      baseUrl: capture.baseUrl || null,
      html,
      htmlSha256: sha256Hex(html),
      htmlBytes: Buffer.byteLength(html, 'utf8'),
    },
    options: normalizeOptions(options),
    contentHash: result.contentHash,
    assets: { requests },
    expected: {
      pdfSha256,
      pdfBytes: pdfBytes.length,
      pages,
      receiptId: originalReceipt.receiptId,
      contentHash: result.contentHash,
    },
  };
  const bundleHash = computeBundleHash(record);
  const withHash = { ...record, bundleHash };
  fs.mkdirSync(path.dirname(bundlePath), { recursive: true });
  fs.writeFileSync(bundlePath, JSON.stringify(withHash, null, 2) + '\n');

  const actual = {
    pdfSha256,
    pdfBytes: pdfBytes.length,
    pages,
    receiptId: originalReceipt.receiptId,
    contentHash: result.contentHash,
  };
  result.bundle = {
    format: BUNDLE_FORMAT,
    formatVersion: BUNDLE_FORMAT_VERSION,
    bundleHash,
    sourceHtmlSha256: record.source.htmlSha256,
    sourceLabel: label,
    expected: { ...record.expected },
    actual: { ...actual },
    matches: { pdf: true, bytes: true, pages: true, receipt: true },
    engineMatch: true,
    ok: true,
    path: bundlePath,
  };
  return result;
}

/**
 * Replay a bundle offline in the current pinned runtime. The bundle's options
 * are authoritative; only output paths and `allowEngineMismatch` may be passed.
 *
 * Returns the convert result augmented with `result.bundle`:
 *   { format, formatVersion, bundleHash, sourceHtmlSha256, sourceLabel,
 *     expected, actual, matches, engineMatch, ok, path, engineProblems }
 * `ok` is true only when the engine matched and the PDF hash, byte length,
 * page count and receipt id all match the bundle expectations. Tampered or
 * invalid bundles and engine mismatches throw before rendering.
 */
export async function replay(bundlePath, options = {}) {
  const absBundle = path.resolve(bundlePath);
  const record = loadBundle(absBundle);
  const allowEngineMismatch = !!options.allowEngineMismatch;
  const engine = assertEngineCompatible(record, { allowEngineMismatch });

  const out = options.out ? path.resolve(options.out) : defaultReplayPath(absBundle);
  const requests = deserializeRequests(record.assets.requests);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-replay-'));
  const engineState = { browserMismatch: false };
  let result;
  try {
    const sourceFile = path.join(tempDir, 'source.html');
    fs.writeFileSync(sourceFile, record.source.html);
    const replayOptions = {
      ...reviveOptions(record.options),
      out,
      ...(options.emailOut ? { emailOut: path.resolve(options.emailOut) } : {}),
      _replay: { entries: requests },
      _contentHash: record.contentHash,
      _engineState: engineState,
    };
    if (record.engine.chromiumVersion) replayOptions._requireBrowserVersion = record.engine.chromiumVersion;
    if (allowEngineMismatch) replayOptions._allowEngineMismatch = true;
    result = await convert(sourceFile, replayOptions);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  const actualBytes = fs.readFileSync(result.master);
  const actual = {
    pdfSha256: sha256Hex(actualBytes),
    pdfBytes: actualBytes.length,
    pages: masterPages(result),
    contentHash: result.contentHash || null,
  };
  const actualReceipt = buildReceipt(result, { input: record.source.label });
  actual.receiptId = actualReceipt.receiptId;

  const exp = record.expected;
  const matches = {
    pdf: actual.pdfSha256 === exp.pdfSha256,
    bytes: actual.pdfBytes === exp.pdfBytes,
    pages: actual.pages === exp.pages,
    receipt: actual.receiptId === exp.receiptId,
  };
  const browserMismatch = engineState.browserMismatch === true;
  const engineMatch = engine.compatible && !browserMismatch;
  const ok = engineMatch && matches.pdf && matches.bytes && matches.pages && matches.receipt;

  result.bundle = {
    format: record.format,
    formatVersion: record.formatVersion,
    bundleHash: record.bundleHash,
    sourceHtmlSha256: record.source.htmlSha256,
    sourceLabel: record.source.label,
    expected: exp,
    actual,
    matches,
    engineMatch,
    engineProblems: engine.problems,
    browserMismatch,
    ok,
    path: absBundle,
  };
  return result;
}
