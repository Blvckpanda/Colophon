/**
 * records.js — variable-data batch conversion: one HTML template + a CSV/JSON
 * data file → one PDF (and optional receipt) per record.
 *
 * The contract is deliberately small and strict:
 *   - placeholders are `{{field}}` (whitespace allowed inside the braces);
 *     every value is HTML-escaped so data cannot inject markup;
 *   - CSV requires a non-empty header row with unique column names; quoted
 *     fields, escaped quotes and embedded newlines follow standard CSV rules;
 *   - JSON requires an array of objects whose values are strings, finite
 *     numbers, booleans or null (coerced to text);
 *   - every template placeholder must exist on every record, or the run fails
 *     before a browser launches;
 *   - at most MAX_VARIABLE_RECORDS records are accepted;
 *   - output files are deterministically named `<template>-<NNN>.pdf` so a
 *     data field can never choose a path;
 *   - per-record receipts are always built for the summary and, with
 *     `receiptDir` / `--receipt <dir>`, written beside the PDFs' receipts.
 *
 * Records are converted through convertMany() — one warm browser, one record
 * at a time, with every normal conversion option (profiles, flow, page-budget
 * fit, verification) applying to each record independently.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { convertMany } from './pipeline.js';
import { buildReceipt, writeReceipt, writeProofSheet } from './receipt.js';

/** Machine-readable summary schema. */
export const RECORDS_SCHEMA = 'colophon-variable-batch';
export const RECORDS_SCHEMA_VERSION = '1.0';
/** Hard cap on records per run, so one data file cannot run forever. */
export const MAX_VARIABLE_RECORDS = 500;

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const PLACEHOLDER_RE = /\{\{\s*([A-Za-z_][A-Za-z0-9_.-]*)\s*\}\}/g;

