/**
 * bundle.test.mjs — capture bundles and deterministic replay.
 *
 * Pure tests cover format validation, integrity/tamper detection, engine
 * mismatch refusal and path helpers (no Chromium). Browser-backed round-trip
 * tests skip cleanly without Chromium; they prove a remote-asset capture
 * replays offline byte-for-byte and a local sibling image survives deletion
 * of the original source directory.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import {
  BUNDLE_FORMAT,
  BUNDLE_FORMAT_VERSION,
  stableStringify,
  computeBundleHash,
  defaultBundlePath,
  defaultReplayPath,
  validateBundle,
  loadBundle,
  assertEngineCompatible,
  bundle,
  replay,
} from '../src/bundle.js';
import { buildReceipt, sha256Hex } from '../src/receipt.js';
import { buildJsonReport } from '../src/report.js';
import { VERSION } from '../src/brand.js';
import { enginePin } from '../src/doctor.js';
import { findChromium } from '../src/browser.js';

const here = path.dirname(fileURLToPath(import.meta.url));

function tmpDir(label = 'bundle') {
  return fs.mkdtempSync(path.join(os.tmpdir(), `colophon-${label}-`));
}

function syntheticBundle(overrides = {}) {
  const html = '<!DOCTYPE html><html lang="en"><head><base href="file:///tmp/source.html"></head><body><main><section><p>synthetic</p></section></main></body></html>';
  const base = {
    format: BUNDLE_FORMAT,
    formatVersion: BUNDLE_FORMAT_VERSION,
    createdBy: { name: 'Colophon', package: 'colophon-pdf', version: VERSION },
    engine: { name: 'playwright-chromium', playwright: enginePin().installed || enginePin().pinned, chromiumVersion: null },
    source: {
      label: 'source.html',
      kind: 'file',
      baseUrl: 'file:///tmp/source.html',
      html,
      htmlSha256: sha256Hex(html),
      htmlBytes: Buffer.byteLength(html),
    },
    options: {},
    contentHash: '0123456789abcdef',
    assets: { requests: {} },
    expected: {
      pdfSha256: 'a'.repeat(64),
      pdfBytes: 100,
      pages: 1,
      receiptId: 'rcpt_' + 'b'.repeat(24),
      contentHash: '0123456789abcdef',
    },
  };
  const merged = { ...base, ...overrides };
  merged.bundleHash = computeBundleHash(merged);
  return merged;
}

test('bundle: stableStringify is key-order independent and computeBundleHash ignores bundleHash', () => {
  assert.equal(stableStringify({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } }), stableStringify({ a: { c: [3, { y: 2, z: 1 }], d: 2 }, b: 1 }));
  const b = syntheticBundle();
  const reordered = Object.fromEntries(Object.entries(b).reverse());
  assert.equal(computeBundleHash(reordered), b.bundleHash);
  const changed = { ...b, contentHash: 'fedcba9876543210' };
  assert.notEqual(computeBundleHash(changed), b.bundleHash);
});

test('bundle: validateBundle accepts a valid record and catches tampering', () => {
  const b = syntheticBundle();
  assert.deepEqual(validateBundle(b), { ok: true, errors: [] });

  const tampered = { ...b, source: { ...b.source, html: b.source.html + '<!-- modified -->' } };
  const check = validateBundle(tampered);
  assert.equal(check.ok, false);
  assert.match(check.errors.join(' '), /integrity hash mismatch/);

  const wrongFormat = syntheticBundle({ format: 'something-else' });
  assert.equal(validateBundle(wrongFormat).ok, false);

  const wrongVersion = syntheticBundle({ formatVersion: 2 });
  assert.match(validateBundle(wrongVersion).errors.join(' '), /formatVersion/);
});

test('bundle: loadBundle writes clear error codes for invalid/tampered files', () => {
  const dir = tmpDir('load');
  try {
    const goodPath = path.join(dir, 'good.colophon.json');
    fs.writeFileSync(goodPath, JSON.stringify(syntheticBundle()));
    assert.equal(loadBundle(goodPath).format, BUNDLE_FORMAT);

    const badPath = path.join(dir, 'bad.json');
    fs.writeFileSync(badPath, '{not json');
    assert.throws(() => loadBundle(badPath), (e) => e.code === 'BUNDLE_INVALID');

    const tamperedPath = path.join(dir, 'tampered.colophon.json');
    const t = syntheticBundle();
    t.options = { profile: 'archive' };
    fs.writeFileSync(tamperedPath, JSON.stringify(t));
    assert.throws(() => loadBundle(tamperedPath), (e) => e.code === 'BUNDLE_TAMPERED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bundle: engine mismatch is refused before rendering, and observed when allowed', async () => {
  const dir = tmpDir('engine');
  try {
    const current = assertEngineCompatible(syntheticBundle());
    assert.equal(current.compatible, true);

    const mismatch = syntheticBundle({ engine: { name: 'playwright-chromium', playwright: '0.0.1', chromiumVersion: null } });
    assert.throws(
      () => assertEngineCompatible(mismatch),
      (e) => e.code === 'ENGINE_MISMATCH' && /Playwright/.test(e.message)
    );
    // allowEngineMismatch changes refusal into a reportable incompatibility.
    assert.equal(assertEngineCompatible(mismatch, { allowEngineMismatch: true }).compatible, false);

    const p = path.join(dir, 'mismatch.colophon.json');
    fs.writeFileSync(p, JSON.stringify(mismatch));
    await assert.rejects(
      () => replay(p, { out: path.join(dir, 'out.pdf') }),
      (e) => e.code === 'ENGINE_MISMATCH'
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bundle: replay rejects a tampered bundle before converting', async () => {
  const dir = tmpDir('tamper-replay');
  try {
    const b = syntheticBundle();
    b.source.html += '<!-- tampered -->';
    const p = path.join(dir, 'tampered.colophon.json');
    fs.writeFileSync(p, JSON.stringify(b));
    await assert.rejects(
      () => replay(p, { out: path.join(dir, 'out.pdf') }),
      (e) => e.code === 'BUNDLE_TAMPERED' && /integrity hash/.test(e.message)
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bundle: path helpers default sensibly for files, URLs and replay', () => {  assert.equal(
    defaultBundlePath(path.resolve('/tmp/docs/brief.html'), path.resolve('/work')),
    path.resolve('/tmp/docs/brief.colophon.json')
  );
  assert.equal(
    defaultBundlePath('docs/brief.html', path.resolve('/work')),
    path.resolve('/work/docs/brief.colophon.json')
  );
  assert.equal(
    defaultBundlePath('https://example.com/a/report.html?x=1', path.resolve('/work')),
    path.resolve('/work/report.colophon.json')
  );
  assert.equal(
    defaultBundlePath('https://example.com/', path.resolve('/work')),
    path.resolve('/work/document.colophon.json')
  );
  assert.equal(defaultReplayPath(path.resolve('/tmp/doc.colophon.json')), path.resolve('/tmp/doc.colophon.pdf'));
  assert.equal(defaultReplayPath(path.resolve('/tmp/doc.bundle')), path.resolve('/tmp/doc.bundle.pdf'));
});

test('report: top-level ok includes bundle verification', () => {
  const report = buildJsonReport({
    verification: { ok: true },
    bundle: { ok: false, format: BUNDLE_FORMAT, matches: { pdf: false, bytes: false, pages: true, receipt: false } },
  }, { input: 'doc.html' });
  assert.equal(report.ok, false);
  assert.equal(report.bundle.ok, false);
});

/* --------------------------------------------------- browser-backed tests */

