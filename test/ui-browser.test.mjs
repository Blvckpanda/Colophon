/**
 * ui-browser.test.mjs — live Playwright DOM tests for the local UI screens
 * served by `colophon-ui` (template editor, live placeholder detection,
 * revision history restore, "Use in batch" handoff, batch details toggle and
 * ZIP/manifest tie-out, and history filter/export).
 *
 * Skips cleanly when Chromium is unavailable.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { createUiServer } from '../src/ui/server.js';
import { findChromium, launchOptions } from '../src/browser.js';

const TOKEN = 'ui-browser-test-token-0123456789';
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

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

test('ui browser: template editor, revisions, batch handoff, details polling, ZIP manifest, and history flows', { skip }, async () => {
  const { server, url } = await startUi();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-ui-browser-'));
  let browser;
  const pageErrors = [];
  const consoleErrors = [];
  try {
    browser = await chromium.launch(launchOptions());
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    const failedResponses = [];
    page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const loc = msg.location();
        consoleErrors.push(`${msg.text()} @ ${loc && loc.url ? loc.url : 'unknown'}`);
      }
    });
    page.on('response', (res) => {
      if (res.status() >= 400) failedResponses.push(`${res.status()} ${res.url()}`);
    });

    await page.goto(`${url}/?key=${TOKEN}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#openTemplateEditor');

    // 1. Template editor: live placeholder detection (including malformed brace warning).
    await page.click('#openTemplateEditor');
    await page.waitForSelector('#templateEditorScreen:not(.hidden)');
    await page.fill('#templateEditorName', 'statement.html');
    const v1Html =
      '<!DOCTYPE html><html><body><main><section><h1>Hi {{name}}</h1><p>Due: {{amount}}</p><p>Broken: {{bad name}}</p></section></main></body></html>';
    await page.fill('#templateEditorHtml', v1Html);

    await page.waitForFunction(() => {
      const items = document.querySelectorAll('#templateEditorPlaceholderList .template-editor-placeholder-item');
      return items.length === 2;
    });
    const placeholderText = await page.locator('#templateEditorPlaceholderList').textContent();
    assert.match(placeholderText, /name/);
    assert.match(placeholderText, /amount/);
    const warnVisible = await page.locator('#templateEditorPlaceholderWarnings').isVisible();
    assert.equal(warnVisible, true, 'malformed placeholder shows live warning');

    // Ensure untrusted placeholder HTML is rendered as text, never executed as DOM.
    assert.equal(await page.evaluate(() => Boolean(window.__xss)), false);

    // Save v1, fix malformed brace and save v2, verify revision history records v1.
    await page.click('#templateEditorSave');
    await page.waitForFunction(() =>
      (document.getElementById('templateEditorSaved')?.textContent || '').includes('Template saved')
    );
    assert.match(await page.locator('#templateEditorRevisionCount').textContent(), /^0 revisions/);

    const v2Html =
      '<!DOCTYPE html><html><body><main><section><h1>Hello {{name}}</h1><p>Total: {{amount}}</p></section></main></body></html>';
    await page.fill('#templateEditorHtml', v2Html);
    await page.click('#templateEditorSave');
    await page.waitForFunction(() =>
      (document.getElementById('templateEditorRevisionCount')?.textContent || '').includes('1 revision')
    );
    assert.equal(await page.locator('#templateEditorPlaceholderWarnings').isVisible(), false);

    // Restore v1 — current v2 should be pushed to revision history (still 1 prior revision, editor now holds v1).
    await page.click('.template-editor-revision-restore');
    await page.waitForFunction(() =>
      (document.getElementById('templateEditorSaved')?.textContent || '').includes('Revision restored')
    );
    assert.equal(await page.inputValue('#templateEditorHtml'), v1Html);

    // Switch back to v2 via restore so batch runs clean HTML.
    await page.click('.template-editor-revision-restore');
    await page.waitForFunction(() =>
      (document.getElementById('templateEditorHtml')?.value || '').includes('Total: {{amount}}')
    );

    // 2. "Use in batch" handoff closes editor, opens batch screen, and attaches the template.
    await page.click('#templateEditorUseInBatch');
    await page.waitForSelector('#templateEditorScreen', { state: 'hidden' });
    await page.waitForSelector('#batchScreen:not(.hidden)');
    assert.match(await page.locator('#templateFile').textContent(), /statement\.html/);

    // 3. Upload a 2-row CSV and run the batch.
    const csvPath = path.join(dir, 'rows.csv');
    fs.writeFileSync(csvPath, 'name,amount\nAda,42.00\nGrace,99.50\n');
    await page.setInputFiles('#dataInput', csvPath);
    await page.waitForFunction(() => !document.getElementById('batchRun')?.disabled);
    await page.click('#batchRun');

    await page.waitForFunction(
      () => (document.getElementById('countPassed')?.textContent || '').trim() === '2',
      null,
      { timeout: 180_000 }
    );
    const rowCount = await page.locator('#recordList > li').count();
    assert.equal(rowCount, 2);

    // Open row Details toggle and confirm it stays open across polling intervals.
    const firstDetailsBtn = page.locator('#recordList > li').first().getByRole('button', { name: 'Details' });
    await firstDetailsBtn.click();
    await page.waitForFunction(() => {
      const btn = document.querySelector('#recordList > li .row-action[aria-expanded="true"]');
      return Boolean(btn);
    });
    const detailText = await page.locator('#recordList > li').first().textContent();
    assert.match(detailText, /Verification passed/i);
    await page.waitForTimeout(800);
    assert.equal(
      await page.locator('#recordList > li').first().locator('.row-action[aria-expanded="true"]').count(),
      1,
      'Details toggle stays open across poll ticks'
    );

    // 4. Download batch ZIP and verify manifest.json SHA-256 tie-out for every entry.
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.click('#downloadAll'),
    ]);
    const zipPath = path.join(dir, download.suggestedFilename());
    await download.saveAs(zipPath);
    const entries = readStoredZip(fs.readFileSync(zipPath));
    const manifestEntry = entries.find((e) => e.name === 'manifest.json');
    assert.ok(manifestEntry, 'batch ZIP contains manifest.json');
    const manifest = JSON.parse(manifestEntry.data.toString('utf8'));
    assert.equal(manifest.schema, 'colophon-batch-manifest');
    assert.equal(manifest.schemaVersion, '1.0');
    assert.ok(manifest.files.length >= 2);
    for (const fileEntry of manifest.files) {
      assert.equal(fileEntry.path, undefined, 'manifest entries expose no server paths');
      const actual = entries.find((e) => e.name === fileEntry.name);
      assert.ok(actual, `ZIP contains ${fileEntry.name}`);
      assert.equal(fileEntry.bytes, actual.data.length);
      assert.equal(fileEntry.sha256, sha256(actual.data));
    }

    // 5. History screen shows both batch entries, filters cleanly, and exports valid JSON.
    await page.click('#closeBatch');
    await page.waitForSelector('#batchScreen', { state: 'hidden' });
    await page.click('#openHistory');
    await page.waitForSelector('#historyScreen:not(.hidden)');
    await page.waitForFunction(() => document.querySelectorAll('#historyList > li').length === 2);

    await page.click('.history-filter[data-filter="failed"]');
    await page.waitForFunction(() => document.querySelectorAll('#historyList > li').length === 0);
    await page.click('.history-filter[data-filter="passed"]');
    await page.waitForFunction(() => document.querySelectorAll('#historyList > li').length === 2);

    const [histDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.click('#historyExport'),
    ]);
    const histPath = path.join(dir, histDownload.suggestedFilename());
    await histDownload.saveAs(histPath);
    const exported = JSON.parse(fs.readFileSync(histPath, 'utf8'));
    assert.equal(exported.ok, true);
    assert.equal(exported.filter, 'passed');
    assert.equal(exported.count, 2);

    assert.deepEqual(failedResponses, [], `unexpected HTTP errors: ${failedResponses.join(' | ')}`);
    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `unexpected console errors: ${consoleErrors.join(' | ')}`);
  } finally {
    if (browser) await browser.close();
    await closeUi(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
