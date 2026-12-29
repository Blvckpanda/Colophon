/**
 * ui-batch.test.mjs — the local UI's variable-data batch screen and its server
 * job routes.
 *
 * Pure tests pin request validation, output-name/zips and the page contract
 * (sections, controls, states, responsive hooks) without a browser. HTTP tests
 * pin token/Host gating, fail-loud validation errors and unknown-resource
 * responses without Chromium. Browser-backed tests run a real two-record batch
 * through the local server, inspect PDFs/receipts and the ZIP download, retry a
 * record, run a no-data single record with a profile + page budget, and observe
 * a failed record; they skip cleanly when Chromium is unavailable.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  validateBatchRequest,
  buildStoredZip,
  safeBatchBase,
  batchDownloadEntries,
  batchDownloadManifest,
  batchDownloadPackage,
  batchRecordVerification,
} from '../src/ui/batch.js';
import { createUiServer } from '../src/ui/server.js';
import { PROFILE_NAMES } from '../src/profiles.js';
import { findChromium } from '../src/browser.js';

const TOKEN = 'ui-batch-test-token-0123456789';
const skip = findChromium() ? false : 'Chromium not available';

async function startUi() {
  const server = createUiServer({ token: TOKEN });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return { server, url: `http://127.0.0.1:${port}` };
}

async function closeUi(server) {
  if (server.batchManager) await server.batchManager.close();
  await new Promise((resolve) => {
    try {
      server.closeAllConnections?.();
    } catch {
      /* already gone */
    }
    server.close(() => resolve());
  });
}

function readStoredZip(buffer) {
  const entries = [];
  let offset = 0;
  while (buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8);
    assert.equal(method, 0, 'stored (uncompressed) entries');
    const size = buffer.readUInt32LE(offset + 18);
    const nameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const name = buffer.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
    const start = offset + 30 + nameLen + extraLen;
    const data = buffer.subarray(start, start + size);
    entries.push({ name, data });
    offset = start + size;
  }
  assert.equal(buffer.readUInt32LE(offset), 0x02014b50, 'central directory follows local entries');
  return entries;
}

/* ------------------------------------------------------------ pure helpers */

test('ui batch: validateBatchRequest accepts template-only and CSV/JSON data', () => {
  const templateHtml = '<main><section><p>Hello {{name}} — {{amount}}</p></section></main>';
  const only = validateBatchRequest({ template: { name: 'card.html', html: templateHtml } });
  assert.equal(only.ok, true);
  assert.equal(only.spec.template.name, 'card.html');
  assert.equal(only.spec.data, null);
  assert.deepEqual(only.spec.options, { profile: 'web', maxPages: null });
  assert.equal(only.spec.records.length, 1);
  assert.equal(only.spec.records[0].html, templateHtml);

  const csv = validateBatchRequest({
    template: { name: 'card.html', html: templateHtml },
    data: { name: 'rows.csv', text: 'name,amount\nAda,<b>10</b>\n' },
    profile: 'DOCUMENT',
    maxPages: '2',
  });
  assert.equal(csv.ok, true);
  assert.deepEqual(csv.spec.options, { profile: 'document', maxPages: 2 });
  assert.deepEqual(csv.spec.data, { name: 'rows.csv', format: 'csv', records: 1, bytes: 26 });
  assert.equal(csv.spec.records.length, 1);
  assert.equal(
    csv.spec.records[0].html,
    '<main><section><p>Hello Ada — &lt;b&gt;10&lt;/b&gt;</p></section></main>'
  );

  const json = validateBatchRequest({
    template: { name: 'card.html', html: templateHtml },
    data: { name: 'rows.json', text: '[{"name":"Ada","amount":10},{"name":"Grace","amount":20}]' },
  });
  assert.equal(json.ok, true);
  assert.equal(json.spec.data.format, 'json');
  assert.equal(json.spec.data.records, 2);
  assert.equal(json.spec.records.length, 2);
  assert.match(json.spec.records[1].html, /Grace — 20/);
});