const hasChromium = !!findChromium();

function tinyPng() {
  // Use the repo's asset fixture as a real, small PNG with known bytes.
  return fs.readFileSync(path.join(here, 'fixtures', 'asset-logo.png'));
}

test('bundle + replay: remote CSS/image captured, server closed, offline replay matches PDF and receipt', { skip: hasChromium ? false : 'Chromium not available' }, async () => {
  const dir = tmpDir('http');
  const aDir = path.join(dir, 'a');
  const bDir = path.join(dir, 'b');
  fs.mkdirSync(aDir);
  fs.mkdirSync(bDir);
  const png = tinyPng();

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/doc.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Bundle HTTP Fixture</title>
<link rel="stylesheet" href="/style.css"></head><body><main>
<section class="page-section"><h2 id="stamp">Original</h2>
<script>document.getElementById('stamp').textContent = 'Captured heading';</script>
<p>remote asset bundle test</p>
<img src="${base}/logo.png" width="32" height="32" alt="logo">
</section>
<section class="page-section"><h2>Second page</h2><p>second section body</p></section>
</main></body></html>`);
      return;
    }
    if (u.pathname === '/style.css') {
      res.writeHead(200, { 'content-type': 'text/css; charset=utf-8' });
      res.end('body{margin:0;font-family:sans-serif}.page-section{color:#123456;padding:24px}');
      return;
    }
    if (u.pathname === '/logo.png') {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': png.length });
      res.end(png);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const url = `${base}/doc.html`;

  try {
    const bundlePath = path.join(dir, 'doc.colophon.json');
    const original = await bundle(url, {
      out: path.join(aDir, 'doc.pdf'),
      bundleOut: bundlePath,
      allowNet: ['127.0.0.1'],
    });

    const record = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
    assert.equal(record.format, BUNDLE_FORMAT);
    assert.equal(record.formatVersion, BUNDLE_FORMAT_VERSION);
    assert.match(record.bundleHash, /^[0-9a-f]{64}$/);
    assert.equal(record.source.kind, 'url');
    assert.equal(record.source.label, url);
    assert.ok(record.source.html.includes('Captured heading'), 'snapshot holds the post-script DOM');
    assert.ok(!/<script/i.test(record.source.html), 'snapshot strips scripts so replay cannot re-run them');
    assert.ok(record.source.html.includes(`<base href="${base}/doc.html">`), 'snapshot pins the original base URL');
    assert.ok(record.assets.requests[`${base}/style.css`], 'stylesheet captured');
    assert.ok(record.assets.requests[`${base}/logo.png`], 'image captured');
    assert.equal(record.options.out, undefined, 'output path is not a render option');
    assert.equal(record.options.bundleOut, undefined);
    assert.equal(record.options._capture, undefined);
    assert.equal(record.options.allowNet, undefined, 'network policy is not a replay option');
    assert.equal(record.options.executablePath, undefined);
    assert.equal(record.options.emailOut, undefined);
    assert.equal(record.expected.pages, 2);

    // Close the origin: replay must rely only on the captured responses.
    await new Promise((resolve) => server.close(resolve));
    server.closeAllConnections?.();

    const replayed = await replay(bundlePath, { out: path.join(bDir, 'doc.pdf') });
    assert.equal(replayed.bundle.ok, true, JSON.stringify(replayed.bundle, null, 2));
    assert.equal(replayed.bundle.engineMatch, true);
    assert.deepEqual(replayed.bundle.matches, { pdf: true, bytes: true, pages: true, receipt: true });

    const originalBytes = fs.readFileSync(original.master);
    const replayBytes = fs.readFileSync(replayed.master);
    assert.equal(Buffer.compare(originalBytes, replayBytes), 0, 'replay reproduces byte-identical PDF');
    assert.equal(sha256Hex(replayBytes), record.expected.pdfSha256);

    // Same output basename + same label + normalised verification paths => the
    // receipt JSON itself is reproduced, including the bundle block.
    const originalReceipt = buildReceipt(original, { input: url });
    const replayReceipt = buildReceipt(replayed, { input: url });
    assert.equal(replayReceipt.receiptId, originalReceipt.receiptId);
    assert.equal(replayReceipt.bundle.bundleHash, record.bundleHash);
    assert.equal(replayReceipt.bundle.ok, true);
    assert.deepEqual(replayReceipt, originalReceipt);

    // Tampering after capture is detected before any render begins.
    const tampered = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
    tampered.source.html += '<!-- tampered after capture -->';
    const tamperedPath = path.join(dir, 'tampered.colophon.json');
    fs.writeFileSync(tamperedPath, JSON.stringify(tampered));
    await assert.rejects(
      () => replay(tamperedPath, { out: path.join(bDir, 'tampered.pdf') }),
      (e) => e.code === 'BUNDLE_TAMPERED'
    );
  } finally {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bundle + replay: local sibling image is inlined and survives deleting the source files', { skip: hasChromium ? false : 'Chromium not available' }, async () => {
  const dir = tmpDir('local');
  const aDir = path.join(dir, 'a');
  const bDir = path.join(dir, 'b');
  fs.mkdirSync(aDir);
  fs.mkdirSync(bDir);
  const source = path.join(dir, 'source.html');
  const pixel = path.join(dir, 'pixel.png');
  fs.copyFileSync(path.join(here, 'fixtures', 'asset-logo.png'), pixel);
  fs.writeFileSync(source, `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Local Bundle</title>
<style>body{margin:0;font-family:sans-serif}.page-section{padding:20px;color:#222}</style></head><body><main>
<section class="page-section"><h2>Local page</h2><p>local sibling image is inlined</p><img src="pixel.png" width="40" height="40" alt="pixel"></section>
</main></body></html>`);

  const bundlePath = path.join(dir, 'local.colophon.json');
  try {
    const original = await bundle(source, { out: path.join(aDir, 'doc.pdf'), bundleOut: bundlePath });
    const record = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
    assert.ok(record.source.html.includes('data:image/png;base64,'), 'snapshot carries the inlined local image');
    assert.deepEqual(record.assets.requests, {}, 'no network response was needed for a local page');

    // The bundle is self-contained: remove the original HTML + sibling image.
    fs.rmSync(source);
    fs.rmSync(pixel);
    const replayed = await replay(bundlePath, { out: path.join(bDir, 'doc.pdf') });
    assert.equal(replayed.bundle.ok, true, JSON.stringify(replayed.bundle, null, 2));
    assert.equal(Buffer.compare(fs.readFileSync(original.master), fs.readFileSync(replayed.master)), 0);

    // A crafted bundle can recompute the unkeyed integrity hash. Replay must
    // still ignore non-render options: executablePath (arbitrary binary),
    // browser, emailOut (arbitrary write), split, and network policy.
    const attack = JSON.parse(JSON.stringify(record));
    const victim = path.join(dir, 'victim-email.pdf');
    attack.options = {
      ...attack.options,
      executablePath: path.join(dir, 'does-not-exist.exe'),
      browser: { not: 'a real browser' },
      email: true,
      emailOut: victim,
      split: true,
      offline: true,
      allowNet: ['*'],
      _allowEngineMismatch: true,
    };
    attack.bundleHash = computeBundleHash(attack);
    const attackPath = path.join(dir, 'attack.colophon.json');
    fs.writeFileSync(attackPath, JSON.stringify(attack));
    const attacked = await replay(attackPath, { out: path.join(bDir, 'attack.pdf') });
    assert.equal(attacked.bundle.ok, true, JSON.stringify(attacked.bundle, null, 2));
    assert.equal(fs.existsSync(victim), false, 'bundle emailOut must not write outside replay outputs');
    assert.equal(fs.existsSync(path.join(bDir, 'attack-email.pdf')), true, 'valid email option still renders to default path');
    assert.equal(
      fs.readdirSync(bDir).some((f) => /-p\d+\.pdf$/.test(f)),
      false,
      'bundle split must not create parts'
    );

    // Internal pin-bypass keys in the bundle are ignored unless the caller asks.
    const mismatch = JSON.parse(JSON.stringify(record));
    mismatch.engine = { ...mismatch.engine, chromiumVersion: 'not-this-chromium' };
    mismatch.options = { ...mismatch.options, _allowEngineMismatch: true };
    mismatch.bundleHash = computeBundleHash(mismatch);
    const mismatchPath = path.join(dir, 'mismatch.colophon.json');
    fs.writeFileSync(mismatchPath, JSON.stringify(mismatch));
    await assert.rejects(
      () => replay(mismatchPath, { out: path.join(bDir, 'mismatch.pdf') }),
      (e) => e.code === 'ENGINE_MISMATCH'
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bundle + replay: flow mode captures and replays byte-identically offline', { skip: hasChromium ? false : 'Chromium not available' }, async () => {
  const dir = tmpDir('flow');
  const aDir = path.join(dir, 'a');
  const bDir = path.join(dir, 'b');
  fs.mkdirSync(aDir);
  fs.mkdirSync(bDir);
  const source = path.join(dir, 'flow.html');
  fs.writeFileSync(source, `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Flow Bundle</title>
<style>body{margin:0;font-family:sans-serif;color:#222}p{line-height:1.5}</style></head><body><main>
<section><h2>First</h2><p>Flow mode prints one document and lets Chromium paginate it.</p><p>Replay must pass the captured response map into the flow print page too.</p></section>
<section><h2>Second</h2><p>Second section body for the flow bundle round-trip.</p></section>
</main></body></html>`);

  const bundlePath = path.join(dir, 'flow.colophon.json');
  try {
    const original = await bundle(source, {
      out: path.join(aDir, 'doc.pdf'),
      bundleOut: bundlePath,
      flow: true,
      pageNumbers: true,
    });
    const record = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
    assert.equal(record.options.flow, true);
    assert.equal(record.options.pageNumbers, true);
    assert.ok(record.expected.pages >= 1);

    fs.rmSync(source);
    const replayed = await replay(bundlePath, { out: path.join(bDir, 'doc.pdf') });
    assert.equal(replayed.bundle.ok, true, JSON.stringify(replayed.bundle, null, 2));
    assert.deepEqual(replayed.bundle.matches, { pdf: true, bytes: true, pages: true, receipt: true });
    assert.equal(Buffer.compare(fs.readFileSync(original.master), fs.readFileSync(replayed.master)), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
