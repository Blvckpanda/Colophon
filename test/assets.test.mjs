/**
 * assets.test.mjs — local sibling images survive the request gate.
 *
 * Plan v0.8 W1 finding: the gate blocks `file://` reads BY DESIGN, so a
 * sibling `<img>` printed as blank space and lint reported `broken-asset`
 * for a file visibly sitting on disk. The fix inlines the file as a data URI
 * from Node; nothing is unblocked. These tests pin both directions:
 * a real sibling is inlined and painted, a missing one stays broken.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { convert } from '../src/pipeline.js';
import { findChromium } from '../src/browser.js';
import { analyzeFlowPdf } from '../src/flow.js';
import { resolveGeometry } from '../src/pipeline.js';
import { resolveLocalAssets, resolveLocalStylesheets } from '../src/assets.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'tympan-assets-'));
const fixture = (name) => path.join(FIXTURES, name);
const out = (name) => path.join(OUT, name);

test('a local sibling image is inlined and really painted into the PDF', async (t) => {
  if (!findChromium()) return t.skip('Chromium not available');
  const r = await convert(fixture('asset-sibling.html'), { out: out('sibling.pdf'), flow: true });
  // gate blocked it during load, then Node inlined it before detection ran
  assert.ok(r.assetInlining.inlined === 1, `expected 1 inlined asset, got ${r.assetInlining.inlined}`);
  assert.equal(r.assetInlining.urls.length, 1);
  assert.ok(/file:/.test(r.assetInlining.urls[0]), 'the inlined URL is the page-local file URL');
  assert.ok(r.assetInlining.bytes > 0);
  // the audit is honest after the fix: nothing failed in the printed layout
  assert.deepEqual(r.audit.brokenImages, []);
  const deep = r.audit.brokenImages.filter((b) => (b.src || '').includes('asset-logo.png'));
  assert.equal(deep.length, 0, 'asset-logo.png is no longer reported broken');
  // the pixels are in the file: flow mode measures image paint ops from the PDF
  const analysis = await analyzeFlowPdf(r.master, resolveGeometry());
  const withImages = analysis.pages.filter((p) => p.imageOps > 0);
  assert.ok(withImages.length > 0, 'the data URI image made it into the printed bytes');
});

test('section mode gets the same fix (data URI carries through the section HTML)', async (t) => {
  if (!findChromium()) return t.skip('Chromium not available');
  const r = await convert(fixture('asset-sibling.html'), { out: out('sibling-section.pdf') });
  assert.equal(r.layout, 'section');
  assert.equal(r.assetInlining.inlined, 1);
  assert.deepEqual(r.audit.brokenImages, []);
});

test('a missing sibling stays broken and is reported, not silently absorbed', () => {
  const { map, inlined, skipped } = resolveLocalAssets([
    pathToFileURL(fixture('nope.png')).href,
  ], { baseDir: FIXTURES });
  assert.deepEqual(map, {});
  assert.equal(inlined.length, 0);
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].reason, 'file does not exist');
});

test('resolveLocalAssets bounds: unknown extension, oversized, directory', () => {
  const htmlUrl = pathToFileURL(fixture('asset-sibling.html')).href;
  const logoUrl = pathToFileURL(fixture('asset-logo.png')).href;
  // the HTML file itself: real, readable, but not an image
  const a = resolveLocalAssets([htmlUrl, logoUrl], { baseDir: FIXTURES });
  assert.equal(a.inlined.length, 1, 'only the image is inlined');
  const s = a.skipped.find((x) => x.url === htmlUrl);
  assert.equal(s.reason, '.html is not a known image type');
  // oversized: the cap is injectable
  const c = resolveLocalAssets([logoUrl], { baseDir: FIXTURES, maxBytes: 0, stat: () => ({ isFile: () => true, size: 1 }) });
  assert.equal(c.inlined.length, 0);
  assert.equal(c.skipped[0].reason.includes('larger than'), true);
  // a directory is not an asset
  const d = resolveLocalAssets([pathToFileURL(FIXTURES).href + '/'], { baseDir: FIXTURES, stat: () => ({ isFile: () => false, size: 8 }) });
  assert.equal(d.inlined.length, 0);
  assert.equal(d.skipped[0].reason, 'not a regular file');
});

test('resolveLocalAssets refuses outside paths, symlink escapes and missing source directory', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tympan-assets-base-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'tympan-assets-out-'));
  try {
    const secret = path.join(outside, 'secret.png');
    fs.copyFileSync(fixture('asset-logo.png'), secret);
    const escaped = resolveLocalAssets([pathToFileURL(secret).href], { baseDir: base });
    assert.equal(escaped.inlined.length, 0);
    assert.match(escaped.skipped[0].reason, /outside the source document directory/);

    const link = path.join(base, 'link.png');
    let linked = false;
    try {
      fs.symlinkSync(secret, link);
      linked = true;
    } catch {
      // Windows without symlink privilege cannot create the link; the direct
      // outside-path case above still exercises the boundary.
    }
    if (linked) {
      const viaLink = resolveLocalAssets([pathToFileURL(link).href], { baseDir: base });
      assert.equal(viaLink.inlined.length, 0, 'symlink escape must not be inlined');
      assert.match(viaLink.skipped[0].reason, /outside the source document directory/);
    }

    const noBase = resolveLocalAssets([pathToFileURL(fixture('asset-logo.png')).href]);
    assert.equal(noBase.inlined.length, 0);
    assert.match(noBase.skipped[0].reason, /no source directory/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('resolveLocalStylesheets enforces bounds and inlines local sibling url() assets', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-css-base-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-css-out-'));
  try {
    const imgPath = path.join(base, 'bg.png');
    fs.copyFileSync(fixture('asset-logo.png'), imgPath);
    const outsideImg = path.join(outside, 'secret.png');
    fs.copyFileSync(fixture('asset-logo.png'), outsideImg);
    const cssPath = path.join(base, 'site.css');
    fs.writeFileSync(
      cssPath,
      'body { background-image: url("./bg.png"); } .esc { background: url("../' +
        path.basename(outside) +
        '/secret.png"); } .ext { background: url("https://example.com/a.png"); }'
    );
    const outsideCss = path.join(outside, 'outside.css');
    fs.writeFileSync(outsideCss, 'body { color: red; }');
    const htmlPath = path.join(base, 'not-css.html');
    fs.writeFileSync(htmlPath, '<p>x</p>');

    const ok = resolveLocalStylesheets([pathToFileURL(cssPath).href], { baseDir: base });
    assert.equal(ok.inlined.length, 1);
    assert.match(ok.map[pathToFileURL(cssPath).href], /url\("\s*data:image\/png;base64,/);
    assert.match(ok.map[pathToFileURL(cssPath).href], /secret\.png/);
    assert.match(ok.map[pathToFileURL(cssPath).href], /https:\/\/example\.com\/a\.png/);

    const missing = resolveLocalStylesheets([pathToFileURL(path.join(base, 'gone.css')).href], { baseDir: base });
    assert.equal(missing.inlined.length, 0);
    assert.equal(missing.skipped[0].reason, 'file does not exist');

    const badExt = resolveLocalStylesheets([pathToFileURL(htmlPath).href], { baseDir: base });
    assert.equal(badExt.inlined.length, 0);
    assert.match(badExt.skipped[0].reason, /not a \.css stylesheet/);

    const escaped = resolveLocalStylesheets([pathToFileURL(outsideCss).href], { baseDir: base });
    assert.equal(escaped.inlined.length, 0);
    assert.match(escaped.skipped[0].reason, /outside the source document directory/);

    const link = path.join(base, 'link.css');
    let linked = false;
    try {
      fs.symlinkSync(outsideCss, link);
      linked = true;
    } catch {
      // Windows without symlink privilege cannot create the link.
    }
    if (linked) {
      const viaLink = resolveLocalStylesheets([pathToFileURL(link).href], { baseDir: base });
      assert.equal(viaLink.inlined.length, 0);
      assert.match(viaLink.skipped[0].reason, /outside the source document directory/);
    }

    const noBase = resolveLocalStylesheets([pathToFileURL(cssPath).href]);
    assert.equal(noBase.inlined.length, 0);
    assert.match(noBase.skipped[0].reason, /no source directory/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('local sibling stylesheet and image both apply cleanly while missing stylesheet fails loudly', async (t) => {
  if (!findChromium()) return t.skip('Chromium not available');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-rel-assets-'));
  try {
    fs.copyFileSync(fixture('asset-logo.png'), path.join(dir, 'asset-logo.png'));
    fs.writeFileSync(path.join(dir, 'style.css'), 'body { background: #123456; color: #ffffff; }');
    const okHtml = path.join(dir, 'ok.html');
    fs.writeFileSync(
      okHtml,
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="./style.css"></head>' +
        '<body><main><h1>Styled</h1><img src="./asset-logo.png" alt="Logo" width="24" height="24"></main></body></html>'
    );
    const okRes = await convert(okHtml, { out: path.join(dir, 'ok.pdf') });
    assert.equal(okRes.verification.ok, true);
    assert.equal(okRes.verification.assets ?? null, null);
    assert.equal(okRes.audit.printCss.unreadableSheets, 0);
    assert.equal(okRes.background, 'rgb(18, 52, 86)');
    assert.equal(okRes.assetInlining.inlined, 2);

    const badHtml = path.join(dir, 'bad.html');
    fs.writeFileSync(
      badHtml,
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="./missing.css"></head>' +
        '<body><main><h1>Missing</h1></main></body></html>'
    );
    const badRes = await convert(badHtml, { out: path.join(dir, 'bad.pdf') });
    assert.equal(badRes.verification.ok, false);
    assert.ok(badRes.verification.assets.missing.some((m) => m.type === 'stylesheet' && m.url === 'missing.css'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