test('ui batch: snapshot record verification summarizes receipt checks and statuses', () => {
  const passed = batchRecordVerification({
    status: 'passed',
    receipt: { status: 'passed', checks: [{ ok: true }, { ok: true }, { ok: false }] },
  });
  assert.deepEqual(passed, {
    ok: true,
    status: 'passed',
    passed: 2,
    failed: 1,
    total: 3,
    summary: 'Verification passed (2 passed, 1 failed)',
  });
  const failed = batchRecordVerification({ status: 'failed', error: 'verification failed', receipt: null });
  assert.deepEqual(failed, {
    ok: false,
    status: 'failed',
    passed: 0,
    failed: 0,
    total: 0,
    summary: 'verification failed',
  });
  const queued = batchRecordVerification({ status: 'queued' });
  assert.deepEqual(queued, {
    ok: false,
    status: 'queued',
    passed: 0,
    failed: 0,
    total: 0,
    summary: 'Queued',
  });
  const converting = batchRecordVerification({ status: 'converting' });
  assert.equal(converting.summary, 'Converting');
  const noReceiptPassed = batchRecordVerification({ status: 'passed' });
  assert.equal(noReceiptPassed.summary, 'Verification passed');
});

test('ui batch: validateBatchRequest fails loudly on bad input', () => {
  const good = { template: { name: 't.html', html: '<p>{{name}}</p>' } };
  const cases = [
    [null, /body must be a JSON object/],
    [[], /body must be a JSON object/],
    [{}, /template must be an object/],
    [{ template: { html: '<p>x</p>' } }, /template\.name is required/],
    [{ template: { name: 't.html', html: '   ' } }, /template\.html must be a non-empty HTML string/],
    [{ ...good, profile: 'bogus' }, /profile must be one of/],
    [{ ...good, maxPages: 0 }, /maxPages must be a positive integer/],
    [{ ...good, maxPages: '1.5' }, /maxPages must be a positive integer/],
    [{ ...good, data: [] }, /data must be an object/],
    [{ ...good, data: { name: 'rows.csv' } }, /data\.text must be a string/],
    [{ ...good, data: { name: 'rows.txt', text: 'x' } }, /unsupported data file type \.txt/],
    [{ ...good, data: { name: 'rows.csv', text: 'name\n"unterminated\n' } }, /unterminated quoted field/],
    [{ ...good, data: { name: 'rows.json', text: '{bad' } }, /malformed JSON data/],
    [{ template: { name: 't.html', html: '<p>{{missing}}</p>' }, data: { name: 'rows.csv', text: 'name\nAda\n' } }, /missing field "missing"/],
  ];
  for (const [body, pattern] of cases) {
    const res = validateBatchRequest(body);
    assert.equal(res.ok, false, JSON.stringify(body));
    assert.equal(res.status, 400);
    assert.match(res.error, pattern);
  }
});

test('ui batch: output names are safe and the stored ZIP is deterministic and parseable', () => {
  assert.equal(safeBatchBase('invoice.html'), 'invoice');
  assert.equal(safeBatchBase('C:\\decks\\My Invoice!.html'), 'My-Invoice');
  assert.equal(safeBatchBase('../.html'), 'document');
  assert.equal(safeBatchBase('report.htm'), 'report');

  const entries = [
    { name: 'a.txt', data: Buffer.from('hello') },
    { name: 'b.bin', data: Buffer.from([1, 2, 3]) },
  ];
  const zip = buildStoredZip(entries);
  assert.equal(zip.subarray(0, 4).toString('hex'), '504b0304');
  const parsed = readStoredZip(zip);
  assert.deepEqual(parsed.map((e) => e.name), ['a.txt', 'b.bin']);
  assert.equal(parsed[0].data.toString(), 'hello');
  assert.deepEqual([...parsed[1].data], [1, 2, 3]);
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50, 'EOCD signature');
  assert.equal(buildStoredZip(entries).equals(zip), true, 'fixed timestamps keep the archive deterministic');
  assert.throws(() => buildStoredZip([{ name: '../evil.pdf', data: 'x' }]), /unsafe entry name/);
  assert.throws(() => buildStoredZip([{ name: '/abs.pdf', data: 'x' }]), /unsafe entry name/);
  assert.throws(() => buildStoredZip([{ name: 'a\0b.pdf', data: 'x' }]), /unsafe entry name/);
  const utf8Zip = buildStoredZip([{ name: 'café.pdf', data: Buffer.from('ok') }]);
  assert.equal(utf8Zip.readUInt16LE(6), 0x0800, 'non-ASCII entry sets UTF-8 flag bit 11');
});

