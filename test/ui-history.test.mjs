/**
 * ui-history.test.mjs — the local UI's conversion history screen and its
 * token-gated /history routes.
 *
 * Pure/page tests pin the screen contract without Chromium. HTTP tests pin the
 * route gate, empty state and unknown-entry responses without Chromium.
 * Browser-backed tests convert a real local file and pasted HTML, then exercise
 * the history list, PDF/receipt actions, retry success and retry failure.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createUiServer } from '../src/ui/server.js';
import { findChromium } from '../src/browser.js';
import { PDFDocument } from 'pdf-lib';

const TOKEN = 'ui-history-test-token-0123456789';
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

test('ui history: page carries the history screen contract without external scripts', async () => {
  const { server, url } = await startUi();
  try {
    const page = await (await fetch(`${url}/?key=${TOKEN}`)).text();
    for (const hook of [
      'id="openHistory"',
      'id="historyScreen"',
      'class="batch-header"',
      'id="historyConn"',
      'id="historyTitle"',
      'id="historyRefresh"',
      'id="historyRetryFailed"',
      'id="historyClear"',
      'id="historyExport"',
      'id="historyClearConfirm"',
      'id="confirmClearHistory"',
      'id="cancelClearHistory"',
      'Retry failed',
      'Clear history',
      'Export JSON',
      'colophon-history.json',
      '/history/export',
      'Confirm clear',
      'Cancel',
      'This removes all session history entries and their session PDF, receipt, and proof sheet copies.',
      'id="historySearch"',
      'data-filter="all"',
      'data-filter="passed"',
      'data-filter="failed"',
      'id="historyList"',
      'id="historyEmpty"',
      'id="historyEmptyTitle"',
      'id="historyEmptyText"',
      'id="historyLoading"',
      'id="historyError"',
      'id="historyActionError"',
      'No conversions yet',
      'Loading history',
      'Could not load history',
      'Open PDF',
      'View receipt',
      'Proof sheet',
      'Retry',
      'Details',
      'Verification',
      'Output size',
      'profile-badge',
      'status-pill',
      'history-row',
      'history-icon',
      'grid-template-areas: "icon main status" "actions actions actions"',
    ]) {
      assert.ok(page.includes(hook), `history page must contain ${hook}`);
    }
    assert.ok(page.includes(TOKEN), 'page embeds its session token');
    assert.equal((page.match(/id="receiptModal"/g) || []).length, 1, 'receipt modal is shared, not duplicated');
    assert.doesNotMatch(page, /<script src=/, 'local UI stays self-contained');
    assert.match(page, /@media \(max-width: 760px\)/);
  } finally {
    await closeUi(server);
  }
});

test('ui history: routes require the token and start empty', async () => {
  const { server, url } = await startUi();
  try {
    for (const [method, p] of [
      ['GET', '/history'],
      ['DELETE', '/history'],
      ['GET', '/history/export'],
      ['POST', '/history/retry-failed'],
      ['GET', '/history/abc/pdf'],
      ['GET', '/history/abc/receipt'],
      ['GET', '/history/abc/proof'],
      ['POST', '/history/abc/retry'],
    ]) {
      const res = await fetch(url + p, {
        method,
        headers: { connection: 'close', ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
        body: method === 'POST' ? '{}' : undefined,
      });
      assert.equal(res.status, 403, `${method} ${p} without key`);
    }

    const empty = await fetch(`${url}/history?key=${TOKEN}`);
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), { ok: true, history: [] });

    const retryFailedEmpty = await fetch(`${url}/history/retry-failed?key=${TOKEN}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(retryFailedEmpty.status, 200);
    assert.deepEqual(await retryFailedEmpty.json(), { ok: true, retried: 0, pending: 0, history: [] });
    const clearEmpty = await fetch(`${url}/history?key=${TOKEN}`, { method: 'DELETE' });
    assert.equal(clearEmpty.status, 200);
    assert.deepEqual(await clearEmpty.json(), { ok: true, cleared: 0, history: [] });

    const exportEmpty = await fetch(`${url}/history/export?key=${TOKEN}`);
    assert.equal(exportEmpty.status, 200);
    assert.match(exportEmpty.headers.get('content-type'), /^application\/json/);
    assert.equal(exportEmpty.headers.get('content-disposition'), 'attachment; filename="colophon-history.json"');
    assert.deepEqual(await exportEmpty.json(), { ok: true, filter: 'all', query: '', count: 0, history: [] });
    const badFilter = await fetch(`${url}/history/export?filter=bogus&key=${TOKEN}`);
    assert.equal(badFilter.status, 400);
    assert.equal((await badFilter.json()).ok, false);
    const postExport = await fetch(`${url}/history/export?key=${TOKEN}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(postExport.status, 405);

    for (const p of ['/history/nope/pdf', '/history/nope/receipt', '/history/nope/proof', '/history/nope']) {
      const res = await fetch(`${url}${p}?key=${TOKEN}`);
      assert.equal(res.status, 404, `${p} unknown entry`);
      assert.equal((await res.json()).ok, false);
    }
    const unknownRetry = await fetch(`${url}/history/nope/retry?key=${TOKEN}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(unknownRetry.status, 404);
    assert.equal((await unknownRetry.json()).ok, false);

    const postList = await fetch(`${url}/history?key=${TOKEN}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(postList.status, 405);
    const getRetry = await fetch(`${url}/history/nope/retry?key=${TOKEN}`);
    assert.equal(getRetry.status, 405);
  } finally {
    await closeUi(server);
  }
});

test('ui history: conversions are listed newest first with PDF/receipt/retry actions', { skip }, async () => {
  const { server, url } = await startUi();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-ui-history-'));
  const sourcePath = path.join(dir, 'report.html');
  fs.writeFileSync(
    sourcePath,
    '<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;font:16px sans-serif}.page-section{padding:24px}</style></head>' +
      '<body><main><section class="page-section"><h1>History file</h1><p>Local file conversion.</p></section></main></body></html>'
  );
  const post = async (p, body) => {
    const res = await fetch(`${url}${p}${p.includes('?') ? '&' : '?'}key=${TOKEN}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  try {
    const fileConv = await post('/convert', { path: sourcePath });
    assert.equal(fileConv.status, 200, JSON.stringify(fileConv.body));
    assert.equal(fileConv.body.ok, true, JSON.stringify(fileConv.body));
    const pastedConv = await post('/convert', {
      html: '<main><section class="page-section"><h1>History pasted</h1><p>Pasted conversion.</p></section></main>',
    });
    assert.equal(pastedConv.status, 200, JSON.stringify(pastedConv.body));
    assert.equal(pastedConv.body.ok, true, JSON.stringify(pastedConv.body));

    const listRes = await fetch(`${url}/history?key=${TOKEN}`);
    assert.equal(listRes.status, 200);
    const list = await listRes.json();
    assert.equal(list.ok, true);
    assert.equal(list.history.length, 2, JSON.stringify(list.history));
    assert.deepEqual(list.history.map((entry) => entry.source), ['pasted.html', 'report.html']);
    for (const entry of list.history) {
      assert.equal(entry.kind, 'single');
      assert.equal(entry.profile, 'web');
      assert.equal(entry.status, 'passed');
      assert.ok(Number.isInteger(entry.pages) && entry.pages >= 1);
      assert.ok(entry.bytes > 0);
      assert.ok(entry.createdAt && entry.finishedAt);
      assert.equal(entry.verification.ok, true);
      assert.match(entry.verification.summary, /Verification/);
      assert.match(entry.receiptId, /^rcpt_[0-9a-f]{24}$/);
      assert.match(entry.pdfUrl, /^\/history\/single-[0-9a-f]+\/pdf$/);
      assert.match(entry.receiptUrl, /^\/history\/single-[0-9a-f]+\/receipt$/);
      assert.match(entry.proofUrl, /^\/history\/single-[0-9a-f]+\/proof$/);
      assert.match(entry.retryUrl, /^\/history\/single-[0-9a-f]+\/retry$/);
      assert.equal(JSON.stringify(entry).includes(dir), false, 'history snapshots expose no server paths');
    }

    const pasted = list.history[0];

    // JSON export respects the active filter/search and has a deterministic filename/body.
    const exportPassed = await fetch(`${url}/history/export?filter=passed&q=&key=${TOKEN}`);
    assert.equal(exportPassed.status, 200);
    assert.match(exportPassed.headers.get('content-type'), /^application\/json/);
    assert.equal(exportPassed.headers.get('content-disposition'), 'attachment; filename="colophon-history.json"');
    const exportPassedText = await exportPassed.text();
    const exportPassedJson = JSON.parse(exportPassedText);
    assert.equal(exportPassedJson.ok, true);
    assert.equal(exportPassedJson.filter, 'passed');
    assert.equal(exportPassedJson.count, 2);
    assert.deepEqual(exportPassedJson.history.map((entry) => entry.id), list.history.map((entry) => entry.id));
    for (const entry of exportPassedJson.history) {
      for (const key of [
        'source',
        'profile',
        'status',
        'pages',
        'bytes',
        'createdAt',
        'finishedAt',
        'receiptId',
        'verification',
        'pdfUrl',
        'receiptUrl',
        'proofUrl',
        'retryUrl',
      ]) {
        assert.ok(Object.prototype.hasOwnProperty.call(entry, key), `exported entry includes ${key}`);
      }
      assert.ok(entry.verification.summary);
      assert.ok(entry.pdfUrl && entry.receiptUrl && entry.proofUrl);
    }
    const exportAgain = await (await fetch(`${url}/history/export?filter=passed&q=&key=${TOKEN}`)).text();
    assert.equal(exportAgain, exportPassedText, 'export is deterministic for the same view');
    const exportFailedEmpty = await (await fetch(`${url}/history/export?filter=failed&key=${TOKEN}`)).json();
    assert.equal(exportFailedEmpty.count, 0);
    assert.deepEqual(exportFailedEmpty.history, []);
    const exportSearch = await (await fetch(`${url}/history/export?filter=passed&q=REPORT&key=${TOKEN}`)).json();
    assert.equal(exportSearch.count, 1);
    assert.equal(exportSearch.history[0].source, 'report.html');
    assert.equal(exportSearch.query, 'REPORT');

    const pdfRes = await fetch(`${url}${pasted.pdfUrl}?key=${TOKEN}`);
    assert.equal(pdfRes.status, 200);
    assert.match(pdfRes.headers.get('content-type'), /application\/pdf/);
    const pdfBytes = Buffer.from(await pdfRes.arrayBuffer());
    assert.equal(pdfBytes.subarray(0, 5).toString(), '%PDF-');
    assert.equal(pdfBytes.length, pasted.bytes);

    const receiptRes = await fetch(`${url}${pasted.receiptUrl}?key=${TOKEN}`);
    assert.equal(receiptRes.status, 200);
    const receiptJson = await receiptRes.json();
    assert.equal(receiptJson.ok, true);
    assert.equal(receiptJson.receipt.schemaVersion, '1.0');
    assert.equal(receiptJson.receipt.status, 'passed');
    assert.equal(receiptJson.receipt.output.bytes, pasted.bytes);
    assert.equal(receiptJson.receipt.receiptId, pasted.receiptId);
    assert.equal(receiptJson.receipt.input.label, 'pasted.html');

    // Proof sheet: deterministic one-page PDF beside the receipt.
    const proofRes = await fetch(`${url}${pasted.proofUrl}?key=${TOKEN}`);
    assert.equal(proofRes.status, 200);
    assert.match(proofRes.headers.get('content-type'), /application\/pdf/);
    assert.match(proofRes.headers.get('content-disposition'), /inline; filename="single-[0-9a-f]+-proof\.pdf"/);
    const proofBytes = Buffer.from(await proofRes.arrayBuffer());
    assert.equal(proofBytes.subarray(0, 5).toString(), '%PDF-');
    const proofAgain = Buffer.from(
      await (await fetch(`${url}${pasted.proofUrl}?key=${TOKEN}`)).arrayBuffer()
    );
    assert.equal(Buffer.compare(proofAgain, proofBytes), 0, 'proof sheet is deterministic');
    const proofDoc = await PDFDocument.load(proofBytes);
    assert.equal(proofDoc.getPageCount(), 1, 'proof sheet is one page');

    const retried = await post(pasted.retryUrl, {});
    assert.equal(retried.status, 200, JSON.stringify(retried.body));
    assert.equal(retried.body.ok, true);
    assert.equal(retried.body.entry.id, pasted.id);
    assert.equal(retried.body.entry.status, 'passed');
    const afterRetry = await (await fetch(`${url}/history?key=${TOKEN}`)).json();
    assert.equal(afterRetry.history.length, 2, 'retrying updates an entry instead of duplicating it');

    // Remove the local source, then retry its history entry: the conversion
    // fails honestly, clears its stale artifacts and remains listed for retry.
    const fileEntry = afterRetry.history.find((entry) => entry.source === 'report.html');
    assert.ok(fileEntry);
    fs.rmSync(sourcePath, { force: true });
    const fileRetry = await post(fileEntry.retryUrl, {});
    assert.equal(fileRetry.status, 200, JSON.stringify(fileRetry.body));
    assert.equal(fileRetry.body.ok, true);
    assert.equal(fileRetry.body.entry.id, fileEntry.id);
    assert.equal(fileRetry.body.entry.status, 'failed');
    assert.match(fileRetry.body.entry.error, /not found|ENOENT/i);
    assert.equal(fileRetry.body.entry.pdfUrl, null);
    assert.equal(fileRetry.body.entry.receiptUrl, null);
    assert.equal(fileRetry.body.entry.proofUrl, null);
    assert.equal(fileRetry.body.entry.verification.ok, false);
    assert.equal((await fetch(`${url}${fileEntry.pdfUrl}?key=${TOKEN}`)).status, 404);
    assert.equal((await fetch(`${url}${fileEntry.receiptUrl}?key=${TOKEN}`)).status, 404);
    assert.equal((await fetch(`${url}${fileEntry.proofUrl}?key=${TOKEN}`)).status, 404);
    const finalList = await (await fetch(`${url}/history?key=${TOKEN}`)).json();
    assert.equal(finalList.history.length, 2);
    const failed = finalList.history.find((entry) => entry.id === fileEntry.id);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.pdfUrl, null);
    assert.equal(failed.receiptUrl, null);
    assert.equal(failed.proofUrl, null);
    assert.ok(failed.retryUrl);
    const failedExport = await (await fetch(`${url}/history/export?filter=failed&q=report&key=${TOKEN}`)).json();
    assert.equal(failedExport.count, 1);
    assert.equal(failedExport.history[0].id, fileEntry.id);
    assert.equal(failedExport.history[0].status, 'failed');
    assert.ok(failedExport.history[0].error);

    // Retry failed re-runs the failed single conversion once its source is back.
    fs.writeFileSync(
      sourcePath,
      '<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;font:16px sans-serif}.page-section{padding:24px}</style></head>' +
        '<body><main><section class="page-section"><h1>History file restored</h1><p>Back again.</p></section></main></body></html>'
    );
    const retryFailed = await post('/history/retry-failed', {});
    assert.equal(retryFailed.status, 200, JSON.stringify(retryFailed.body));
    assert.equal(retryFailed.body.ok, true);
    assert.ok(retryFailed.body.retried >= 1);
    const revived = (retryFailed.body.history || []).find((entry) => entry.id === fileEntry.id);
    assert.ok(revived, 'failed entry is updated in the returned history');
    assert.equal(revived.status, 'passed');
    assert.ok(revived.pdfUrl && revived.receiptUrl && revived.proofUrl);
    assert.equal((await fetch(`${url}${revived.proofUrl}?key=${TOKEN}`)).status, 200);

    // Clear history removes every session entry and its stored artifacts.
    const clearRes = await fetch(`${url}/history?key=${TOKEN}`, { method: 'DELETE' });
    assert.equal(clearRes.status, 200);
    const cleared = await clearRes.json();
    assert.equal(cleared.ok, true);
    assert.ok(cleared.cleared >= 2);
    assert.deepEqual(cleared.history, []);
    assert.deepEqual(await (await fetch(`${url}/history?key=${TOKEN}`)).json(), { ok: true, history: [] });
    assert.equal((await fetch(`${url}${revived.pdfUrl}?key=${TOKEN}`)).status, 404);
    assert.equal((await fetch(`${url}${revived.receiptUrl}?key=${TOKEN}`)).status, 404);
    assert.equal((await fetch(`${url}${revived.proofUrl}?key=${TOKEN}`)).status, 404);
    assert.equal((await fetch(`${url}${pasted.proofUrl}?key=${TOKEN}`)).status, 404);
    const clearedAgain = await (await fetch(`${url}/history?key=${TOKEN}`, { method: 'DELETE' })).json();
    assert.equal(clearedAgain.cleared, 0);
  } finally {
    await closeUi(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
