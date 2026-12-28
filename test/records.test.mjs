/**
 * records.test.mjs — variable-data batch conversion (template + CSV/JSON).
 *
 * Pure tests pin the CSV/JSON parsers, rejection of malformed data and the
 * record cap, placeholder extraction/substitution with HTML escaping, and
 * validation before any browser launches. Browser-backed tests convert a
 * template per record through the library and the CLI (skipped without
 * Chromium), pinning per-record receipts, proof sheets, page-budget fit
 * pass-through, deterministic output naming, and cleanup of scratch files.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  RECORDS_SCHEMA,
  MAX_VARIABLE_RECORDS,
  templatePlaceholders,
  substituteTemplate,
  parseCsvRecords,
  parseJsonRecords,
  loadDataRecords,
  defaultRecordsOutDir,
  convertRecords,
} from '../src/records.js';
import { extractPages, findChromium } from '../src/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'bin', 'colophon.js');
const skip = findChromium() ? false : 'Chromium not available';

function tempDir(prefix = 'colophon-records-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFiles(dir, files) {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}

const TEMPLATE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>{{title}}</title>
<style>body{margin:0;font:16px sans-serif}.page-section{padding:24px}</style></head>
<body><main><section class="page-section"><h1>{{title}}</h1>
<p>Hello {{name}} — amount {{amount}}.</p></section></main></body></html>`;

/* --------------------------------------------------------------- pure data */

test('records: placeholder extraction and HTML-escaped single-pass substitution', () => {
  assert.deepEqual(templatePlaceholders('{{a}} {{ a }} {{b}} {{1bad}} {{}}'), ['a', 'b']);
  assert.deepEqual(templatePlaceholders('<p>no fields</p>'), []);
  assert.throws(() => templatePlaceholders(null), /template must be a string/);

  const html = '<p>{{a}}</p><p>{{ b }}</p>';
  const out = substituteTemplate(html, { a: '<script>&"\'', b: '{{a}}' }, 0);
  assert.equal(out, '<p>&lt;script&gt;&amp;&quot;&#39;</p><p>{{a}}</p>');
  assert.equal(substituteTemplate('<p>{{missing}}</p>', { missing: 'x' }, 2), '<p>x</p>');
  assert.throws(
    () => substituteTemplate('<p>{{missing}}</p>', {}, 1),
    /record 2: missing field "missing" required by template/
  );
});

test('records: CSV parser handles BOM, CRLF, quotes, embedded commas/newlines and blank lines', () => {
  const csv = '\uFEFFname,notes,amount\r\n' +
    'Ada,"hello, world",10\r\n' +
    '"Grace ""Amazing"" Hopper","line one\nline two",20\r\n' +
    '\r\n' +
    'Linus,,30\r\n';
  const records = parseCsvRecords(csv);
  assert.equal(records.length, 3);
  assert.deepEqual(records[0], { name: 'Ada', notes: 'hello, world', amount: '10' });
  assert.deepEqual(records[1], { name: 'Grace "Amazing" Hopper', notes: 'line one\nline two', amount: '20' });
  assert.deepEqual(records[2], { name: 'Linus', notes: '', amount: '30' });
});

test('records: CSV malformed data fails loudly', () => {
  assert.throws(() => parseCsvRecords(''), /CSV data is empty/);
  assert.throws(() => parseCsvRecords('   \n'), /CSV data is empty/);
  assert.throws(() => parseCsvRecords('a,b\n'), /no records/);
  assert.throws(() => parseCsvRecords('a,a\n1,2'), /duplicate column/);
  assert.throws(() => parseCsvRecords('a,\n1,2'), /empty column name/);
  assert.throws(() => parseCsvRecords('1bad,b\n1,2'), /not a valid placeholder name/);
  assert.throws(() => parseCsvRecords('a,b\n1,2,3'), /record 1 has 3 column\(s\), expected 2/);
  assert.throws(() => parseCsvRecords('a,b\n1,"unterminated'), /unterminated quoted field/);
  assert.throws(() => parseCsvRecords('a,b\n1,"x"y'), /unexpected character/);
  assert.throws(() => parseCsvRecords('a,b\n1,x"y'), /quote character inside unquoted field/);
  const tooMany = ['n', ...Array.from({ length: MAX_VARIABLE_RECORDS + 1 }, (_, i) => String(i))].join('\n');
  assert.throws(() => parseCsvRecords(tooMany), /maximum is 500/);
});

test('records: JSON parser validates shape/scalars and the record cap', () => {
  const records = parseJsonRecords('\uFEFF[{"name":"Ada","amount":10,"tax":true,"note":null}]');
  assert.deepEqual(records, [{ name: 'Ada', amount: '10', tax: 'true', note: '' }]);
  assert.throws(() => parseJsonRecords('{bad'), /malformed JSON data/);
  assert.throws(() => parseJsonRecords('{"name":"x"}'), /must be an array/);
  assert.throws(() => parseJsonRecords('[]'), /JSON data has no records/);
  assert.throws(() => parseJsonRecords('[null]'), /record 1 must be an object/);
  assert.throws(() => parseJsonRecords('[[]]'), /record 1 must be an object/);
  assert.throws(() => parseJsonRecords('[{"bad key":1}]'), /invalid field name/);
  assert.throws(() => parseJsonRecords('[{"x":{"nested":1}}]'), /must be a string, number, boolean or null/);
  const tooMany = JSON.stringify(Array.from({ length: MAX_VARIABLE_RECORDS + 1 }, (_, i) => ({ n: i })));
  assert.throws(() => parseJsonRecords(tooMany), /maximum is 500/);
});