test('ui batch: download entries include existing receipts and proof sheets with PDF-only fallback', () => {
  const files = new Map([
    ['/batch/invoice-001.pdf', Buffer.from('%PDF-1')],
    ['/batch/invoice-001.receipt.json', Buffer.from('{"receiptId":"rcpt_1"}')],
    ['/batch/invoice-001-proof.pdf', Buffer.from('%PDF-proof-1')],
    ['/batch/invoice-002.pdf', Buffer.from('%PDF-2')],
    ['/batch/invoice-003.receipt.json', Buffer.from('{"receiptId":"rcpt_3"}')],
    ['/batch/invoice-003-proof.pdf', Buffer.from('%PDF-proof-3')],
    ['/batch/invoice-004.pdf', Buffer.from('%PDF-4')],
    ['/batch/invoice-004.receipt.json', Buffer.from('{"receiptId":"rcpt_4"}')],
  ]);
  const io = {
    existsSync: (p) => files.has(p),
    readFileSync: (p) => files.get(p),
  };
  const batch = {
    template: { name: 'invoice.html' },
    options: { profile: 'document', maxPages: 2 },
    records: [
      {
        index: 1,
        label: 'invoice.html#001',
        status: 'passed',
        receiptId: 'rcpt_1',
        pdfReady: true,
        pdfPath: '/batch/invoice-001.pdf',
        receiptReady: true,
        receiptPath: '/batch/invoice-001.receipt.json',
        proofReady: true,
        proofPath: '/batch/invoice-001-proof.pdf',
      },
      {
        index: 2,
        label: 'invoice.html#002',
        status: 'passed',
        receiptId: 'rcpt_2',
        pdfReady: true,
        pdfPath: '/batch/invoice-002.pdf',
        receiptReady: false,
        receiptPath: '/batch/invoice-002.receipt.json',
        proofReady: false,
        proofPath: '/batch/invoice-002-proof.pdf',
      },
      {
        index: 3,
        label: 'invoice.html#003',
        status: 'failed',
        receiptId: 'rcpt_3',
        pdfReady: false,
        pdfPath: '/batch/invoice-003.pdf',
        receiptReady: true,
        receiptPath: '/batch/invoice-003.receipt.json',
        proofReady: true,
        proofPath: '/batch/invoice-003-proof.pdf',
      },
      {
        index: 4,
        label: 'invoice.html#004',
        status: 'failed',
        receiptId: 'rcpt_4',
        pdfReady: true,
        pdfPath: '/batch/invoice-004.pdf',
        receiptReady: true,
        receiptPath: '/batch/invoice-004.receipt.json',
        proofReady: true,
        proofPath: '/batch/invoice-004-proof.pdf',
      },
    ],
  };
  const entries = batchDownloadEntries(batch, io);
  assert.deepEqual(entries.map((e) => e.name), [
    'invoice-001.pdf',
    'invoice-001.receipt.json',
    'invoice-001-proof.pdf',
    'invoice-002.pdf',
    'invoice-004.pdf',
    'invoice-004.receipt.json',
  ]);
  assert.deepEqual(entries.map((e) => e.data.toString()), [
    '%PDF-1',
    '{"receiptId":"rcpt_1"}',
    '%PDF-proof-1',
    '%PDF-2',
    '%PDF-4',
    '{"receiptId":"rcpt_4"}',
  ]);
  for (const entry of entries) {
    assert.ok(!/[\\/]|\.\./.test(entry.name), `safe entry name ${entry.name}`);
  }

  const pkg = batchDownloadPackage(batch, io);
  assert.equal(pkg.ok, true);
  assert.deepEqual(pkg.entries.map((e) => e.name), [
    'invoice-001.pdf',
    'invoice-001.receipt.json',
    'invoice-001-proof.pdf',
    'invoice-002.pdf',
    'invoice-004.pdf',
    'invoice-004.receipt.json',
    'manifest.json',
  ]);
  const zip = buildStoredZip(pkg.entries);
  const parsed = readStoredZip(zip);
  assert.deepEqual(parsed.map((e) => e.name), pkg.entries.map((e) => e.name));
  const manifest = JSON.parse(parsed[parsed.length - 1].data.toString('utf8'));
  assert.equal(parsed[parsed.length - 1].data.toString('utf8'), JSON.stringify(pkg.manifest, null, 2) + '\n');
  assert.equal(manifest.schema, 'colophon-batch-manifest');
  assert.equal(manifest.schemaVersion, '1.0');
  assert.equal(manifest.template, 'invoice.html');
  assert.equal(manifest.profile, 'document');
  assert.equal(manifest.maxPages, 2);
  assert.deepEqual(manifest.records, [
    { index: 1, label: 'invoice.html#001', status: 'passed', receiptId: 'rcpt_1' },
    { index: 2, label: 'invoice.html#002', status: 'passed', receiptId: 'rcpt_2' },
    { index: 4, label: 'invoice.html#004', status: 'failed', receiptId: 'rcpt_4' },
  ]);
  assert.deepEqual(manifest.files.map((f) => f.name), [
    'invoice-001.pdf',
    'invoice-001.receipt.json',
    'invoice-001-proof.pdf',
    'invoice-002.pdf',
    'invoice-004.pdf',
    'invoice-004.receipt.json',
  ]);
  assert.deepEqual(manifest.files.map((f) => f.kind), ['pdf', 'receipt', 'proof', 'pdf', 'pdf', 'receipt']);
  assert.deepEqual(manifest.files.map((f) => f.recordIndex), [1, 1, 1, 2, 4, 4]);
  for (let i = 0; i < manifest.files.length; i++) {
    const file = manifest.files[i];
    assert.equal(file.bytes, parsed[i].data.length);
    assert.equal(file.sha256, crypto.createHash('sha256').update(parsed[i].data).digest('hex'));
  }
  const pkgAgain = batchDownloadPackage(batch, io);
  assert.deepEqual(pkgAgain.manifest, manifest);
  assert.equal(buildStoredZip(pkgAgain.entries).equals(zip), true, 'manifest and archive bytes are deterministic');
  assert.deepEqual(batchDownloadManifest(batch, entries), manifest);
  assert.deepEqual(batchDownloadEntries({ records: [] }, io), []);
  assert.deepEqual(batchDownloadPackage({ records: [] }, io), { ok: false, entries: [], manifest: null });
});

