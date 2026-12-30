/**
 * preview.js — `colophon preview`: see where the cut will fall, before converting.
 *
 * Printing is the only way to be CERTAIN about a page break (the printer closes
 * its loop by counting the pages Chromium actually produced). Everything else
 * about a sheet is known earlier, from the DOM — and that is what this shows:
 * one paper-sized sheet per detected section, carrying the section's own
 * rendering, the text area drawn to scale, the shrink factor, and how much of
 * the sheet the content will occupy.
 *
 * The measurement is not a second implementation: it runs the printer's own
 * template, its own waits and its own `measureBlockInPage`, then judges the
 * numbers with `metrics.js` and rules over them with `lint.js`. A preview that
 * measured differently from the converter would be a preview that lies.
 *
 * Zero dependencies: a local HTTP server from `node:http`, one page of vanilla
 * JS, and Server-Sent Events for live reload. It binds to 127.0.0.1 only.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { launchOptions } from './browser.js';
import { loadAndExtract, measureSections, resolveGeometry } from './pipeline.js';
import { createFilteringProxy } from './security.js';
import { withPrelude } from './detect.js';
import { mergeFooter } from './email.js';
import { judgePage, summarizeQuality, formatQualityLine } from './metrics.js';
import { lintDocument, summarizeLint } from './lint.js';
import {
  buildInspectorReport,
  buildLayoutTrace,
  formatLayoutTrace,
  writeLayoutTrace,
  traceFileName,
} from './inspector.js';

/** Default preview port (overridable with --port; 0 picks a free one). */
export const PREVIEW_DEFAULT_PORT = 4319;

/** A4 at 96dpi — the sheet the overlay is drawn on, in CSS pixels. */
export function sheetSizePx(geo) {
  return { w: Math.round(geo.W_IN * 96), h: Math.round(geo.H_IN * 96) };
}

/**
 * Build the preview report for one document.
 *
 * Shares the conversion path up to (but not including) printing, so what it
 * reports is what the converter will do: same template, same sections, same
 * prelude/footer merge, same measurements.
 *
 * @param {object} options { input, browser, shotDir, ...convert options }
 * @returns {Promise<object>} JSON-serializable report for the preview page
 */
