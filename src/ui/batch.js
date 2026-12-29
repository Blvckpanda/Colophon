/**
 * ui/batch.js — server-side batch conversion jobs for the local UI.
 *
 * The browser uploads a template and an optional CSV/JSON data file as JSON;
 * this module validates them with the same parsers as `colophon batch`
 * (src/records.js), writes each rendered record beside its batch outputs in the
 * session work dir, and queues one conversion job per record on the existing
 * createJobQueue() worker pool. Each record goes through convertMany() with one
 * warm browser, so there is no second layout engine. Public snapshots expose
 * URLs and counts, never filesystem paths.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { chromium } from 'playwright';
import {
  convertMany,
  writeReceipt,
  writeProofSheet,
  parseCsvRecords,
  parseJsonRecords,
  substituteTemplate,
  MAX_VARIABLE_RECORDS,
  PROFILE_NAMES,
  launchOptions,
} from '../index.js';
import { createJobQueue } from '../serve.js';

const DATA_EXTENSIONS = new Set(['.csv', '.json']);
const BATCH_QUEUE_LIMIT = Math.max(4096, MAX_VARIABLE_RECORDS * 4);

/** Last path component of an uploaded filename (both separators). */
function plainFileName(raw) {
  const s = String(raw == null ? '' : raw).trim();
  const cut = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  return cut >= 0 ? s.slice(cut + 1) : s;
}

/** Filesystem-safe stem for batch output names (never a path). */
export function safeBatchBase(name) {
  const stem = plainFileName(name).replace(/\.html?$/i, '');
  const cleaned = stem
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  return cleaned || 'document';
}

/**
 * Validate a POST /batch payload and turn it into a batch spec. Pure: parses
 * the data, substitutes every record's placeholders and fails loudly before
 * any browser or job is created.
 * @param {unknown} body parsed JSON body
 * @returns {{ok: true, spec: object}|{ok: false, status: number, error: string}}
 */
export function validateBatchRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, status: 400, error: 'body must be a JSON object' };
  }
  const template = body.template;
  if (!template || typeof template !== 'object' || Array.isArray(template)) {
    return { ok: false, status: 400, error: 'template must be an object with name and html' };
  }
  const templateName = plainFileName(template.name);
  if (!templateName) return { ok: false, status: 400, error: 'template.name is required' };
  if (typeof template.html !== 'string' || !template.html.trim()) {
    return { ok: false, status: 400, error: 'template.html must be a non-empty HTML string' };
  }

  let profile = 'web';
  if (body.profile != null && body.profile !== '') {
    if (typeof body.profile !== 'string') {
      return { ok: false, status: 400, error: `profile must be one of ${PROFILE_NAMES.join(', ')}` };
    }
    profile = body.profile.toLowerCase();
    if (!PROFILE_NAMES.includes(profile)) {
      return { ok: false, status: 400, error: `profile must be one of ${PROFILE_NAMES.join(', ')}` };
    }
  }

  let maxPages = null;
  if (body.maxPages != null && body.maxPages !== '') {
    const n = typeof body.maxPages === 'number' ? body.maxPages : Number(String(body.maxPages).trim());
    if (!Number.isInteger(n) || n < 1) {
      return { ok: false, status: 400, error: 'maxPages must be a positive integer' };
    }
    maxPages = n;
  }

  const data = body.data;
  let dataInfo = null;
  let rendered;
  if (data == null) {
    // No data file: render the template once as-is (same as a normal convert).
    rendered = [template.html];
  } else {
    if (typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, status: 400, error: 'data must be an object with name and text' };
    }
    const dataName = plainFileName(data.name);
    if (!dataName) return { ok: false, status: 400, error: 'data.name is required' };
    const ext = path.extname(dataName).toLowerCase();
    if (!DATA_EXTENSIONS.has(ext)) {
      return {
        ok: false,
        status: 400,
        error: `unsupported data file type ${ext || '(none)'} for ${dataName} (use .csv or .json)`,
      };
    }
    if (typeof data.text !== 'string') {
      return { ok: false, status: 400, error: 'data.text must be a string' };
    }
    let rows;
    try {
      rows = ext === '.csv' ? parseCsvRecords(data.text) : parseJsonRecords(data.text);
    } catch (e) {
      return { ok: false, status: 400, error: (e && e.message) || String(e) };
    }
    try {
      rendered = rows.map((record, i) => substituteTemplate(template.html, record, i));
    } catch (e) {
      return { ok: false, status: 400, error: (e && e.message) || String(e) };
    }
    dataInfo = {
      name: dataName,
      format: ext.slice(1),
      records: rows.length,
      bytes: Buffer.byteLength(data.text, 'utf8'),
    };
  }

  return {
    ok: true,
    spec: {
      template: {
        name: templateName,
        bytes: Buffer.byteLength(template.html, 'utf8'),
      },
      data: dataInfo,
      options: { profile, maxPages },
      records: rendered.map((html) => ({ html })),
    },
  };
}