/* ---------------------------------------------------------------- HTTP/UI */

test('ui batch: page carries the batch screen contract without external scripts', async () => {
  const { server, url } = await startUi();
  try {
    const res = await fetch(`${url}/?key=${TOKEN}`);
    assert.equal(res.status, 200);
    const page = await res.text();
    for (const hook of [
      'Batch conversion',
      'id="batchScreen"',
      'class="batch-header"',
      'class="brand-mark"',
      'id="batchConn"',
      'id="templateDrop"',
      'id="dataDrop"',
      'id="templateInput"',
      'id="dataInput"',
      'id="profileChips"',
      'name="batchProfile"',
      'id="batchMaxPages"',
      'id="batchRun"',
      'id="batchEmpty"',
      'id="batchLoading"',
      'id="batchError"',
      'id="recordList"',
      'id="batchBar"',
      'id="downloadAll"',
      'id="receiptModal"',
      'id="receiptBody"',
      'status-pill',
      'Open PDF',
      'View receipt',
      'Proof sheet',
      'Retry',
      'Details',
      'Hide details',
      'record-detail',
      'record-detail-error',
      'renderRowDetails',
      'batchDetailLine',
      'Verification',
      'Output size',
      'Receipt status',
      'Receipt id',
      'Not available',
      'Download all',
      'No batch yet',
    ]) {
      assert.ok(page.includes(hook), `batch page must contain ${hook}`);
    }
    for (const profile of PROFILE_NAMES) {
      assert.ok(page.includes(`name="batchProfile" value="${profile}"`), `profile chip ${profile}`);
    }
    assert.ok(page.includes(TOKEN), 'page embeds its session token');
    assert.doesNotMatch(page, /<script src=/, 'local UI stays self-contained');
    assert.match(page, /@media \(max-width: 760px\)/, 'narrow-screen responsive rules present');
    assert.match(page, /grid-template-areas:\s*"thumb main status"\s*"thumb facts actions"/);
  } finally {
    await closeUi(server);
  }
});