function escapeHtmlValue(value) {
  if (value == null) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Define an own enumerable field safely (handles keys like `__proto__`). */
function defineField(obj, key, value) {
  Object.defineProperty(obj, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * List the unique placeholder keys used by a template, in order of first
 * appearance. Pure.
 * @param {string} template
 * @returns {string[]}
 */
export function templatePlaceholders(template) {
  if (typeof template !== 'string') throw new Error('template must be a string');
  const seen = new Set();
  const out = [];
  const re = new RegExp(PLACEHOLDER_RE.source, 'g');
  let m;
  while ((m = re.exec(template))) {
    if (!seen.has(m[1])) {
      seen.add(m[1]);
      out.push(m[1]);
    }
  }
  return out;
}

/**
 * Substitute `{{field}}` placeholders in one template with one record's
 * values, HTML-escaping every value. Pure; throws when a placeholder has no
 * field on the record.
 * @param {string} template
 * @param {Record<string, string|number|boolean|null|undefined>} record
 * @param {number} [index] 0-based record index for error messages
 * @returns {string}
 */
export function substituteTemplate(template, record, index = 0) {
  if (typeof template !== 'string') throw new Error('template must be a string');
  const values = record && typeof record === 'object' ? record : {};
  const re = new RegExp(PLACEHOLDER_RE.source, 'g');
  return template.replace(re, (_, key) => {
    if (!Object.prototype.hasOwnProperty.call(values, key)) {
      throw new Error(`record ${index + 1}: missing field "${key}" required by template`);
    }
    return escapeHtmlValue(values[key]);
  });
}

function assertCap(count, label) {
  if (count > MAX_VARIABLE_RECORDS) {
    throw new Error(
      `${label} has ${count} record(s); the maximum is ${MAX_VARIABLE_RECORDS}`
    );
  }
}

/**
 * Parse a CSV string into an array of record objects keyed by the header row.
 * Pure; fails loudly on malformed CSV, bad/duplicate headers, ragged rows, a
 * header-only file, or more than MAX_VARIABLE_RECORDS records.
 * @param {string} text
 * @returns {Array<Record<string, string>>}
 */
export function parseCsvRecords(text) {
  if (typeof text !== 'string') throw new Error('CSV data must be a string');
  const src = text.replace(/^\uFEFF/, '');
  if (!src.trim()) throw new Error('CSV data is empty: a header row is required');

  const rows = [];
  let i = 0;
  let line = 1;
  const len = src.length;
  const fail = (message, atLine = line) => {
    throw new Error(`malformed CSV at line ${atLine}: ${message}`);
  };

  while (i < len) {
    const rowLine = line;
    const cells = [];
    for (;;) {
      if (i < len && src[i] === '"') {
        // Quoted field: "" is a literal quote; commas/newlines stay inside.
        i++;
        let value = '';
        let closed = false;
        while (i < len) {
          const ch = src[i];
          if (ch === '"') {
            if (src[i + 1] === '"') {
              value += '"';
              i += 2;
              continue;
            }
            i++;
            closed = true;
            break;
          }
          if (ch === '\r') {
            if (src[i + 1] === '\n') {
              value += '\r\n';
              i += 2;
            } else {
              value += '\r';
              i++;
            }
            line++;
            continue;
          }
          if (ch === '\n') {
            value += '\n';
            i++;
            line++;
            continue;
          }
          value += ch;
          i++;
        }
        if (!closed) fail('unterminated quoted field', rowLine);
        if (i < len) {
          const next = src[i];
          if (next === ',') {
            i++;
            cells.push(value);
            continue;
          }
          if (next === '\r' || next === '\n') {
            if (next === '\r' && src[i + 1] === '\n') i += 2;
            else i++;
            line++;
            cells.push(value);
            break;
          }
          fail(`unexpected character ${JSON.stringify(next)} after closing quote`, line);
        }
        cells.push(value);
        break;
      }
      // Unquoted field.
      let value = '';
      while (i < len && src[i] !== ',' && src[i] !== '\r' && src[i] !== '\n') {
        if (src[i] === '"') fail('quote character inside unquoted field', line);
        value += src[i];
        i++;
      }
      cells.push(value);
      if (i < len && src[i] === ',') {
        i++;
        continue;
      }
      if (i < len) {
        if (src[i] === '\r' && src[i + 1] === '\n') i += 2;
        else i++;
        line++;
      }
      break;
    }
    rows.push({ cells, line: rowLine });
  }

  const meaningful = rows.filter((r) => !(r.cells.length === 1 && r.cells[0] === ''));
  if (!meaningful.length) throw new Error('CSV data is empty: a header row is required');
  const headers = meaningful[0].cells.map((h) => h.trim());
  const seen = new Set();
  for (const header of headers) {
    if (!header) throw new Error('CSV header has an empty column name');
    if (!KEY_RE.test(header)) {
      throw new Error(`CSV header column ${JSON.stringify(header)} is not a valid placeholder name`);
    }
    if (seen.has(header)) {
      throw new Error(`CSV header has duplicate column ${JSON.stringify(header)}`);
    }
    seen.add(header);
  }
  const records = [];
  for (let r = 1; r < meaningful.length; r++) {
    const row = meaningful[r];
    if (row.cells.length !== headers.length) {
      throw new Error(
        `malformed CSV at line ${row.line}: record ${r} has ${row.cells.length} column(s), expected ${headers.length}`
      );
    }
    const record = {};
    for (let c = 0; c < headers.length; c++) defineField(record, headers[c], row.cells[c]);
    records.push(record);
  }
  if (!records.length) throw new Error('CSV data has no records (header row only)');
  assertCap(records.length, 'CSV data');
  return records;
}

/**
 * Parse a JSON string into records. Accepts an array of flat objects; scalar
 * values are coerced to text (null → ""). Pure; fails loudly.
 * @param {string} text
 * @returns {Array<Record<string, string>>}
 */
export function parseJsonRecords(text) {
  if (typeof text !== 'string') throw new Error('JSON data must be a string');
  let parsed;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (e) {
    throw new Error(`malformed JSON data: ${e && e.message ? e.message : e}`);
  }
  if (!Array.isArray(parsed)) throw new Error('JSON data must be an array of record objects');
  if (!parsed.length) throw new Error('JSON data has no records');
  assertCap(parsed.length, 'JSON data');
  return parsed.map((item, i) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`JSON record ${i + 1} must be an object`);
    }
    const record = {};
    for (const [key, value] of Object.entries(item)) {
      if (!KEY_RE.test(key)) {
        throw new Error(`JSON record ${i + 1} has invalid field name ${JSON.stringify(key)}`);
      }
      if (value === null) defineField(record, key, '');
      else if (typeof value === 'string') defineField(record, key, value);
      else if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
          throw new Error(`JSON record ${i + 1} field ${JSON.stringify(key)} must be a finite number`);
        }
        defineField(record, key, String(value));
      } else if (typeof value === 'boolean') defineField(record, key, value ? 'true' : 'false');
      else {
        throw new Error(
          `JSON record ${i + 1} field ${JSON.stringify(key)} must be a string, number, boolean or null`
        );
      }
    }
    return record;
  });
}