/* ------------------------------------------------------------ zip (stored) */

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    c = CRC32_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Build a deterministic store-only ZIP archive (no external dependency).
 * Entries are `{ name, data }` with Buffer or string data; timestamps are the
 * fixed DOS epoch so the same batch produces the same archive bytes.
 * @param {Array<{name: string, data: Buffer|string}>} entries
 * @returns {Buffer}
 */
export function buildStoredZip(entries) {
  if (!Array.isArray(entries)) throw new Error('buildStoredZip: entries must be an array');
  const parts = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const rawName = String(entry && entry.name ? entry.name : '');
    if (!rawName || rawName.includes('\0') || /^[\\/]/.test(rawName) || rawName.split(/[\\/]/).includes('..')) {
      throw new Error(`buildStoredZip: unsafe entry name ${JSON.stringify(rawName)}`);
    }
    const name = Buffer.from(rawName, 'utf8');
    const gpFlag = /[^\x00-\x7f]/.test(rawName) ? 0x0800 : 0;
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data == null ? '' : entry.data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(gpFlag, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x0021, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, name, data);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(gpFlag, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0x0021, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);
    offset += local.length + name.length + data.length;
  }
  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...parts, centralBuf, eocd]);
}

/**
 * Collect the deterministic ZIP entries for a batch: every ready record's PDF,
 * plus its receipt JSON and proof sheet PDF beside it only when those artifacts
 * exist. Records without a ready PDF are omitted, and a record with just a PDF
 * keeps the PDF-only fallback.
 * @param {{records?: Array<object>}} batch
 * @param {{existsSync?: Function, readFileSync?: Function}} [io]
 * @returns {Array<{name: string, data: Buffer}>}
 */
export function batchDownloadEntries(batch, io = {}) {
  const exists = io.existsSync || fs.existsSync;
  const read = io.readFileSync || fs.readFileSync;
  const entries = [];
  for (const record of (batch && batch.records) || []) {
    if (!record.pdfReady || !record.pdfPath || !exists(record.pdfPath)) continue;
    const recordIndex = record.index == null ? null : record.index;
    entries.push({ name: path.basename(record.pdfPath), data: read(record.pdfPath), kind: 'pdf', recordIndex });
    if (record.receiptReady && record.receiptPath && exists(record.receiptPath)) {
      entries.push({
        name: path.basename(record.receiptPath),
        data: read(record.receiptPath),
        kind: 'receipt',
        recordIndex,
      });
    }
    if (record.proofReady && record.proofPath && exists(record.proofPath)) {
      entries.push({
        name: path.basename(record.proofPath),
        data: read(record.proofPath),
        kind: 'proof',
        recordIndex,
      });
    }
  }
  return entries;
}

const BATCH_MANIFEST_SCHEMA = 'colophon-batch-manifest';
const BATCH_MANIFEST_VERSION = '1.0';

/**
 * Build the deterministic manifest for a batch ZIP: template/options summary,
 * included record metadata, and every included artifact with byte size and
 * SHA-256. Omitted records (no included artifacts) are left out.
 * @param {object} batch
 * @param {Array<{name: string, data: Buffer, kind?: string, recordIndex?: number}>} entries
 * @returns {object}
 */