test('ui batch: every batch route requires the token and validation errors are loud', async () => {
  const { server, url } = await startUi();
  try {
    for (const [method, path] of [
      ['GET', '/batch/abc'],
      ['POST', '/batch'],
      ['GET', '/batch/abc/download'],
      ['GET', '/batch/abc/records/1/pdf'],
      ['GET', '/batch/abc/records/1/receipt'],
      ['GET', '/batch/abc/records/1/proof'],
      ['POST', '/batch/abc/records/1/retry'],
    ]) {
      const res = await fetch(url + path, { method, headers: { connection: 'close' } });
      assert.equal(res.status, 403, `${method} ${path} without key`);
    }

    const unknown = await fetch(`${url}/batch/abc?key=${TOKEN}`);
    assert.equal(unknown.status, 404);
    assert.deepEqual(await unknown.json(), { ok: false, error: 'no such batch' });

    const post = async (body, contentType = 'application/json') => {
      const res = await fetch(`${url}/batch?key=${TOKEN}`, {
        method: 'POST',
        headers: { 'content-type': contentType },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };
    const badType = await post('{}', 'text/plain');
    assert.equal(badType.status, 415);
    assert.match(badType.body.error, /application\/json/);

    for (const [payload, pattern] of [
      [{}, /template must be an object/],
      [{ template: { name: 't.html', html: '<p>{{name}}</p>' }, profile: 'nope' }, /profile must be one of/],
      [{ template: { name: 't.html', html: '<p>x</p>' }, maxPages: -1 }, /maxPages must be a positive integer/],
      [
        { template: { name: 't.html', html: '<p>{{name}}</p>' }, data: { name: 'rows.csv', text: 'name\n"unterminated\n' } },
        /unterminated quoted field/,
      ],
      [
        { template: { name: 't.html', html: '<p>{{missing}}</p>' }, data: { name: 'rows.csv', text: 'name\nAda\n' } },
        /missing field "missing"/,
      ],
    ]) {
      const res = await post(payload);
      assert.equal(res.status, 400, JSON.stringify(payload));
      assert.equal(res.body.ok, false);
      assert.match(res.body.error, pattern);
    }

    const retryUnknown = await fetch(`${url}/batch/abc/records/1/retry?key=${TOKEN}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(retryUnknown.status, 404);
    assert.equal((await retryUnknown.json()).error, 'no such batch');
  } finally {
    await closeUi(server);
  }
});

/* -------------------------------------------------------- browser-backed */

test('ui batch: real records convert, serve PDFs/receipts, zip, retry and fail honestly', { skip }, async () => {
  const { server, url } = await startUi();
  const postJson = async (path, body) => {
    const res = await fetch(`${url}${path}${path.includes('?') ? '&' : '?'}key=${TOKEN}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const waitBatch = async (id, timeoutMs = 90000) => {
    const started = Date.now();
    for (;;) {
      const res = await fetch(`${url}/batch/${id}?key=${TOKEN}`);
      const j = await res.json();
      if (res.status !== 200 || !j.ok) throw new Error('batch fetch failed: ' + JSON.stringify(j));
      if (j.batch.counts.pending === 0) return j.batch;
      if (Date.now() - started > timeoutMs) throw new Error('batch timed out: ' + JSON.stringify(j.batch.counts));
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
  };
  try {
    const template =
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title>{{title}}</title>' +
      '<style>body{margin:0;font:16px sans-serif}.page-section{padding:24px}</style></head>' +
      '<body><main><section class="page-section"><h1>{{title}}</h1>' +
      '<p>Hello {{name}} — amount {{amount}}.</p></section></main></body></html>';
    const started = await postJson('/batch', {
      template: { name: 'invoice.html', html: template },
      data: { name: 'rows.csv', text: 'title,name,amount\nInvoice One,Ada,10\nInvoice Two,Grace,20\n' },
      profile: 'web',
    });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.equal(started.body.ok, true);
    const id = started.body.batch.id;
    assert.equal(started.body.batch.records.length, 2);
    assert.deepEqual(started.body.batch.records.map((r) => r.label), ['invoice.html#001', 'invoice.html#002']);

    const done = await waitBatch(id);
    assert.equal(done.status, 'done');
    assert.deepEqual(done.counts, {
      total: 2,
      passed: 2,
      failed: 0,
      skipped: 0,
      queued: 0,
      converting: 0,
      pending: 0,
      pdfCount: 2,
    });
    assert.equal(done.template.name, 'invoice.html');
    assert.equal(done.data.format, 'csv');
    assert.equal(done.options.profile, 'web');
    assert.equal(done.downloadUrl, `/batch/${id}/download`);
    for (const rec of done.records) {
      assert.equal(rec.status, 'passed');
      assert.equal(rec.pages, 1);
      assert.equal(rec.receiptStatus, 'passed');
      assert.match(rec.receiptId, /^rcpt_[0-9a-f]{24}$/);
      assert.equal(rec.hasPdf, true);
      assert.equal(rec.hasReceipt, true);
      assert.equal(rec.hasProof, true);
      assert.ok(rec.bytes > 0);
      assert.equal(rec.error, null);
      assert.equal(rec.pdfUrl, `/batch/${id}/records/${rec.index}/pdf`);
      assert.equal(rec.receiptUrl, `/batch/${id}/records/${rec.index}/receipt`);
      assert.equal(rec.proofUrl, `/batch/${id}/records/${rec.index}/proof`);
      assert.equal(rec.verification.ok, true);
      assert.equal(rec.verification.status, 'passed');
      assert.ok(rec.verification.passed > 0);
      assert.equal(rec.verification.failed, 0);
      assert.ok(rec.verification.total >= rec.verification.passed);
      assert.match(rec.verification.summary, /Verification passed/);
    }

    const pdfRes = await fetch(`${url}${done.records[0].pdfUrl}?key=${TOKEN}`);
    assert.equal(pdfRes.status, 200);
    assert.match(pdfRes.headers.get('content-type'), /application\/pdf/);
    const pdfBytes = Buffer.from(await pdfRes.arrayBuffer());
    assert.equal(pdfBytes.subarray(0, 5).toString(), '%PDF-');
    assert.equal(pdfBytes.length, done.records[0].bytes);

    const recRes = await fetch(`${url}${done.records[0].receiptUrl}?key=${TOKEN}`);
    assert.equal(recRes.status, 200);
    const recJson = await recRes.json();
    assert.equal(recJson.ok, true);
    assert.equal(recJson.receipt.schemaVersion, '1.0');
    assert.equal(recJson.receipt.status, 'passed');
    assert.equal(recJson.receipt.input.label, 'invoice.html#001');
    assert.equal(recJson.receipt.output.file, 'invoice-001.pdf');
    assert.equal(recJson.receipt.receiptId, done.records[0].receiptId);

    const proofRes = await fetch(`${url}${done.records[0].proofUrl}?key=${TOKEN}`);
    assert.equal(proofRes.status, 200);
    assert.match(proofRes.headers.get('content-type'), /application\/pdf/);
    assert.match(proofRes.headers.get('content-disposition'), /inline; filename="invoice-001-proof\.pdf"/);
    const proofBytes = Buffer.from(await proofRes.arrayBuffer());
    assert.equal(proofBytes.subarray(0, 5).toString(), '%PDF-');
    assert.ok(proofBytes.length > 100);
    const proofAgain = Buffer.from(
      await (await fetch(`${url}${done.records[0].proofUrl}?key=${TOKEN}`)).arrayBuffer()
    );
    assert.equal(Buffer.compare(proofAgain, proofBytes), 0, 'proof sheet is deterministic');

    const zipRes = await fetch(`${url}${done.downloadUrl}?key=${TOKEN}`);
    assert.equal(zipRes.status, 200);
    assert.match(zipRes.headers.get('content-type'), /application\/zip/);
    assert.match(zipRes.headers.get('content-disposition'), /attachment; filename="invoice-batch\.zip"/);
    const zipBytes = Buffer.from(await zipRes.arrayBuffer());
    const zipEntries = readStoredZip(zipBytes);
    assert.deepEqual(zipEntries.map((e) => e.name), [
      'invoice-001.pdf',
      'invoice-001.receipt.json',
      'invoice-001-proof.pdf',
      'invoice-002.pdf',
      'invoice-002.receipt.json',
      'invoice-002-proof.pdf',
      'manifest.json',
    ]);
    for (const entry of zipEntries) {
      assert.ok(!/[\\/]|\.\./.test(entry.name), `safe ZIP entry name ${entry.name}`);
    }
    assert.equal(zipEntries[0].data.equals(pdfBytes), true);
    assert.deepEqual(JSON.parse(zipEntries[1].data.toString('utf8')), recJson.receipt);
    assert.equal(zipEntries[2].data.equals(proofBytes), true);
    const rec2 = done.records[1];
    const rec2Json = await (await fetch(`${url}${rec2.receiptUrl}?key=${TOKEN}`)).json();
    assert.deepEqual(JSON.parse(zipEntries[4].data.toString('utf8')), rec2Json.receipt);
    const proof2 = Buffer.from(await (await fetch(`${url}${rec2.proofUrl}?key=${TOKEN}`)).arrayBuffer());
    assert.equal(zipEntries[5].data.equals(proof2), true);
    assert.equal(zipEntries[3].data.subarray(0, 5).toString(), '%PDF-');
    const manifest = JSON.parse(zipEntries[6].data.toString('utf8'));
    assert.equal(manifest.schema, 'colophon-batch-manifest');
    assert.equal(manifest.schemaVersion, '1.0');
    assert.equal(manifest.template, 'invoice.html');
    assert.equal(manifest.profile, 'web');
    assert.equal(manifest.maxPages, null);
    assert.deepEqual(manifest.records, [
      { index: 1, label: 'invoice.html#001', status: 'passed', receiptId: done.records[0].receiptId },
      { index: 2, label: 'invoice.html#002', status: 'passed', receiptId: done.records[1].receiptId },
    ]);
    assert.deepEqual(
      manifest.files.map((f) => f.name),
      zipEntries.slice(0, -1).map((e) => e.name)
    );
    assert.deepEqual(
      manifest.files.map((f) => f.kind),
      ['pdf', 'receipt', 'proof', 'pdf', 'receipt', 'proof']
    );
    assert.deepEqual(
      manifest.files.map((f) => f.recordIndex),
      [1, 1, 1, 2, 2, 2]
    );
    for (let i = 0; i < manifest.files.length; i++) {
      assert.equal(manifest.files[i].bytes, zipEntries[i].data.length);
      assert.equal(
        manifest.files[i].sha256,
        crypto.createHash('sha256').update(zipEntries[i].data).digest('hex')
      );
    }
    const zipAgain = Buffer.from(
      await (await fetch(`${url}${done.downloadUrl}?key=${TOKEN}`)).arrayBuffer()
    );
    assert.equal(zipAgain.equals(zipBytes), true, 'batch ZIP is deterministic');

    const missingRecord = await fetch(`${url}/batch/${id}/records/99/pdf?key=${TOKEN}`);
    assert.equal(missingRecord.status, 404);
    assert.equal((await missingRecord.json()).error, 'no such record');

    // Retry a finished record: it re-enters the queue and passes again.
    const retried = await postJson(`/batch/${id}/records/1/retry`, {});
    assert.equal(retried.status, 200, JSON.stringify(retried.body));
    assert.equal(retried.body.ok, true);
    const again = await waitBatch(id);
    assert.equal(again.records[0].status, 'passed');
    assert.equal(again.counts.passed, 2);

    // No data file: one record, template as-is, with a profile and page budget.
    const single = await postJson('/batch', {
      template: { name: 'plain.html', html: '<main><section><p>Single record.</p></section></main>' },
      profile: 'document',
      maxPages: 1,
    });
    assert.equal(single.status, 200, JSON.stringify(single.body));
    const singleDone = await waitBatch(single.body.batch.id);
    assert.equal(singleDone.data, null);
    assert.equal(singleDone.counts.total, 1);
    assert.equal(singleDone.records[0].label, 'plain.html#001');
    assert.equal(singleDone.records[0].status, 'passed');
    const singleReceiptRes = await fetch(`${url}${singleDone.records[0].receiptUrl}?key=${TOKEN}`);
    const singleReceipt = (await singleReceiptRes.json()).receipt;
    assert.equal(singleReceipt.profile, 'document');
    assert.equal(singleReceipt.layout, 'flow');
    assert.equal(singleReceipt.pageBudget.max, 1);

    // A standards profile with missing input fails per record (no receipt/PDF).
    const failed = await postJson('/batch', {
      template: { name: 'bad.html', html: '<main><section><p>No XML.</p></section></main>' },
      profile: 'einvoice',
    });
    assert.equal(failed.status, 200, JSON.stringify(failed.body));
    const failedDone = await waitBatch(failed.body.batch.id);
    assert.equal(failedDone.counts.failed, 1);
    assert.equal(failedDone.counts.passed, 0);
    assert.equal(failedDone.downloadUrl, null);
    const failedRec = failedDone.records[0];
    assert.equal(failedRec.status, 'failed');
    assert.match(failedRec.error, /einvoice requires einvoiceXml/);
    assert.equal(failedRec.hasPdf, false);
    assert.equal(failedRec.hasReceipt, false);
    assert.equal(failedRec.hasProof, false);
    assert.equal(failedRec.proofUrl, null);
    assert.equal(failedRec.receiptStatus, null);
    assert.equal(failedRec.verification.ok, false);
    assert.equal(failedRec.verification.status, 'failed');
    assert.equal(failedRec.verification.total, 0);
    assert.match(failedRec.verification.summary, /einvoice requires einvoiceXml/);
    assert.equal((await fetch(`${url}/batch/${failedDone.id}/records/1/pdf?key=${TOKEN}`)).status, 404);
    assert.equal((await fetch(`${url}/batch/${failedDone.id}/records/1/proof?key=${TOKEN}`)).status, 404);
    const failedZip = await fetch(`${url}/batch/${failedDone.id}/download?key=${TOKEN}`);
    assert.equal(failedZip.status, 404);
    assert.deepEqual(await failedZip.json(), { ok: false, error: 'no PDFs ready to download' });

    // Retry failed re-queues the failed batch record through the history action.
    const retryFailed = await postJson('/history/retry-failed', {});
    assert.equal(retryFailed.status, 200, JSON.stringify(retryFailed.body));
    assert.equal(retryFailed.body.ok, true);
    assert.ok(retryFailed.body.retried >= 1);
    const failedAgain = await waitBatch(failedDone.id);
    assert.equal(failedAgain.records[0].status, 'failed');
    const historyAfterRetry = await (await fetch(`${url}/history?key=${TOKEN}`)).json();
    assert.ok(historyAfterRetry.history.some((entry) => entry.kind === 'batch' && entry.status === 'failed'));

    // Clear history removes the session batches and their artifacts.
    const clearRes = await fetch(`${url}/history?key=${TOKEN}`, { method: 'DELETE' });
    assert.equal(clearRes.status, 200);
    const cleared = await clearRes.json();
    assert.equal(cleared.ok, true);
    assert.ok(cleared.cleared >= 1);
    assert.deepEqual(cleared.history, []);
    assert.equal((await fetch(`${url}/batch/${id}?key=${TOKEN}`)).status, 404);
  } finally {
    await closeUi(server);
  }
});