/**
 * Read and parse a `.csv` or `.json` data file.
 * @param {string} dataPath
 * @returns {Array<Record<string, string>>}
 */
export function loadDataRecords(dataPath) {
  const abs = path.resolve(String(dataPath));
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch {
    throw new Error(`data file not found: ${dataPath}`);
  }
  if (!stat.isFile()) throw new Error(`data file is not a file: ${dataPath}`);
  const ext = path.extname(abs).toLowerCase();
  let text;
  try {
    text = fs.readFileSync(abs, 'utf8');
  } catch (e) {
    throw new Error(`cannot read data file ${dataPath}: ${e && e.message ? e.message : e}`);
  }
  if (ext === '.csv') return parseCsvRecords(text);
  if (ext === '.json') return parseJsonRecords(text);
  throw new Error(`unsupported data file type ${ext || '(none)'} for ${dataPath} (use .csv or .json)`);
}

/** Default output directory for a template: `<template>-records` beside it. */
export function defaultRecordsOutDir(templatePath) {
  const abs = path.resolve(String(templatePath));
  const base = path.basename(abs).replace(/\.html?$/i, '') || 'document';
  return path.join(path.dirname(abs), `${base}-records`);
}

function proofPathFor(master) {
  return /\.pdf$/i.test(master) ? master.replace(/\.pdf$/i, '-proof.pdf') : `${master}-proof.pdf`;
}

function pageCountOf(result) {
  const v = result && result.verification;
  if (v && v.mode === 'flow' && Number.isFinite(v.pages)) return v.pages;
  if (v && Array.isArray(v.outputs) && v.outputs.length) {
    return Math.max(...v.outputs.map((o) => Number(o.pages) || 0));
  }
  if (Array.isArray(result && result.pages)) return result.pages.length;
  return null;
}

/**
 * Convert one HTML template once per data record. Each record is rendered
 * through the normal conversion pipeline with the supplied options (including
 * profiles, flow, `maxPages`/`fit`, verification and a caller-owned browser),
 * so page-budget fitting works per record.
 *
 * @param {string} templatePath local HTML template file
 * @param {string} dataPath `.csv` or `.json` data file
 * @param {object} [options] convert options plus:
 *   outDir?: string     output directory (default `<template>-records`)
 *   receiptDir?: string directory to write `<pdf>.receipt.json` per record
 *   proof?: boolean     write a proof sheet per record beside its PDF
 *   onProgress?: function receives `record` events (no temp paths)
 * @returns {Promise<object>} deterministic summary with per-record receipts
 */