export function batchDownloadManifest(batch, entries) {
  const included = Array.isArray(entries) ? entries : [];
  const files = included.map((entry) => {
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data == null ? '' : entry.data);
    return {
      name: entry.name,
      kind: entry.kind || 'pdf',
      recordIndex: entry.recordIndex == null ? null : entry.recordIndex,
      bytes: data.length,
      sha256: crypto.createHash('sha256').update(data).digest('hex'),
    };
  });
  const includedIndexes = new Set(files.map((file) => file.recordIndex).filter((n) => n != null));
  const records = [];
  for (const record of (batch && batch.records) || []) {
    if (!includedIndexes.has(record.index)) continue;
    records.push({
      index: record.index,
      label: record.label == null ? null : record.label,
      status: record.status == null ? null : record.status,
      receiptId: record.receiptId == null ? null : record.receiptId,
    });
  }
  return {
    schema: BATCH_MANIFEST_SCHEMA,
    schemaVersion: BATCH_MANIFEST_VERSION,
    template: batch && batch.template ? batch.template.name : null,
    profile: batch && batch.options ? batch.options.profile : null,
    maxPages: batch && batch.options && batch.options.maxPages != null ? batch.options.maxPages : null,
    records,
    files,
  };
}

/**
 * Assemble the complete batch ZIP entry list: artifact entries in their
 * existing order followed by manifest.json.
 * @param {object} batch
 * @param {{existsSync?: Function, readFileSync?: Function}} [io]
 * @returns {{ok: boolean, entries: Array<{name: string, data: Buffer}>, manifest: object|null}}
 */
export function batchDownloadPackage(batch, io = {}) {
  const artifacts = batchDownloadEntries(batch, io);
  if (!artifacts.length) return { ok: false, entries: [], manifest: null };
  const manifest = batchDownloadManifest(batch, artifacts);
  const manifestData = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return {
    ok: true,
    manifest,
    entries: [...artifacts, { name: 'manifest.json', data: manifestData }],
  };
}

/* -------------------------------------------------------------- job manager */

/**
 * Build the verification summary exposed in batch record snapshots.
 * @param {object} record
 * @returns {{ok: boolean, status: string, passed: number, failed: number, total: number, summary: string}}
 */
export function batchRecordVerification(record) {
  const rec = record && typeof record === 'object' ? record : {};
  const checks = rec.receipt && Array.isArray(rec.receipt.checks) ? rec.receipt.checks : [];
  const passed = checks.filter((c) => c && c.ok === true).length;
  const failed = checks.filter((c) => c && c.ok === false).length;
  const status =
    rec.receipt && rec.receipt.status
      ? rec.receipt.status
      : rec.status === 'passed'
        ? 'passed'
        : rec.status === 'failed'
          ? 'failed'
          : rec.status || 'queued';
  const summary =
    rec.error ||
    (rec.receipt
      ? 'Verification ' + rec.receipt.status + ' (' + passed + ' passed, ' + failed + ' failed)'
      : rec.status === 'passed'
        ? 'Verification passed'
        : rec.status === 'failed'
          ? 'Conversion failed'
          : rec.status === 'converting'
            ? 'Converting'
            : rec.status === 'skipped'
              ? 'Skipped'
              : 'Queued');
  return { ok: rec.status === 'passed', status, passed, failed, total: checks.length, summary };
}

/**
 * Create the per-session batch manager.
 * @param {object} options { workdir, queueLimit? }
 * @returns {object} batch manager
 */
