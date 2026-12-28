/**
 * inspector.test.mjs — the page-layout inspector and trace export.
 *
 * Pure tests pin the box geometry, tag/reading-order prediction, linked
 * findings, overlays, break decisions, and trace serialization. Browser-backed
 * tests prove the inspector rides the existing measurement path (convert,
 * preview, and the local UI) without adding a second layout engine; they skip
 * cleanly when Chromium is unavailable.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveGeometry, convert } from '../src/pipeline.js';
import {
  INSPECTOR_SCHEMA,
  INSPECTOR_TRACE_SCHEMA,
  INSPECTOR_VERSION,
  buildPageBoxes,
  predictedPdfTag,
  headingLevel,
  linkFindings,
  buildInspectorReport,
  buildLayoutTrace,
  formatLayoutTrace,
  traceFileName,
  writeLayoutTrace,
} from '../src/inspector.js';
import { buildPreviewReport, createPreviewServer, previewPage } from '../src/preview.js';
import { createUiServer } from '../src/ui/server.js';
import { findChromium } from '../src/browser.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'bin', 'colophon.js');
const skip = findChromium() ? false : 'Chromium not available';

function tmpdir(prefix = 'colophon-inspector-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('buildPageBoxes: page, margin bands and text area in CSS pixels', () => {
  const geo = resolveGeometry({});
  const boxes = buildPageBoxes(geo);
  assert.equal(boxes.units, 'px');
  assert.equal(boxes.dpi, 96);
  assert.deepEqual(boxes.page, { x: 0, y: 0, w: 794, h: 1122 });
  assert.deepEqual(boxes.margin, { top: 38.4, right: 48, bottom: 38.4, left: 48 });
  assert.equal(boxes.marginBoxes.left.x, 0);
  assert.equal(boxes.marginBoxes.left.w, 48);
  assert.equal(boxes.marginBoxes.top.h, 38.4);
  assert.equal(boxes.content.x, 48);
  assert.equal(boxes.content.y, 38.4);
  assert.deepEqual(Object.keys(boxes.marginBoxes).sort(), ['bottom', 'left', 'right', 'top']);
});

test('predictedPdfTag and headingLevel: source elements to expected structure tags', () => {
  assert.equal(predictedPdfTag('h1'), 'H1');
  assert.equal(predictedPdfTag('H3'), 'H3');
  assert.equal(predictedPdfTag('p'), 'P');
  assert.equal(predictedPdfTag('table'), 'Table');
  assert.equal(predictedPdfTag('img'), 'Figure');
  assert.equal(predictedPdfTag('math'), 'Formula');
  assert.equal(predictedPdfTag('aside'), 'Aside');
  assert.equal(predictedPdfTag('div', 'doc-footnote'), 'FENote');
  assert.equal(predictedPdfTag('div', 'doc-endnote'), 'FENote');
  assert.equal(predictedPdfTag('div'), null);
  assert.equal(headingLevel('h1'), 1);
  assert.equal(headingLevel('h6'), 6);
  assert.equal(headingLevel('p'), null);
});

test('buildInspectorReport: boxes, breaks, mapping, overlays, reading order and linked findings', () => {
  const geo = resolveGeometry({});
  const contentW = buildPageBoxes(geo).content.w;
  const page = {
    index: 1,
    sectionId: 'intro',
    title: 'Intro',
    fillRatio: 0.5,
    scaleApplied: 0.92,
    scaledFor: 'height',
    contentHeightPx: 960,
    usableHeightPx: 1045,
    blankTailPx: 85,
    underfilled: true,
    strandedHeading: true,
    keptTogether: true,
    shot: 'sheet-0.jpg',
  };
  const el = (over) => ({
    selector: over.selector,
    descriptor: over.descriptor || over.selector,
    tag: over.tag,
    id: over.id || null,
    role: over.role || null,
    className: over.className || '',
    depth: over.depth || 1,
    text: over.text || '',
    box: over.box,
    clipX: !!over.clipX,
    clipY: !!over.clipY,
    clipAmountX: over.clipAmountX || 0,
    clipAmountY: over.clipAmountY || 0,
    fixed: !!over.fixed,
    image: over.image || null,
  });
  const elements = [
    el({ selector: 'section#intro', tag: 'section', id: 'intro', text: 'Intro', box: { x: 0, y: 0, w: contentW, h: 1000 } }),
    el({ selector: 'section#intro > h1:nth-of-type(1)', tag: 'h1', text: 'Hello', depth: 2, box: { x: 0, y: 0, w: 400, h: 40 } }),
    el({ selector: 'section#intro > p:nth-of-type(1)', tag: 'p', text: 'Body copy', depth: 2, box: { x: 0, y: 50, w: 500, h: 100 } }),
    el({ selector: 'section#intro > table:nth-of-type(1)', tag: 'table', text: 'Wide table', depth: 2, box: { x: 20, y: 900, w: 760, h: 200 } }),
    el({ selector: 'section#intro > div#clip', descriptor: 'div#clip.box', tag: 'div', id: 'clip', className: 'box', depth: 2, text: 'Clipped', box: { x: 0, y: 500, w: 60, h: 20 }, clipX: true, clipAmountX: 140 }),
    el({ selector: 'section#intro > img:nth-of-type(1)', tag: 'img', text: '', depth: 2, box: { x: 0, y: 420, w: 50, h: 50 }, image: { src: 'missing.png', alt: 'missing', hasAlt: true, broken: true } }),
    el({ selector: 'div#bar.fixed', descriptor: 'div#bar.fixed', tag: 'div', id: 'bar', className: 'fixed', text: 'bar', box: { x: 0, y: 0, w: 100, h: 20 }, fixed: true }),
  ];
  const snapshot = { root: { width: contentW, height: 1000 }, total: elements.length, truncated: false, vhClamped: 1, elements, images: [] };
  const findings = [
    { rule: 'page-underfilled', severity: 'warning', message: 'page 1 is 50% full', page: 1, sectionId: 'intro' },
    { rule: 'broken-asset', severity: 'error', message: 'image missing.png never loaded', src: 'missing.png', page: 1 },
    { rule: 'fixed-position', severity: 'warning', message: '1 fixed element', elements: ['div#bar.fixed'] },
    { rule: 'print-css-in-source', severity: 'note', message: 'source has print CSS', mediaPrint: 1, pageRules: 0 },
  ];
  const inspector = buildInspectorReport({
    input: 'doc.html',
    layout: 'section',
    geometry: geo,
    pages: [page],
    snapshots: [snapshot],
    findings,
    quality: { pages: 1, meanFill: 0.5 },
    qualityLine: 'fill: mean 50%, min 50%',
  });

  assert.equal(inspector.schema, INSPECTOR_SCHEMA);
  assert.equal(inspector.version, INSPECTOR_VERSION);
  assert.equal(inspector.input, 'doc.html');
  assert.equal(inspector.sheet.w, 794);
  assert.equal(inspector.boxes.content.x, 48);
  const p = inspector.pages[0];
  assert.equal(p.index, 1);
  assert.equal(p.sectionId, 'intro');
  assert.equal(p.title, 'Intro');
  assert.equal(p.boxes.page.w, 794);
  assert.equal(p.boxes.margin.left, 48);
  assert.equal(p.boxes.content.y, 38.4);

  const breakTypes = p.breaks.map((b) => b.type);
  for (const need of ['section-start', 'scale-height', 'viewport-clamp', 'content-end', 'document-end', 'stranded-heading']) {
    assert.ok(breakTypes.includes(need), `breaks include ${need}: ${JSON.stringify(breakTypes)}`);
  }

  const h1 = p.elements.find((e) => e.tag === 'h1');
  assert.equal(h1.pdfTag, 'H1');
  assert.equal(h1.order, 2, 'section is order 1, h1 is order 2');
  assert.equal(h1.sheetBox.x, 75.92, 'scaled main content is centered in the text area');
  assert.equal(h1.sheetBox.y, 38.4);
  assert.equal(h1.sheetBox.w, 368);
  assert.equal(h1.sheetBox.h, 36.8);
  const table = p.elements.find((e) => e.tag === 'table');
  assert.equal(table.flags.overflowX, true);
  assert.equal(table.flags.overflowY, true);
  assert.ok(table.flags.amountX > 0);
  assert.ok(table.flags.amountY > 0);
  const img = p.elements.find((e) => e.tag === 'img');
  assert.equal(img.pdfTag, 'Figure');
  assert.equal(img.flags.brokenImage, true);

  assert.equal(p.readingOrder === undefined, true, 'reading order is top-level on the model');
  assert.deepEqual(inspector.readingOrder.map((r) => r.pdfTag), ['Sect', 'H1', 'P', 'Table', 'Figure']);
  assert.deepEqual(inspector.readingOrder.map((r) => r.order), [1, 2, 3, 4, 5]);
  assert.ok(inspector.sourceToPage.some((m) => m.selector === 'section#intro' && m.page === 1));

  const overflow = p.overlays.overflow;
  assert.equal(overflow.length, 1);
  assert.deepEqual(overflow[0].kinds, ['column', 'height']);
  assert.equal(overflow[0].selector, 'section#intro > table:nth-of-type(1)');
  const clip = p.overlays.clipping;
  const innerClip = clip.find((c) => c.selector === 'section#intro > div#clip');
  assert.ok(innerClip);
  assert.ok(innerClip.kinds.includes('internal'));
  assert.ok(innerClip.edges.includes('right'));
  assert.ok(clip.some((c) => c.selector === table.selector && c.kinds.includes('sheet-edge')));

  const linked = inspector.findings;
  assert.equal(linked.length, 4);
  const underfilled = linked.find((f) => f.rule === 'page-underfilled');
  assert.equal(underfilled.node.selector, 'section#intro');
  assert.equal(underfilled.node.page, 1);
  const broken = linked.find((f) => f.rule === 'broken-asset');
  assert.equal(broken.node.tag, 'img');
  assert.equal(broken.node.page, 1);
  const fixed = linked.find((f) => f.rule === 'fixed-position');
  assert.equal(fixed.node.selector, 'div#bar.fixed');
  const css = linked.find((f) => f.rule === 'print-css-in-source');
  assert.equal(css.node.selector, 'html');
  assert.equal(css.node.page, null);

  assert.equal(inspector.summary.pages, 1);
  assert.equal(inspector.summary.elements, elements.length);
  assert.equal(inspector.summary.readingOrder, 5);
  assert.equal(inspector.summary.overflow, 1);
  assert.equal(inspector.summary.clipping, clip.length);
  assert.equal(inspector.summary.findings, 4);
  assert.equal(inspector.summary.errors, 1);
  assert.equal(inspector.summary.warnings, 2);
  assert.equal(inspector.summary.notes, 1);
});

test('linkFindings: falls back to the document node and links multiple descriptors', () => {
  const pages = [{
    index: 1,
    elements: [
      { selector: 'section#a', tag: 'section', id: 'a', page: 1, descriptor: 'section#a', sheetBox: { x: 0, y: 0, w: 10, h: 10 }, text: '' },
      { selector: 'div#one', tag: 'div', id: 'one', page: 1, descriptor: 'div#one', sheetBox: { x: 0, y: 0, w: 5, h: 5 }, text: '' },
      { selector: 'div#two', tag: 'div', id: 'two', page: 1, descriptor: 'div#two', sheetBox: { x: 5, y: 0, w: 5, h: 5 }, text: '' },
    ],
  }];
  const linked = linkFindings([
    { rule: 'viewport-clamp', severity: 'warning', message: 'clamped', elements: ['div#one', 'div#two'] },
    { rule: 'no-pages', severity: 'error', message: 'none' },
  ], pages);
  assert.equal(linked[0].node.selector, 'div#one');
  assert.equal(linked[0].nodes.length, 2);
  assert.equal(linked[1].node.selector, 'html');
});

test('layout trace: build, format, write, and filename helper', () => {
  const geo = resolveGeometry({});
  const inspector = buildInspectorReport({
    input: 'brief.html',
    layout: 'section',
    geometry: geo,
    pages: [{ index: 1, sectionId: 'a', scaleApplied: 1, contentHeightPx: 100, usableHeightPx: 1045, blankTailPx: 0 }],
    snapshots: [null],
    findings: [],
  });
  const trace = buildLayoutTrace({ inspector, quality: { pages: 1 }, qualityLine: 'fill: mean 10%, min 10%' });
  assert.equal(trace.schema, INSPECTOR_TRACE_SCHEMA);
  assert.equal(trace.version, INSPECTOR_VERSION);
  assert.equal(trace.product.package, 'colophon-pdf');
  assert.equal(trace.input, 'brief.html');
  assert.equal(trace.pages.length, 1);
  assert.equal(trace.qualityLine, 'fill: mean 10%, min 10%');
  assert.equal(JSON.parse(formatLayoutTrace(trace)).schema, INSPECTOR_TRACE_SCHEMA);
  assert.equal(traceFileName('/tmp/report.html'), 'report.trace.json');

  const dir = tmpdir();
  try {
    const out = path.join(dir, 'nested', 'report.trace.json');
    const written = writeLayoutTrace({ inspector }, out);
    assert.equal(written.path, out);
    assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).schema, INSPECTOR_TRACE_SCHEMA);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('convert and preview expose the page inspector, overlays and linked findings', async (t) => {
  if (!findChromium()) return t.skip('Chromium not available');
  const dir = tmpdir();
  const src = path.join(dir, 'inspectable.html');
  const shotDir = path.join(dir, 'sheets');
  fs.mkdirSync(shotDir);
  fs.writeFileSync(src, `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Inspectable</title>
<style>body{font:16px Georgia,serif;margin:0}main{max-width:697px;margin:0 auto}.page-section{padding:12px}</style></head>
<body><main>
<section class="page-section" id="intro"><h1>Intro heading</h1><p>Body copy that is long enough to occupy a measured line in the clean template.</p></section>
<section class="page-section" id="wide"><table style="width:900px"><tr><th>H</th><td>wide cell</td></tr></table>
<div id="clip" style="width:60px;height:16px;overflow:hidden"><span style="display:inline-block;width:220px">clipped text</span></div>
<img src="missing-inspector.png" alt="missing"></section>
</main></body></html>`);
  try {
    const report = await buildPreviewReport({ input: src, shotDir });
    assert.equal(report.layout, 'section');
    assert.ok(report.inspector);
    assert.equal(report.inspector.schema, INSPECTOR_SCHEMA);
    assert.equal(report.inspector.pages.length, 2);
    assert.ok(report.inspector.readingOrder.some((r) => r.pdfTag === 'H1' && r.page === 1));
    const widePage = report.inspector.pages[1];
    assert.ok(widePage.overlays.overflow.some((o) => o.kinds.includes('column')));
    assert.ok(widePage.overlays.clipping.some((c) => c.selector.includes('#clip') && c.kinds.includes('internal')));
    const broken = report.findings.find((f) => f.rule === 'broken-asset');
    assert.ok(broken && broken.node && broken.node.tag === 'img', 'broken-asset finding is linked to the img node');
    assert.ok(report.findings.every((f) => f.node && typeof f.node.selector === 'string'));

    const converted = await convert(src, { out: path.join(dir, 'out.pdf'), verify: false, inspector: true });
    assert.ok(converted.inspector);
    assert.equal(converted.inspector.pages.length, 2);
    assert.ok(converted.inspector.readingOrder.some((r) => r.pdfTag === 'H1'));
    assert.ok(converted.inspector.pages[1].overlays.overflow.length >= 1);
    assert.equal(buildLayoutTrace(converted.inspector).schema, INSPECTOR_TRACE_SCHEMA);

    const tracePath = path.join(dir, 'preview.trace.json');
    const server = await createPreviewServer({ input: src, port: 0, tracePath });
    try {
      const res = await fetch(`${server.url}/trace`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type'), /application\/json/);
      const trace = await res.json();
      assert.equal(trace.schema, INSPECTOR_TRACE_SCHEMA);
      assert.equal(trace.pages.length, 2);
      assert.ok(trace.pages[0].boxes.marginBoxes.left);
      assert.ok(Array.isArray(trace.readingOrder));
      assert.equal(server.trace().schema, INSPECTOR_TRACE_SCHEMA);
      assert.equal(JSON.parse(fs.readFileSync(tracePath, 'utf8')).schema, INSPECTOR_TRACE_SCHEMA);
    } finally {
      await server.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('local UI serves the inspector and trace for a converted document', async (t) => {
  if (!findChromium()) return t.skip('Chromium not available');
  const token = 'inspector-test-token-0123456789';
  const server = createUiServer({ token });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const url = `http://127.0.0.1:${port}`;
  try {
    const page = await (await fetch(`${url}/?key=${token}`)).text();
    assert.match(page, /Page inspector/);
    assert.match(page, /Export trace/);
    assert.match(page, /\/trace\?key=/);
    assert.equal((await fetch(`${url}/inspector`)).status, 403);
    assert.equal((await fetch(`${url}/trace`)).status, 403);
    const before = await fetch(`${url}/inspector?key=${token}`);
    assert.equal(before.status, 404);
    const beforeTrace = await fetch(`${url}/trace?key=${token}`);
    assert.equal(beforeTrace.status, 404);
    const convertRes = await fetch(`${url}/convert?key=${token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ html: '<main><section class="page-section" id="a"><h1>UI heading</h1><p>UI body</p></section></main>' }),
    });
    const conv = await convertRes.json();
    assert.equal(conv.ok, true, JSON.stringify(conv));
    assert.equal(conv.inspector, true);
    const inspRes = await fetch(`${url}/inspector?key=${token}`);
    assert.equal(inspRes.status, 200);
    const insp = await inspRes.json();
    assert.equal(insp.ok, true);
    assert.equal(insp.inspector.schema, INSPECTOR_SCHEMA);
    assert.ok(insp.inspector.readingOrder.some((r) => r.pdfTag === 'H1'));
    const traceRes = await fetch(`${url}/trace?key=${token}`);
    assert.equal(traceRes.status, 200);
    const trace = await traceRes.json();
    assert.equal(trace.schema, INSPECTOR_TRACE_SCHEMA);
    assert.equal(trace.pages.length, 1);
  } finally {
    await new Promise((resolve) => {
      try { server.closeAllConnections?.(); } catch { /* already gone */ }
      server.close(() => resolve());
    });
  }
});

test('previewPage: carries the page inspector hooks and trace endpoint', () => {
  const page = previewPage({ title: 'preview — x.html' });
  for (const hook of [
    'Page inspector',
    'Export trace',
    '/trace',
    'margin-box',
    'page-box',
    'elbox',
    'order-badge',
    'Break decisions',
    'Tags &amp; reading order',
    'Source → page',
    'nodeInfo',
    'linked findings',
  ]) {
    assert.ok(page.includes(hook), `preview page must contain ${hook}`);
  }
  assert.doesNotMatch(page, /<script src=/, 'no external scripts');
});

test('CLI: preview --trace rejects a directory path before any browser launch', () => {
  const dir = tmpdir();
  const file = path.join(dir, 'doc.html');
  fs.writeFileSync(file, '<main><section><p>x</p></section></main>');
  try {
    const res = spawnSync(process.execPath, [CLI, 'preview', file, '--trace', dir], { cwd: dir, encoding: 'utf8' });
    assert.equal(res.status, 2);
    assert.match(res.stderr, /--trace expects a file path/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