export async function convertRecords(templatePath, dataPath, options = {}) {
  const absTemplate = path.resolve(String(templatePath));
  let templateStat;
  try {
    templateStat = fs.statSync(absTemplate);
  } catch {
    throw new Error(`template not found: ${templatePath}`);
  }
  if (!templateStat.isFile()) throw new Error(`template is not a file: ${templatePath}`);

  let templateHtml;
  try {
    templateHtml = fs.readFileSync(absTemplate, 'utf8');
  } catch (e) {
    throw new Error(`cannot read template ${templatePath}: ${e && e.message ? e.message : e}`);
  }

  // Parse and validate all data before creating outputs or launching a browser.
  const records = loadDataRecords(dataPath);
  const rendered = records.map((record, i) => substituteTemplate(templateHtml, record, i));

  const outDir = path.resolve(options.outDir || defaultRecordsOutDir(absTemplate));
  if (fs.existsSync(outDir) && !fs.statSync(outDir).isDirectory()) {
    throw new Error(`output directory is not a directory: ${outDir}`);
  }
  fs.mkdirSync(outDir, { recursive: true });

  let receiptDir = null;
  if (options.receiptDir != null) {
    if (!String(options.receiptDir).trim()) throw new Error('receiptDir must be a directory path');
    receiptDir = path.resolve(String(options.receiptDir));
    if (fs.existsSync(receiptDir) && !fs.statSync(receiptDir).isDirectory()) {
      throw new Error(`receipt directory is not a directory: ${receiptDir}`);
    }
    fs.mkdirSync(receiptDir, { recursive: true });
  }
  const proof = options.proof === true;

  const templateBase = path.basename(absTemplate).replace(/\.html?$/i, '') || 'document';
  const width = Math.max(3, String(records.length).length);
  const ids = records.map((_, i) => String(i + 1).padStart(width, '0'));
  const labels = ids.map((id) => `${path.basename(absTemplate)}#${id}`);
  const pdfPaths = ids.map((id) => path.join(outDir, `${templateBase}-${id}.pdf`));

  // Scratch record HTML files live beside the template so relative local
  // images/links resolve exactly as they do for a normal conversion of it.
  const scratchPrefix = `.colophon-batch-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const scratchFiles = [];
  try {
    for (let i = 0; i < ids.length; i++) {
      const file = path.join(path.dirname(absTemplate), `${scratchPrefix}-${ids[i]}.html`);
      fs.writeFileSync(file, rendered[i]);
      scratchFiles.push(file);
    }
  } catch (e) {
    for (const file of scratchFiles) {
      try {
        fs.rmSync(file, { force: true });
      } catch {
        /* best effort */
      }
    }
    throw new Error(
      `cannot write scratch record file beside template (${path.dirname(absTemplate)}): ${e && e.message ? e.message : e}`
    );
  }

  const convertOptions = { ...options };
  delete convertOptions.outDir;
  delete convertOptions.receiptDir;
  delete convertOptions.proof;
  const shared = { ...convertOptions };
  if (typeof options.onProgress === 'function') {
    const userProgress = options.onProgress;
    shared.onProgress = (event, data) => {
      if (event === 'batch-input' && data && Number.isInteger(data.index)) {
        const label = labels[data.index - 1] || null;
        userProgress('record', { index: data.index, total: data.total, label });
      } else {
        userProgress(event, data);
      }
    };
  }

  let entries = [];
  try {
    const batch = await convertMany(scratchFiles, {
      ...shared,
      perInput: (input, index) => ({ out: pdfPaths[index] }),
    });
    entries = batch.entries;
  } finally {
    for (const file of scratchFiles) {
      try {
        fs.rmSync(file, { force: true });
      } catch {
        /* best effort */
      }
    }
  }

  const summaryRecords = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const label = labels[i];
    const pdf = entry.result && entry.result.master ? entry.result.master : pdfPaths[i];
    let receipt = null;
    let receiptPath = null;
    let proofPath = null;
    if (entry.result && entry.result.master) {
      if (receiptDir) {
        receiptPath = path.join(receiptDir, `${path.basename(pdf).replace(/\.pdf$/i, '')}.receipt.json`);
        receipt = writeReceipt(entry.result, { input: label }, receiptPath).receipt;
      } else {
        receipt = buildReceipt(entry.result, { input: label });
      }
      if (proof) {
        proofPath = proofPathFor(pdf);
        await writeProofSheet(entry.result, { input: label }, proofPath, receipt);
      }
    }
    let bytes = null;
    if (entry.result && entry.result.master && fs.existsSync(entry.result.master)) {
      bytes = fs.statSync(entry.result.master).size;
    }
    summaryRecords.push({
      index: i + 1,
      label,
      ok: entry.ok === true,
      pdf: entry.result && entry.result.master ? entry.result.master : null,
      receiptPath,
      proofPath,
      receipt,
      pages: entry.result ? pageCountOf(entry.result) : null,
      bytes,
      layout: entry.result ? entry.result.layout ?? null : null,
      contentHash: entry.result ? entry.result.contentHash ?? null : null,
      verificationOk: entry.result && entry.result.verification
        ? entry.result.verification.ok === true
        : null,
      fitPlan: entry.result ? entry.result.fitPlan ?? null : null,
      error: entry.ok === true ? null : entry.error || 'verification failed',
    });
  }

  const passed = summaryRecords.filter((r) => r.ok).length;
  return {
    schema: RECORDS_SCHEMA,
    schemaVersion: RECORDS_SCHEMA_VERSION,
    ok: passed === summaryRecords.length,
    template: path.basename(absTemplate),
    data: path.basename(path.resolve(String(dataPath))),
    outDir,
    count: summaryRecords.length,
    passed,
    failed: summaryRecords.length - passed,
    maxRecords: MAX_VARIABLE_RECORDS,
    records: summaryRecords,
  };
}