export function createBatchManager(options = {}) {
  if (!options.workdir) throw new Error('createBatchManager requires a workdir');
  const workdir = path.resolve(options.workdir);
  const batches = new Map();
  let browser = null;
  let browserPromise = null;

  async function ensureBrowser() {
    if (browser && browser.isConnected()) return browser;
    if (browser) {
      try {
        await browser.close();
      } catch {
        /* already gone */
      }
      browser = null;
    }
    if (!browserPromise) {
      browserPromise = chromium
        .launch(launchOptions())
        .then((launched) => {
          browser = launched;
          return launched;
        })
        .finally(() => {
          browserPromise = null;
        });
    }
    return browserPromise;
  }

  function publicBatch(batch) {
    const counts = {
      total: batch.records.length,
      passed: 0,
      failed: 0,
      skipped: 0,
      queued: 0,
      converting: 0,
      pending: 0,
      pdfCount: 0,
    };
    const records = batch.records.map((record) => {
      if (record.status === 'passed') counts.passed++;
      else if (record.status === 'failed') counts.failed++;
      else if (record.status === 'converting') counts.converting++;
      else counts.queued++;
      if (record.pdfReady) counts.pdfCount++;
      const base = '/batch/' + batch.id + '/records/' + record.index;
      return {
        index: record.index,
        label: record.label,
        status: record.status,
        pages: record.pages,
        bytes: record.bytes,
        error: record.error,
        receiptStatus: record.receiptStatus,
        receiptId: record.receiptId,
        verification: batchRecordVerification(record),
        hasPdf: record.pdfReady,
        hasReceipt: record.receiptReady,
        hasProof: record.proofReady,
        pdfUrl: record.pdfReady ? base + '/pdf' : null,
        receiptUrl: record.receiptReady ? base + '/receipt' : null,
        proofUrl: record.proofReady ? base + '/proof' : null,
        finishedAt: record.finishedAt || null,
      };
    });
    counts.pending = counts.queued + counts.converting;
    const finished = counts.passed + counts.failed;
    const status =
      counts.pending === 0 ? 'done' : counts.converting > 0 || finished > 0 ? 'running' : 'queued';
    return {
      id: batch.id,
      status,
      createdAt: batch.createdAt,
      startedAt: batch.startedAt,
      finishedAt: batch.finishedAt,
      template: { ...batch.template },
      data: batch.data ? { ...batch.data } : null,
      options: { ...batch.options },
      counts,
      records,
      downloadUrl: counts.pdfCount > 0 ? '/batch/' + batch.id + '/download' : null,
    };
  }

  async function runRecord(job) {
    const { batch, record } = job;
    const shared = {
      browser: await ensureBrowser(),
      profile: batch.options.profile,
      perInput: () => ({ out: record.pdfPath }),
      _noLocalAssets: true,
      verify: true,
    };
    if (batch.options.maxPages != null) shared.maxPages = batch.options.maxPages;
    const converted = await convertMany([record.htmlPath], shared);
    const entry = converted && converted.entries && converted.entries[0];
    if (!entry || !entry.result || !entry.result.master) {
      throw new Error((entry && entry.error) || 'conversion failed');
    }
    if (!fs.existsSync(record.pdfPath)) {
      throw new Error('conversion wrote no PDF at the expected path');
    }
    const written = writeReceipt(entry.result, { input: record.label }, record.receiptPath);
    const proof = await writeProofSheet(entry.result, { input: record.label }, record.proofPath, written.receipt);
    return {
      ok: entry.ok === true,
      pages: written.receipt.output.pages,
      bytes: written.receipt.output.bytes,
      receiptStatus: written.receipt.status,
      receiptId: written.receipt.receiptId,
      receipt: written.receipt,
      proofReady: fs.existsSync(record.proofPath),
      proofBytes: proof.bytes,
      error: entry.ok === true ? null : entry.error || 'verification failed',
    };
  }

  function onJobStatus(job) {
    const { batch, record } = job;
    if (batch.cleared) {
      try {
        fs.rmSync(batch.dir, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
      return;
    }
    if (job.status === 'running') {
      record.status = 'converting';
      record.error = null;
      record.startedAt = job.startedAt || new Date().toISOString();
      batch.startedAt = batch.startedAt || record.startedAt;
      batch.finishedAt = null;
    } else if (job.status === 'done') {
      const r = job.result || {};
      record.status = r.ok ? 'passed' : 'failed';
      record.pages = r.pages == null ? null : r.pages;
      record.bytes = r.bytes == null ? null : r.bytes;
      record.error = r.ok ? null : r.error || 'verification failed';
      record.receiptStatus = r.receiptStatus || null;
      record.receiptId = r.receiptId || null;
      record.receipt = r.receipt || null;
      record.pdfReady = fs.existsSync(record.pdfPath);
      record.receiptReady = fs.existsSync(record.receiptPath);
      record.proofReady = fs.existsSync(record.proofPath);
      record.finishedAt = new Date().toISOString();
    } else if (job.status === 'failed') {
      record.status = 'failed';
      record.pages = null;
      record.bytes = null;
      record.error = job.error || 'conversion failed';
      record.receiptStatus = null;
      record.receiptId = null;
      record.receipt = null;
      record.pdfReady = false;
      record.receiptReady = false;
      record.proofReady = false;
      record.finishedAt = new Date().toISOString();
      try {
        fs.rmSync(record.pdfPath, { force: true });
      } catch {
        /* best effort */
      }
      try {
        fs.rmSync(record.receiptPath, { force: true });
      } catch {
        /* best effort */
      }
      try {
        fs.rmSync(record.proofPath, { force: true });
      } catch {
        /* best effort */
      }
    }
    const pending = batch.records.some((r) => r.status === 'queued' || r.status === 'converting');
    if (!pending) batch.finishedAt = new Date().toISOString();
  }

  const queue = createJobQueue({
    concurrency: 1,
    maxQueued: options.queueLimit || BATCH_QUEUE_LIMIT,
    run: runRecord,
    onStatus: onJobStatus,
  });

  function create(spec) {
    if (!spec || !Array.isArray(spec.records) || spec.records.length === 0) {
      throw new Error('batch has no records');
    }
    const id = crypto.randomBytes(8).toString('hex');
    const dir = path.join(workdir, 'batches', id);
    fs.mkdirSync(dir, { recursive: true });
    const templateName = spec.template.name;
    const base = safeBatchBase(templateName);
    const width = Math.max(3, String(spec.records.length).length);
    const batch = {
      id,
      dir,
      base,
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      template: { name: templateName, bytes: spec.template.bytes },
      data: spec.data || null,
      options: { profile: spec.options.profile, maxPages: spec.options.maxPages },
      records: [],
    };
    try {
      for (let i = 0; i < spec.records.length; i++) {
        const num = String(i + 1).padStart(width, '0');
        const htmlPath = path.join(dir, 'record-' + num + '.html');
        fs.writeFileSync(htmlPath, spec.records[i].html);
        batch.records.push({
          index: i + 1,
          label: templateName + '#' + num,
          htmlPath,
          pdfPath: path.join(dir, base + '-' + num + '.pdf'),
          receiptPath: path.join(dir, base + '-' + num + '.receipt.json'),
          proofPath: path.join(dir, base + '-' + num + '-proof.pdf'),
          status: 'queued',
          pages: null,
          bytes: null,
          error: null,
          receiptStatus: null,
          receiptId: null,
          receipt: null,
          pdfReady: false,
          receiptReady: false,
          proofReady: false,
          startedAt: null,
          finishedAt: null,
        });
      }
    } catch (e) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
      throw e;
    }
    batches.set(id, batch);
    for (const record of batch.records) {
      if (!queue.enqueue({ batch, record })) {
        record.status = 'failed';
        record.error = 'batch queue is full';
        record.finishedAt = new Date().toISOString();
      }
    }
    return publicBatch(batch);
  }

  function get(id) {
    const batch = batches.get(id);
    return batch ? publicBatch(batch) : null;
  }

  function list() {
    return [...batches.values()].map(publicBatch);
  }

  function clear() {
    let count = 0;
    for (const batch of batches.values()) {
      batch.cleared = true;
      for (const record of batch.records) {
        if (record.status === 'passed' || record.status === 'failed') count++;
      }
      try {
        fs.rmSync(batch.dir, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
    }
    batches.clear();
    return count;
  }

  function retry(id, index) {
    const batch = batches.get(id);
    if (!batch) return { ok: false, status: 404, error: 'no such batch' };
    const record = batch.records.find((r) => r.index === index);
    if (!record) return { ok: false, status: 404, error: 'no such record' };
    if (record.status === 'queued' || record.status === 'converting') {
      return { ok: false, status: 409, error: 'record is still queued or converting' };
    }
    try {
      fs.rmSync(record.pdfPath, { force: true });
    } catch {
      /* best effort */
    }
    try {
      fs.rmSync(record.receiptPath, { force: true });
    } catch {
      /* best effort */
    }
    try {
      fs.rmSync(record.proofPath, { force: true });
    } catch {
      /* best effort */
    }
    record.status = 'queued';
    record.pages = null;
    record.bytes = null;
    record.error = null;
    record.receiptStatus = null;
    record.receiptId = null;
    record.receipt = null;
    record.pdfReady = false;
    record.receiptReady = false;
    record.proofReady = false;
    record.startedAt = null;
    record.finishedAt = null;
    batch.finishedAt = null;
    if (!queue.enqueue({ batch, record })) {
      record.status = 'failed';
      record.error = 'batch queue is full';
      record.finishedAt = new Date().toISOString();
      return { ok: false, status: 503, error: 'batch queue is full' };
    }
    return { ok: true, batch: publicBatch(batch) };
  }

  function pdfFor(id, index) {
    const batch = batches.get(id);
    if (!batch) return { ok: false, status: 404, error: 'no such batch' };
    const record = batch.records.find((r) => r.index === index);
    if (!record) return { ok: false, status: 404, error: 'no such record' };
    if (!record.pdfReady || !fs.existsSync(record.pdfPath)) {
      return { ok: false, status: 404, error: 'no PDF for this record yet' };
    }
    return { ok: true, path: record.pdfPath, name: path.basename(record.pdfPath) };
  }

  function receiptFor(id, index) {
    const batch = batches.get(id);
    if (!batch) return { ok: false, status: 404, error: 'no such batch' };
    const record = batch.records.find((r) => r.index === index);
    if (!record) return { ok: false, status: 404, error: 'no such record' };
    if (!record.receiptReady || !record.receipt) {
      return { ok: false, status: 404, error: 'no receipt for this record yet' };
    }
    return { ok: true, receipt: record.receipt };
  }

  function proofFor(id, index) {
    const batch = batches.get(id);
    if (!batch) return { ok: false, status: 404, error: 'no such batch' };
    const record = batch.records.find((r) => r.index === index);
    if (!record) return { ok: false, status: 404, error: 'no such record' };
    if (!record.proofReady || !fs.existsSync(record.proofPath)) {
      return { ok: false, status: 404, error: 'no proof sheet for this record yet' };
    }
    return { ok: true, path: record.proofPath, name: path.basename(record.proofPath) };
  }

  function download(id) {
    const batch = batches.get(id);
    if (!batch) return { ok: false, status: 404, error: 'no such batch' };
    const pkg = batchDownloadPackage(batch);
    if (!pkg.ok) return { ok: false, status: 404, error: 'no PDFs ready to download' };
    return {
      ok: true,
      filename: batch.base + '-batch.zip',
      buffer: buildStoredZip(pkg.entries),
      count: pkg.manifest.files.length,
    };
  }

  async function close() {
    queue.stop();
    if (browserPromise) {
      try {
        const launched = await browserPromise;
        if (launched) {
          try {
            await launched.close();
          } catch {
            /* already gone */
          }
        }
        if (browser === launched) browser = null;
      } catch {
        /* launch failed */
      }
    }
    if (browser) {
      const closing = browser;
      browser = null;
      try {
        await closing.close();
      } catch {
        /* best effort */
      }
    }
  }

  return {
    create,
    get,
    list,
    clear,
    retry,
    pdfFor,
    receiptFor,
    proofFor,
    download,
    idle: () => queue.idle(),
    close,
  };
}