export async function buildPreviewReport(options) {
  const { input, browser: given, shotDir, ...rest } = options;
  const geo = resolveGeometry(rest);
  if (!fs.existsSync(input)) throw new Error(`Input not found: ${input}`);
  let localAssetRoot = null;
  try {
    localAssetRoot = path.dirname(fs.realpathSync(input));
  } catch {
    localAssetRoot = path.dirname(path.resolve(input));
  }
  const owned = given ? null : await chromium.launch(launchOptions(rest));
  const browser = given || owned;
  const proxy = await createFilteringProxy({
    offline: !!rest.offline,
    allowNet: rest.allowNet,
  });
  try {
    const shell = await loadAndExtract(browser, input, rest.selector, {
      loadW: geo.loadW,
      columnW: geo.columnW,
      background: rest.background,
      contentMaxWidth: rest.contentWidth ?? rest.contentMaxWidth,
      waitFor: rest.waitFor,
      waitTimeout: rest.waitTimeout,
      offline: rest.offline,
      allowNet: rest.allowNet,
      localAssetRoot,
      _proxy: proxy,
    });
    const sections = withPrelude(
      mergeFooter(shell.detection.sections, shell.footerHtml),
      shell.detection.strategy === 'whole-document' ? null : shell.prelude
    );
    const limited = rest.teaser ? sections.slice(0, rest.teaser) : sections;
    const measured = await measureSections(browser, shell.templateHtml, limited, geo, {
      shotDir,
      collectInspector: true,
      offline: rest.offline,
      allowNet: rest.allowNet,
      _proxy: proxy,
    });
    const pages = measured.map((p, i) => ({
      ...judgePage({
        index: i + 1,
        sectionId: p.id,
        contentHeightPx: p.contentHeightPx,
        usableHeightPx: p.usableHeightPx,
        scaleApplied: p.scaleUsed,
        widthScale: p.widthScaleUsed,
        lastBlockKind: p.lastBlockKind,
        keptTogether: true, // section layout cannot split a block
      }),
      title: p.title,
      heightPx: p.heightPx,
      shot: p.shot ? path.basename(p.shot) : null,
    }));
    const quality = summarizeQuality(pages, { targetFill: rest.targetFill });
    const audit = {
      ...shell.audit,
      brokenImages: measured.flatMap((p, i) => (p.brokenImages || []).map((b) => ({ ...b, page: i + 1 }))),
    };
    const lint = lintDocument({
      input,
      pages,
      quality,
      geometry: geo,
      layoutWidthPx: shell.contentMaxWidth,
      requestedLayoutWidthPx: shell.contentWidthRequested,
      audit,
      targetFill: rest.targetFill,
    });
    const inspector = buildInspectorReport({
      input,
      layout: 'section',
      geometry: geo,
      pages,
      snapshots: measured.map((p, i) => (p.inspector ? {
        ...p.inspector,
        sectionId: pages[i]?.sectionId ?? null,
        title: measured[i]?.title ?? null,
        vhClamped: p.vhClamped ?? 0,
      } : null)),
      findings: lint.findings,
      quality,
      qualityLine: formatQualityLine(quality),
    });
    return {
      input,
      layout: 'section',
      strategy: shell.detection.strategy,
      confidence: shell.detection.confidence,
      background: shell.background,
      contentMaxWidth: shell.contentMaxWidth,
      geometry: geo,
      sheet: sheetSizePx(geo),
      quality,
      qualityLine: formatQualityLine(quality),
      pages,
      findings: inspector.findings,
      summary: summarizeLint([lint]),
      inspector,
      generatedAt: new Date().toISOString(),
    };
  } finally {
    await proxy.close();
    if (owned) await browser.close();
  }
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * The preview page: vanilla JS, no build step, no dependency.
 * Pure string builder so the shape is testable without a server.
 * @param {object} [opts] { title }
 * @returns {string} HTML
 */
export function previewPage(opts = {}) {
  const title = escapeHtml(opts.title || 'colophon preview');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>
  :root { color-scheme: light dark; --line: #8884; --ink: #111; --paper: #fff; }
  @media (prefers-color-scheme: dark) { :root { --ink: #eee; --paper: #1b1b1f; } }
  * { box-sizing: border-box; }
  body { margin: 0; font: 13px/1.5 system-ui, sans-serif; color: var(--ink); display: flex; }
  #side { width: 360px; height: 100vh; overflow-y: auto; padding: 16px; border-right: 1px solid var(--line); position: sticky; top: 0; }
  #stage { flex: 1; padding: 24px; display: flex; flex-direction: column; align-items: center; gap: 24px; background: #6661; }
  h1 { font-size: 15px; margin: 0 0 4px; }
  h2 { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: #888; margin: 18px 0 6px; }
  .path { font-family: ui-monospace, monospace; font-size: 11px; word-break: break-all; color: #888; margin-bottom: 12px; }
  .slot { position: relative; flex: none; }
  .sheet { position: absolute; top: 0; left: 0; transform-origin: top left; background: var(--paper); box-shadow: 0 2px 12px #0003; overflow: hidden; }
  .sheet img { display: block; position: absolute; }
  .sheet-placeholder { position: absolute; border: 1px dashed #8886; display: flex; align-items: center; justify-content: center; color: #888; font-size: 12px; }
  .sheet .usable { position: absolute; border: 1px dashed #dc2626aa; pointer-events: none; }
  .sheet .page-box { position: absolute; border: 1px solid #2563eb88; pointer-events: none; }
  .sheet .margin-box { position: absolute; background: #f59e0b18; border: 1px dashed #d9770677; pointer-events: none; }
  .sheet .break { position: absolute; left: 0; right: 0; border-top: 2px solid #dc2626; pointer-events: none; }
  .sheet .break-note { position: absolute; left: 6px; font: 10px/1.35 ui-monospace, monospace; color: #991b1b; background: #ffffffd9; padding: 1px 4px; border-radius: 2px; max-width: 78%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; pointer-events: none; }
  .sheet .tag { position: absolute; right: 6px; font: 11px/1.4 ui-monospace, monospace; background: #000000cc; color: #fff; padding: 2px 6px; border-radius: 3px; pointer-events: none; }
  .sheet .no { top: 6px; left: 6px; }
  .sheet .fill { top: 6px; right: 6px; }
  .sheet .stranded { bottom: 6px; left: 6px; background: #b45309ee; }
  .sheet .off { display: none; }
  .sheet .overlay { position: absolute; pointer-events: auto; cursor: pointer; display: none; }
  .sheet .overlay.overflow { border: 2px solid #d97706; background: #d9770622; }
  .sheet .overlay.clipping { border: 2px dashed #dc2626; background: #dc262622; }
  .sheet .elbox { position: absolute; border: 1px solid #0ea5e966; background: #0ea5e911; pointer-events: auto; cursor: pointer; display: none; }
  .sheet .elbox.selected { display: block; border-color: #2563eb; background: #2563eb33; box-shadow: 0 0 0 2px #2563eb55; }
  .sheet .order-badge { position: absolute; font: 9px/1 ui-monospace, monospace; background: #1d4ed8dd; color: #fff; padding: 1px 3px; border-radius: 2px; pointer-events: auto; cursor: pointer; display: none; }
  .sheet .order-badge.selected { display: block; background: #111; }
  .sheet .finding-mark { position: absolute; border: 2px solid #dc2626; background: #dc262622; pointer-events: none; display: none; }
  .sheet .finding-mark.show { display: block; }
  .sheet .page-box, .sheet .margin-box { display: none; }
  body.layer-boxes .sheet .page-box, body.layer-boxes .sheet .margin-box { display: block; }
  body.layer-elements .sheet .elbox { display: block; }
  body.layer-overflow .sheet .overlay { display: block; }
  body.layer-order .sheet .order-badge { display: block; }
  body.no-overlay .sheet .usable, body.no-overlay .sheet .break, body.no-overlay .sheet .break-note,
  body.no-overlay .sheet .page-box, body.no-overlay .sheet .margin-box, body.no-overlay .sheet .elbox,
  body.no-overlay .sheet .overlay, body.no-overlay .sheet .order-badge, body.no-overlay .sheet .finding-mark { display: none; }
  .finding { border-left: 3px solid #888; padding: 2px 0 2px 8px; margin: 8px 0; font-size: 12px; cursor: pointer; }
  .finding.active { outline: 1px solid #2563eb88; background: #2563eb14; }
  .finding.error { border-color: #dc2626; }
  .finding.warning { border-color: #d97706; }
  .finding.note { border-color: #2563eb; }
  .finding code { font-size: 11px; color: #888; }
  .finding .node-link { color: #2563eb; font-family: ui-monospace, monospace; font-size: 10px; margin-top: 2px; word-break: break-all; }
  dl { display: grid; grid-template-columns: auto 1fr; gap: 2px 10px; margin: 12px 0; font-size: 12px; }
  dt { color: #888; }
  dd { margin: 0; }
  button, a.button { font: inherit; padding: 6px 10px; cursor: pointer; border: 1px solid #8886; background: #8881; color: inherit; border-radius: 4px; text-decoration: none; display: inline-block; }
  .inspector-controls { border: 1px solid var(--line); border-radius: 6px; padding: 8px 10px; font-size: 12px; }
  .inspector-controls strong { display: block; margin-bottom: 4px; }
  .inspector-controls label { display: block; cursor: pointer; }
  .node-info { margin-top: 10px; padding: 8px; border: 1px solid var(--line); border-radius: 4px; font-family: ui-monospace, monospace; font-size: 11px; white-space: pre-wrap; word-break: break-word; min-height: 42px; }
  .list { max-height: 260px; overflow-y: auto; border: 1px solid var(--line); border-radius: 4px; font-size: 11px; }
  .list-row { padding: 4px 6px; border-bottom: 1px solid var(--line); cursor: pointer; display: flex; gap: 6px; align-items: baseline; }
  .list-row:hover { background: #8881; }
  .row-badge { font-family: ui-monospace, monospace; color: #1d4ed8; min-width: 18px; }
  .row-tag { font-family: ui-monospace, monospace; }
  .row-meta { color: #888; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .muted { color: #888; font-size: 12px; }
  /* A narrow window (a side panel, a half-screen terminal) gets the findings
     above the sheets instead of a 360px strip of unreadable text. */
  @media (max-width: 900px) {
    body { flex-direction: column; }
    #side { width: 100%; height: auto; position: static; border-right: 0; border-bottom: 1px solid var(--line); }
    #stage { padding: 16px; }
  }
</style>
</head>
<body>
<div id="side">
  <h1>colophon preview</h1>
  <div class="path" id="input"></div>
  <div id="summary" class="muted">measuring…</div>
  <div style="display:flex;gap:8px;margin:10px 0;flex-wrap:wrap">
    <button id="refresh">Re-measure</button>
    <button id="toggle">Overlay on/off</button>
    <a id="traceLink" class="button" href="/trace" download>Export trace</a>
  </div>
  <div class="inspector-controls" id="controls">
    <strong>Page inspector</strong>
    <label><input type="checkbox" class="insp-toggle" data-layer="boxes" checked> Page &amp; margin boxes</label>
    <label><input type="checkbox" class="insp-toggle" data-layer="elements"> Source boxes</label>
    <label><input type="checkbox" class="insp-toggle" data-layer="overflow" checked> Overflow &amp; clipping</label>
    <label><input type="checkbox" class="insp-toggle" data-layer="order"> Tags &amp; reading order</label>
  </div>
  <div id="nodeInfo" class="node-info muted">Select a box, a reading-order row, or a finding to link it to its DOM node.</div>
  <dl id="facts"></dl>
  <h2>Findings</h2>
  <div id="findings"></div>
  <h2>Tags &amp; reading order</h2>
  <div id="readingOrder" class="list"></div>
  <h2>Source → page</h2>
  <div id="sourceMap" class="list"></div>
  <h2>Break decisions</h2>
  <div id="breaks" class="list"></div>
</div>
<div id="stage"></div>
<script>
  const el = (id) => document.getElementById(id);
  let overlay = true;
  let lastReport = null;
  const px = (n) => Math.round(Number(n) || 0) + 'px';
  const pct = (n) => Math.round((Number(n) || 0) * 100) + '%';
  const styleBox = (node, box) => {
    if (!box) return;
    node.style.left = px(box.x);
    node.style.top = px(box.y);
    node.style.width = px(box.w);
    node.style.height = px(box.h);
  };
  const pageModel = (num) => {
    if (!lastReport || !lastReport.inspector) return null;
    for (const pg of lastReport.inspector.pages) if (pg.index === num) return pg;
    return null;
  };
  const elementBy = (page, selector) => {
    const pg = pageModel(page);
    if (!pg) return null;
    for (const entry of pg.elements || []) if (entry.selector === selector) return entry;
    return null;
  };
  const scrollPage = (num) => {
    const sheet = el('page-' + num);
    if (sheet && sheet.scrollIntoView) sheet.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
  };
  const describeNode = (entry) => {
    if (!entry) return 'No element data for this selection.';
    const flags = entry.flags || {};
    const bits = ['page ' + entry.page, entry.tag];
    if (entry.pdfTag) bits.push('predicted tag ' + entry.pdfTag);
    if (entry.order != null) bits.push('reading order ' + entry.order);
    if (flags.overflowX || flags.overflowY) bits.push('overflow ' + Math.round((flags.amountX || 0) + (flags.amountY || 0)) + 'px');
    if (flags.clipX || flags.clipY || flags.sheetClipX || flags.sheetClipY) bits.push('clipping risk');
    if (flags.fixed) bits.push('position:fixed');
    if (entry.image && entry.image.broken) bits.push('image failed');
    return bits.join(' · ') + ' — ' + entry.selector + (entry.text ? ' — "' + entry.text + '"' : '');
  };
  function clearSelection() {
    for (const n of document.querySelectorAll('.elbox.selected, .order-badge.selected, .overlay.selected')) n.classList.remove('selected');
    el('nodeInfo').textContent = 'Select a box, a reading-order row, or a finding to link it to its DOM node.';
  }
  function selectNode(page, selector) {
    for (const n of document.querySelectorAll('.elbox.selected, .order-badge.selected, .overlay.selected')) n.classList.remove('selected');
    const entry = elementBy(page, selector);
    for (const n of document.querySelectorAll('.elbox')) {
      if (Number(n.dataset.page) === Number(page) && n.dataset.selector === selector) n.classList.add('selected');
    }
    for (const n of document.querySelectorAll('.order-badge')) {
      if (Number(n.dataset.page) === Number(page) && n.dataset.selector === selector) n.classList.add('selected');
    }
    el('nodeInfo').textContent = describeNode(entry);
    scrollPage(page);
  }
  function sheetFor(pg, report) {
    const boxes = pg.boxes || (report.inspector && report.inspector.boxes);
    const sheet = report.sheet;
    const wrap = document.createElement('div');
    wrap.className = 'sheet';
    wrap.id = 'page-' + pg.index;
    wrap.dataset.page = String(pg.index);
    wrap.style.width = px(sheet.w);
    wrap.style.height = px(sheet.h);
    wrap.style.background = report.background || 'var(--paper)';
    const content = boxes.content;
    const mainW = (pg.snapshot && pg.snapshot.rootWidth) || report.contentMaxWidth || content.w;
    const scale = Number(pg.scaleApplied) > 0 ? Number(pg.scaleApplied) : 1;
    const originX = content.x + (content.w - mainW * scale) / 2;
    const originY = content.y;
    if (pg.shot) {
      const img = document.createElement('img');
      img.src = '/sheets/' + pg.shot;
      img.loading = 'lazy';
      img.style.left = px(originX);
      img.style.top = px(originY);
      img.style.width = px(mainW * scale);
      img.style.transform = 'none';
      wrap.appendChild(img);
    } else {
      const ph = document.createElement('div');
      ph.className = 'sheet-placeholder';
      styleBox(ph, content);
      ph.textContent = 'sheet ' + pg.index + ' · no raster preview';
      wrap.appendChild(ph);
    }
    const pageBox = document.createElement('div');
    pageBox.className = 'page-box';
    styleBox(pageBox, boxes.page);
    wrap.appendChild(pageBox);
    for (const key of ['top', 'right', 'bottom', 'left']) {
      const mb = boxes.marginBoxes && boxes.marginBoxes[key];
      if (!mb) continue;
      const node = document.createElement('div');
      node.className = 'margin-box ' + key;
      styleBox(node, mb);
      wrap.appendChild(node);
    }
    const usable = document.createElement('div');
    usable.className = 'usable';
    styleBox(usable, content);
    wrap.appendChild(usable);
    const endY = content.y + Math.min(content.h, Number(pg.contentHeightPx) || 0);
    const end = document.createElement('div');
    end.className = 'break';
    end.style.top = px(endY);
    wrap.appendChild(end);
    const endNote = document.createElement('span');
    endNote.className = 'break-note';
    endNote.style.top = px(endY + 2);
    let endReason = 'content ends here';
    for (const b of pg.breaks || []) if (b.type === 'content-end' || b.type === 'page-end' || b.type === 'document-end') endReason = b.reason || endReason;
    endNote.textContent = endReason;
    wrap.appendChild(endNote);
    const no = document.createElement('span');
    no.className = 'tag no';
    no.textContent = 'page ' + pg.index + ' · ' + (pg.sectionId || 'section');
    const fill = document.createElement('span');
    fill.className = 'tag fill';
    fill.textContent = 'fill ' + (pg.fillRatio == null ? '-' : pct(pg.fillRatio)) + ' · scale ' + pct(pg.scaleApplied);
    wrap.append(no, fill);
    if (pg.strandedHeading) {
      const s = document.createElement('span');
      s.className = 'tag stranded';
      s.textContent = 'ends on a heading';
      wrap.appendChild(s);
    }
    for (const ov of (pg.overlays && pg.overlays.overflow) || []) {
      const node = document.createElement('div');
      node.className = 'overlay overflow';
      node.dataset.page = String(pg.index);
      node.dataset.selector = ov.selector || '';
      styleBox(node, ov.sheetBox);
      node.title = 'overflow (' + (ov.kinds || []).join(', ') + ') · ' + (ov.selector || '') + (ov.text ? ' · ' + ov.text : '');
      node.onclick = (ev) => { ev.stopPropagation(); selectNode(pg.index, ov.selector); };
      wrap.appendChild(node);
    }
    for (const cl of (pg.overlays && pg.overlays.clipping) || []) {
      const node = document.createElement('div');
      node.className = 'overlay clipping';
      node.dataset.page = String(pg.index);
      node.dataset.selector = cl.selector || '';
      styleBox(node, cl.sheetBox);
      node.title = 'clipping risk (' + (cl.kinds || []).join(', ') + ') · ' + (cl.selector || '') + (cl.text ? ' · ' + cl.text : '');
      node.onclick = (ev) => { ev.stopPropagation(); selectNode(pg.index, cl.selector); };
      wrap.appendChild(node);
    }
    for (const entry of pg.elements || []) {
      const node = document.createElement('div');
      node.className = 'elbox';
      node.dataset.page = String(pg.index);
      node.dataset.selector = entry.selector || '';
      styleBox(node, entry.sheetBox);
      node.title = (entry.pdfTag ? entry.pdfTag + ' · ' : '') + entry.tag + ' ' + (entry.selector || '');
      node.onclick = (ev) => { ev.stopPropagation(); selectNode(pg.index, entry.selector); };
      wrap.appendChild(node);
    }
    const orderItems = (report.inspector && report.inspector.readingOrder) || [];
    for (const item of orderItems) {
      if (item.page !== pg.index) continue;
      const badge = document.createElement('span');
      badge.className = 'order-badge';
      badge.dataset.page = String(pg.index);
      badge.dataset.selector = item.selector || '';
      badge.textContent = String(item.order);
      badge.style.left = px(item.sheetBox ? item.sheetBox.x : 0);
      badge.style.top = px(item.sheetBox ? item.sheetBox.y : 0);
      badge.title = 'reading order ' + item.order + ' · ' + item.pdfTag + ' · ' + (item.text || item.selector || '');
      badge.onclick = (ev) => { ev.stopPropagation(); selectNode(pg.index, item.selector); };
      wrap.appendChild(badge);
    }
    wrap.onclick = () => clearSelection();
    return wrap;
  }
  function listRow(parts, onClick, title) {
    const row = document.createElement('div');
    row.className = 'list-row';
    for (const part of parts) {
      if (!part) continue;
      const span = document.createElement('span');
      span.className = part.className || 'row-meta';
      span.textContent = part.text;
      row.appendChild(span);
    }
    if (title) row.title = title;
    if (onClick) row.onclick = onClick;
    return row;
  }
  function renderFindings(report) {
    const host = el('findings');
    host.innerHTML = '';
    const list = (report.inspector && report.inspector.findings) || report.findings || [];
    if (!list.length) {
      host.innerHTML = '<div class="muted">No findings. Every page is at or above the fill target.</div>';
      return;
    }
    for (let i = 0; i < list.length; i++) {
      const finding = list[i];
      const div = document.createElement('div');
      div.className = 'finding ' + (finding.severity || 'note');
      div.dataset.index = String(i);
      const code = document.createElement('code');
      code.textContent = finding.rule || 'finding';
      div.appendChild(code);
      div.appendChild(document.createElement('br'));
      div.appendChild(document.createTextNode(finding.message || ''));
      if (finding.node && finding.node.selector) {
        const link = document.createElement('div');
        link.className = 'node-link';
        link.textContent = 'node: ' + finding.node.selector + (finding.node.page != null ? ' · page ' + finding.node.page : '');
        div.appendChild(link);
      }
      div.onclick = () => {
        for (const row of document.querySelectorAll('.finding.active')) row.classList.remove('active');
        div.classList.add('active');
        const node = finding.node;
        if (node && node.page != null && node.selector) selectNode(node.page, node.selector);
        else if (finding.page != null) scrollPage(finding.page);
      };
      host.appendChild(div);
    }
  }
  function renderReadingOrder(report) {
    const host = el('readingOrder');
    host.innerHTML = '';
    const list = (report.inspector && report.inspector.readingOrder) || [];
    if (!list.length) {
      host.innerHTML = '<div class="muted" style="padding:6px">No tagged source elements mapped.</div>';
      return;
    }
    for (const item of list) {
      const row = listRow(
        [
          { className: 'row-badge', text: String(item.order) },
          { className: 'row-tag', text: item.pdfTag + ' (' + item.sourceTag + ')' },
          { className: 'row-meta', text: 'p' + item.page + (item.text ? ' · ' + item.text : '') },
        ],
        () => selectNode(item.page, item.selector),
        item.selector
      );
      host.appendChild(row);
    }
  }
  function renderSourceMap(report) {
    const host = el('sourceMap');
    host.innerHTML = '';
    const list = (report.inspector && report.inspector.sourceToPage) || [];
    if (!list.length) {
      host.innerHTML = '<div class="muted" style="padding:6px">No source elements collected.</div>';
      return;
    }
    const shown = list.slice(0, 500);
    for (const item of shown) {
      const row = listRow(
        [
          { className: 'row-badge', text: 'p' + item.page },
          { className: 'row-tag', text: item.selector },
          { className: 'row-meta', text: item.pdfTag ? '→ ' + item.pdfTag : (item.tag || '') },
        ],
        () => selectNode(item.page, item.selector),
        item.selector
      );
      host.appendChild(row);
    }
    if (list.length > shown.length) {
      const note = document.createElement('div');
      note.className = 'muted';
      note.style.padding = '6px';
      note.textContent = '+ ' + (list.length - shown.length) + ' more element(s) in the exported trace';
      host.appendChild(note);
    }
  }
  function renderBreaks(report) {
    const host = el('breaks');
    host.innerHTML = '';
    const pages = (report.inspector && report.inspector.pages) || [];
    let count = 0;
    for (const pg of pages) {
      for (const b of pg.breaks || []) {
        count++;
        const row = listRow(
          [
            { className: 'row-badge', text: 'p' + pg.index },
            { className: 'row-tag', text: b.type || 'break' },
            { className: 'row-meta', text: b.reason || '' },
          ],
          () => scrollPage(pg.index),
          b.reason || b.type
        );
        host.appendChild(row);
      }
    }
    if (!count) host.innerHTML = '<div class="muted" style="padding:6px">No break decisions recorded.</div>';
  }
  function render(report) {
    el('input').textContent = report.input;
    el('summary').textContent = report.qualityLine;
    const inspector = report.inspector;
    const f = el('facts');
    f.innerHTML = '';
    const facts = [
      ['sheet', Math.round(report.geometry.W_IN * 96) + '×' + Math.round(report.geometry.H_IN * 96) + 'px'],
      ['layout width', report.contentMaxWidth + 'px'],
      ['detected via', report.strategy],
      ['sections', String(report.pages.length)],
    ];
    if (inspector && inspector.summary) {
      facts.push(['source elements', String(inspector.summary.elements)]);
      facts.push(['reading order', String(inspector.summary.readingOrder)]);
      facts.push(['overflow / clipping', String(inspector.summary.overflow) + ' / ' + String(inspector.summary.clipping)]);
      facts.push(['linked findings', String(inspector.summary.findings)]);
    }
    for (const [k, v] of facts) {
      const dt = document.createElement('dt');
      dt.textContent = k;
      const dd = document.createElement('dd');
      dd.textContent = v;
      f.append(dt, dd);
    }
    const stage = el('stage');
    stage.innerHTML = '';
    if (inspector && Array.isArray(inspector.pages)) {
      for (const pg of inspector.pages) {
        const slot = document.createElement('div');
        slot.className = 'slot';
        slot.appendChild(sheetFor(pg, report));
        stage.appendChild(slot);
      }
    } else {
      stage.innerHTML = '<div class="muted">No inspector data in this report.</div>';
    }
    fitSheets(report);
    renderFindings(report);
    renderReadingOrder(report);
    renderSourceMap(report);
    renderBreaks(report);
  }
  function fitSheets(report) {
    const stage = el('stage');
    const avail = Math.max(240, stage.clientWidth - 48);
    const fit = Math.max(0.2, Math.min(1, avail / report.sheet.w));
    for (const slot of stage.querySelectorAll('.slot')) {
      slot.style.width = px(report.sheet.w * fit);
      slot.style.height = px(report.sheet.h * fit);
      if (slot.firstChild) slot.firstChild.style.transform = 'scale(' + fit + ')';
    }
  }
  window.addEventListener('resize', () => { if (lastReport) fitSheets(lastReport); });
  document.body.classList.add('layer-boxes', 'layer-overflow');
  for (const box of document.querySelectorAll('.insp-toggle')) {
    box.addEventListener('change', () => {
      const layer = box.dataset.layer;
      if (!layer) return;
      document.body.classList.toggle('layer-' + layer, box.checked);
    });
  }
  const es = new EventSource('/events');
  es.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.event === 'report') {
      if (msg.error) { el('summary').textContent = 'error: ' + msg.error; return; }
      lastReport = msg.report;
      render(msg.report);
    } else if (msg.event === 'measuring') {
      el('summary').textContent = 're-measuring…';
    }
  };
  el('refresh').onclick = () => fetch('/refresh', { method: 'POST' });
  el('toggle').onclick = () => {
    overlay = !overlay;
    document.body.classList.toggle('no-overlay', !overlay);
  };
</script>
</body>
</html>`;
}

/**
 * Content type for a served file, by extension. Unknown types are served as
 * octet-stream rather than guessed (no sniffing surprises).
 */
export function contentTypeFor(file) {
  const ext = path.extname(String(file)).toLowerCase();
  return (
    {
      '.html': 'text/html; charset=utf-8',
      '.htm': 'text/html; charset=utf-8',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.webp': 'image/webp',
      '.json': 'application/json; charset=utf-8',
    }[ext] || 'application/octet-stream'
  );
}

/**
 * Start the preview server.
 *
 * The first measurement happens before the server answers anything, so the URL
 * it prints is already meaningful. The input file is polled: save it and the
 * page re-measures and redraws.
 *
 * @param {object} options { input, port, ...convert options }
 * @returns {Promise<{url: string, port: number, refresh: Function, close: Function,
 *   report: () => object|null}>}
 */
export async function createPreviewServer(options = {}) {
  const input = path.resolve(options.input);
  const shotDir = options.shotDir || fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-preview-'));
  const ownsShotDir = !options.shotDir;
  const state = { report: null, error: null, traceError: null };
  const clients = new Set();
  let browser = null;
  let lastSig = null;
  let busy = null;

  const send = (payload) => {
    for (const res of clients) {
      try {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      } catch {
        /* a dropped client is not an error */
      }
    }
  };

  const refresh = async (why = 'manual') => {
    if (busy) return busy; // one measurement at a time; a save storm must not stack
    busy = (async () => {
      send({ event: 'measuring', why });
      try {
        const stat = fs.statSync(input);
        lastSig = stat.mtimeMs + ':' + stat.size;
        state.report = await buildPreviewReport({ ...options, input, browser, shotDir });
        state.error = null;
        if (options.tracePath && state.report) {
          try {
            writeLayoutTrace(state.report, options.tracePath);
            state.traceError = null;
          } catch (e) {
            state.traceError = (e && e.message) || String(e);
          }
        }
      } catch (e) {
        state.error = (e && e.message) || String(e);
      } finally {
        busy = null;
        send({ event: 'report', report: state.report, error: state.error, traceError: state.traceError });
      }
    })();
    return busy;
  };

  // A warm browser is reused across reloads: re-measuring a saved file should
  // feel instant, and launching Chromium is the slow part.
  browser = await chromium.launch(launchOptions(options));
  await refresh('initial');

  const allowedHosts = new Set(['127.0.0.1', 'localhost', '::1']);
  const isLoopbackHost = (req) => {
    const host = String(req.headers.host || '');
    const colon = host.lastIndexOf(':');
    let name = (colon === -1 ? host : host.slice(0, colon)).toLowerCase().trim();
    if (name.endsWith('.')) name = name.slice(0, -1);
    if (name.startsWith('[') && name.endsWith(']')) name = name.slice(1, -1);
    const port = colon === -1 ? 80 : Number(host.slice(colon + 1));
    return allowedHosts.has(name) && port === req.socket.localPort;
  };

  const server = http.createServer(async (req, res) => {
    if (!isLoopbackHost(req)) {
      res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'refused: loopback Host header required' }));
      return;
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/') {
      const page = previewPage({ title: `colophon preview — ${path.basename(input)}` });
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(page);
      return;
    }
    if (url.pathname === '/trace') {
      if (!state.report) {
        res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'no report measured yet' }));
        return;
      }
      let body;
      try {
        body = formatLayoutTrace(buildLayoutTrace(state.report));
      } catch (e) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: (e && e.message) || String(e) }));
        return;
      }
      const name = traceFileName(input).replace(/[^A-Za-z0-9._-]/g, '_');
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="${name}"`,
        'cache-control': 'no-store',
      });
      res.end(body);
      return;
    }
    if (url.pathname === '/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      });
      clients.add(res);
      res.write(`data: ${JSON.stringify({ event: 'report', report: state.report, error: state.error, traceError: state.traceError })}\n\n`);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (url.pathname === '/refresh') {
      if (req.method !== 'POST') {
        res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' });
        res.end('{"error":"method not allowed; use POST"}');
        return;
      }
      await refresh('requested');
      res.writeHead(202, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
      return;
    }
    const sheet = /^\/sheets\/([^/]+)$/.exec(url.pathname);
    if (sheet) {
      // A malformed %-sequence in the sheet name must answer 400, not crash
      // this async handler as an unhandled rejection.
      let name;
      try {
        name = path.basename(decodeURIComponent(sheet[1]));
      } catch {
        res.writeHead(400);
        res.end('malformed sheet name');
        return;
      }
      const file = path.join(shotDir, name);
      if (!fs.existsSync(file)) {
        res.writeHead(404);
        res.end('no such sheet');
        return;
      }
      res.writeHead(200, { 'content-type': contentTypeFor(file), 'cache-control': 'no-store' });
      res.end(fs.readFileSync(file));
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
  });

  const port = options.port ?? PREVIEW_DEFAULT_PORT;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const actualPort = server.address().port;

  // Poll the input (fs.watch is unreliable across editors and platforms).
  const poll = setInterval(() => {
    try {
      const stat = fs.statSync(input);
      const sig = stat.mtimeMs + ':' + stat.size;
      if (sig !== lastSig) refresh('changed');
    } catch {
      /* the file is being rewritten; the next tick will see it */
    }
  }, 700);
  poll.unref?.();

  const close = async () => {
    clearInterval(poll);
    for (const res of clients) {
      try {
        res.end();
      } catch {
        /* ignore */
      }
    }
    clients.clear();
    await new Promise((resolve) => server.close(resolve));
    if (browser) await browser.close();
    if (ownsShotDir) fs.rmSync(shotDir, { recursive: true, force: true });
  };

  return {
    url: `http://127.0.0.1:${actualPort}`,
    port: actualPort,
    refresh,
    close,
    report: () => state.report,
    trace: () => (state.report ? buildLayoutTrace(state.report) : null),
    traceError: () => state.traceError,
  };
}