test('records: loadDataRecords picks csv/json by extension and reports missing/bad files', () => {
  const dir = tempDir();
  try {
    writeFiles(dir, {
      'rows.csv': 'name,amount\nAda,10\n',
      'rows.json': '[{"name":"Ada","amount":10}]',
      'rows.txt': 'name,amount\nAda,10\n',
    });
    assert.deepEqual(loadDataRecords(path.join(dir, 'rows.csv')), [{ name: 'Ada', amount: '10' }]);
    assert.deepEqual(loadDataRecords(path.join(dir, 'rows.json')), [{ name: 'Ada', amount: '10' }]);
    assert.throws(() => loadDataRecords(path.join(dir, 'rows.txt')), /unsupported data file type/);
    assert.throws(() => loadDataRecords(path.join(dir, 'nope.csv')), /data file not found/);
    assert.throws(() => loadDataRecords(dir), /not a file/);
    assert.equal(defaultRecordsOutDir(path.join(dir, 'invoice.html')), path.join(dir, 'invoice-records'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('records: validation failures happen before a browser launches', async () => {
  const dir = tempDir();
  try {
    writeFiles(dir, {
      'tpl.html': '<main><section><p>{{name}} / {{missing}}</p></section></main>',
      'ok.html': '<main><section><p>{{name}}</p></section></main>',
      'data.csv': 'name\nAda\n',
      'data.json': '[{"name":"Ada"}]',
    });
    // Missing placeholder field: rejects even with no Chromium available.
    await assert.rejects(
      convertRecords(path.join(dir, 'tpl.html'), path.join(dir, 'data.csv'), { outDir: path.join(dir, 'out') }),
      /record 1: missing field "missing" required by template/
    );
    await assert.rejects(
      convertRecords(path.join(dir, 'missing.html'), path.join(dir, 'data.csv'), { outDir: path.join(dir, 'out') }),
      /template not found/
    );
    await assert.rejects(
      convertRecords(path.join(dir, 'tpl.html'), path.join(dir, 'missing.csv'), { outDir: path.join(dir, 'out') }),
      /data file not found/
    );
    // A malformed CSV also fails before any conversion.
    fs.writeFileSync(path.join(dir, 'bad.csv'), 'name\n"unterminated\n');
    await assert.rejects(
      convertRecords(path.join(dir, 'tpl.html'), path.join(dir, 'bad.csv'), { outDir: path.join(dir, 'out') }),
      /unterminated quoted field/
    );
    // Output path colliding with a file fails before conversion too.
    fs.writeFileSync(path.join(dir, 'not-a-dir'), 'x');
    await assert.rejects(
      convertRecords(path.join(dir, 'ok.html'), path.join(dir, 'data.json'), {
        outDir: path.join(dir, 'not-a-dir'),
      }),
      /output directory is not a directory/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI batch: invocation and data errors fail loudly (no browser needed)', () => {
  const dir = tempDir();
  try {
    writeFiles(dir, {
      'tpl.html': '<main><section><p>{{name}}</p></section></main>',
      'data.csv': 'name\nAda\n',
      'bad.csv': 'name\n"unterminated\n',
    });
    const run = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8' });
    for (const [args, pattern, status] of [
      [['batch'], /needs one HTML template/, 2],
      [['batch', 'tpl.html'], /requires --data/, 2],
      [['batch', 'tpl.html', '--data', 'missing.csv'], /data file not found/, 2],
      [['batch', 'missing.html', '--data', 'data.csv'], /template not found/, 2],
      [['batch', 'tpl.html', 'tpl.html', '--data', 'data.csv'], /takes one HTML template/, 2],
      [['batch', 'tpl.html', '--data', 'bad.csv'], /unterminated quoted field/, 1],
    ]) {
      const r = run(args);
      assert.equal(r.status, status, `${args.join(' ')}: ${r.stderr}`);
      assert.match(r.stderr, pattern);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* -------------------------------------------------------- browser-backed */

test('library convertRecords: CSV rows become per-record PDFs and receipts', { skip }, async () => {
  const dir = tempDir();
  try {
    writeFiles(dir, {
      'invoice.html': TEMPLATE,
      'rows.csv':
        'title,name,amount\n' +
        'Invoice One,"Ada, Lovelace",10\n' +
        'Invoice & Two,"Grace ""Amazing"" Hopper",20\n',
    });
    const templatePath = path.join(dir, 'invoice.html');
    const dataPath = path.join(dir, 'rows.csv');
    const outDir = path.join(dir, 'out');
    const receiptDir = path.join(dir, 'receipts');
    const summary = await convertRecords(templatePath, dataPath, {
      outDir,
      receiptDir,
      proof: true,
      maxPages: 1,
    });
    assert.equal(summary.schema, RECORDS_SCHEMA);
    assert.equal(summary.schemaVersion, '1.0');
    assert.equal(summary.ok, true);
    assert.equal(summary.count, 2);
    assert.equal(summary.passed, 2);
    assert.equal(summary.failed, 0);
    assert.equal(summary.maxRecords, MAX_VARIABLE_RECORDS);
    assert.equal(summary.template, 'invoice.html');
    assert.equal(summary.data, 'rows.csv');
    assert.equal(summary.outDir, outDir);
    assert.equal(summary.records.length, 2);
    assert.deepEqual(
      summary.records.map((r) => path.basename(r.pdf)),
      ['invoice-001.pdf', 'invoice-002.pdf']
    );
    assert.deepEqual(
      summary.records.map((r) => r.label),
      ['invoice.html#001', 'invoice.html#002']
    );
    for (const rec of summary.records) {
      assert.equal(rec.ok, true, rec.error || '');
      assert.ok(fs.existsSync(rec.pdf));
      assert.equal(fs.readFileSync(rec.pdf).subarray(0, 5).toString(), '%PDF-');
      assert.equal(rec.pages, 1);
      assert.ok(rec.bytes > 0);
      assert.equal(rec.layout, 'section');
      assert.equal(rec.verificationOk, true);
      assert.equal(rec.fitPlan.budget, 1);
      assert.equal(rec.fitPlan.chosen.fits, true);
      assert.match(rec.contentHash, /^[0-9a-f]{16}$/);
      assert.match(rec.receipt.receiptId, /^rcpt_[0-9a-f]{24}$/);
      assert.equal(rec.receipt.input.label, rec.label);
      assert.equal(rec.receipt.output.file, path.basename(rec.pdf));
      assert.equal(rec.receiptPath, path.join(receiptDir, path.basename(rec.pdf).replace(/\.pdf$/, '.receipt.json')));
      assert.ok(fs.existsSync(rec.receiptPath));
      assert.deepEqual(JSON.parse(fs.readFileSync(rec.receiptPath, 'utf8')), rec.receipt);
      assert.equal(rec.proofPath, rec.pdf.replace(/\.pdf$/, '-proof.pdf'));
      assert.ok(fs.existsSync(rec.proofPath));
    }
    const text1 = (await extractPages(summary.records[0].pdf)).join(' ').replace(/\s+/g, ' ');
    assert.match(text1, /Ada, Lovelace/);
    assert.match(text1, /amount 10/);
    const text2 = (await extractPages(summary.records[1].pdf)).join(' ').replace(/\s+/g, ' ');
    assert.match(text2, /Invoice & Two/);
    assert.match(text2, /Grace "Amazing" Hopper/);
    assert.match(text2, /amount 20/);

    // Scratch HTML files beside the template are cleaned up.
    const left = fs.readdirSync(dir).filter((f) => f.startsWith('.colophon-batch-'));
    assert.deepEqual(left, []);

    // Same data + same options -> identical bytes, receipts and summary.
    const before = summary.records.map((r) => crypto.createHash('sha256').update(fs.readFileSync(r.pdf)).digest('hex'));
    const again = await convertRecords(templatePath, dataPath, {
      outDir,
      receiptDir,
      proof: true,
      maxPages: 1,
    });
    assert.deepEqual(again, summary);
    const after = again.records.map((r) => crypto.createHash('sha256').update(fs.readFileSync(r.pdf)).digest('hex'));
    assert.deepEqual(after, before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI batch: --data/--json/--receipt write a machine-readable summary', { skip }, async () => {
  const dir = tempDir();
  try {
    writeFiles(dir, {
      'card.html': TEMPLATE,
      'rows.json': JSON.stringify([
        { title: 'Card A', name: 'Ada', amount: 10 },
        { title: 'Card B', name: 'Grace', amount: 20 },
      ]),
    });
    const outDir = path.join(dir, 'cards');
    const receiptDir = path.join(dir, 'receipts');
    const r = spawnSync(
      process.execPath,
      [CLI, 'batch', path.join(dir, 'card.html'), '--data', path.join(dir, 'rows.json'), '-o', outDir, '--receipt', receiptDir, '--json'],
      { cwd: dir, encoding: 'utf8' }
    );
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '', '--json keeps stdout machine-readable and progress silent');
    const summary = JSON.parse(r.stdout);
    assert.equal(summary.ok, true);
    assert.equal(summary.count, 2);
    assert.deepEqual(summary.records.map((x) => path.basename(x.pdf)), ['card-001.pdf', 'card-002.pdf']);
    assert.ok(summary.records.every((x) => x.ok && x.receipt && x.receipt.receiptId.startsWith('rcpt_')));
    assert.ok(summary.records.every((x) => fs.existsSync(x.pdf) && fs.existsSync(x.receiptPath)));
    const text = (await extractPages(summary.records[1].pdf)).join(' ').replace(/\s+/g, ' ');
    assert.match(text, /Card B/);
    assert.match(text, /Grace/);
    assert.match(text, /amount 20/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
