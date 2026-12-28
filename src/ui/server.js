/**
 * ui/server.js — zero-dependency local preview server for colophon.
 *
 * Serves one inline UI page that:
 *   - accepts pasted HTML or a local file path
 *   - converts it through the real convert() API
 *   - streams per-section progress over Server-Sent Events
 *   - shows the paginated result in the browser's native PDF viewer
 *   - provides a page-layout inspector (page/margin boxes, break decisions,
 *     source-to-page mapping, overflow/clipping overlays, tag/reading order,
 *     linked findings) and exports its trace as JSON
 *   - live-reloads: polls the input file and re-converts on change
 *
 * Routes:
 *   GET  /            the UI page
 *   GET  /events      SSE progress stream (one connection per page)
 *   POST /convert     { html } or { path } -> { ok, master, sections, inspector }
 *   POST /watch       { path } -> { ok, watching }
 *   GET  /pdf         the latest converted master PDF
 *   GET  /inspector   the latest inspector model (JSON)
 *   GET  /trace       the latest inspector trace (downloadable JSON)
 *
 * The out PDF is written into a session temp dir; nothing in the user's
 * project tree is touched.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { convert } from '../index.js';
import { buildLayoutTrace, formatLayoutTrace, traceFileName } from '../inspector.js';

const PAGE = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>colophon ui</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { font-family: system-ui, sans-serif; margin: 0; display: flex; height: 100vh; }
  #pane { width: 380px; padding: 16px; border-right: 1px solid #8884; overflow-y: auto; }
  #main { flex: 1; display: flex; flex-direction: column; min-width: 0; }
  #tabs { display: flex; gap: 8px; align-items: center; padding: 8px 12px; border-bottom: 1px solid #8884; }
  .tab { padding: 6px 10px; cursor: pointer; border: 1px solid #8884; background: #8881; color: inherit; border-radius: 4px; }
  .tab.active { font-weight: 600; border-color: currentColor; }
  .trace-link { margin-left: auto; font-size: 12px; }
  #pdfPane { flex: 1; min-height: 0; }
  #inspectorPane { flex: 1; overflow: auto; padding: 12px; }
  .hidden { display: none !important; }
  iframe { width: 100%; height: 100%; border: 0; }
  h1 { font-size: 18px; margin: 0 0 12px; }
  textarea { width: 100%; height: 160px; font-family: ui-monospace, monospace; font-size: 12px; }
  input[type=text] { width: 100%; padding: 6px; }
  button { padding: 8px 14px; margin-top: 8px; cursor: pointer; }
  #log { font-family: ui-monospace, monospace; font-size: 12px; white-space: pre-wrap; margin-top: 12px; }
  .row { margin-bottom: 12px; }
  label { font-size: 13px; color: #888; }
  .state { font-size: 13px; margin-top: 4px; }
  .muted { color: #888; font-size: 12px; }
  .inspector-controls { border: 1px solid #8884; border-radius: 6px; padding: 8px 10px; margin: 8px 0; font-size: 12px; }
  .inspector-controls strong { display: block; margin-bottom: 4px; }
  .inspector-controls label { display: inline-block; margin-right: 12px; cursor: pointer; }
  .inspector-layout { display: flex; gap: 16px; align-items: flex-start; }
  .inspector-sheets { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 18px; max-width: 560px; }
  .mini-slot { display: flex; flex-direction: column; gap: 4px; }
  .mini-label { font: 11px/1.4 ui-monospace, monospace; color: #888; }
  .mini-sheet { position: relative; width: 100%; background: #fff; box-shadow: 0 2px 10px #0003; border: 1px solid #8884; overflow: hidden; }
  .mini-sheet .page-box { position: absolute; inset: 0; border: 1px solid #2563eb88; pointer-events: none; display: none; }
  .mini-sheet .margin-box { position: absolute; background: #f59e0b18; border: 1px dashed #d9770677; pointer-events: none; display: none; }
  body.ui-layer-boxes .mini-sheet .page-box, body.ui-layer-boxes .mini-sheet .margin-box { display: block; }
  .mini-sheet .usable { position: absolute; border: 1px dashed #dc2626aa; pointer-events: none; }
  .mini-sheet .break { position: absolute; left: 0; right: 0; border-top: 2px solid #dc2626; pointer-events: none; }
  .mini-sheet .tag { position: absolute; right: 4px; top: 4px; font: 9px/1.3 ui-monospace, monospace; background: #000000cc; color: #fff; padding: 1px 4px; border-radius: 2px; pointer-events: none; }
  .mini-sheet .overlay { position: absolute; display: none; border: 2px solid #d97706; background: #d9770622; cursor: pointer; }
  .mini-sheet .overlay.clipping { border: 2px dashed #dc2626; background: #dc262622; }
  body.ui-layer-overflow .mini-sheet .overlay { display: block; }
  .mini-sheet .elbox { position: absolute; display: none; border: 1px solid #0ea5e966; background: #0ea5e911; cursor: pointer; }
  body.ui-layer-elements .mini-sheet .elbox { display: block; }
  .mini-sheet .order-badge { position: absolute; display: none; font: 8px/1 ui-monospace, monospace; background: #1d4ed8dd; color: #fff; padding: 1px 2px; border-radius: 2px; cursor: pointer; }
  body.ui-layer-order .mini-sheet .order-badge { display: block; }
  .mini-sheet .elbox.selected, .mini-sheet .overlay.selected, .mini-sheet .order-badge.selected { display: block !important; border-color: #2563eb; background: #2563eb33; }
  .inspector-side { width: 340px; max-height: calc(100vh - 150px); overflow-y: auto; }
  .inspector-side h3 { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: #888; margin: 12px 0 4px; }
  .list { max-height: 170px; overflow: auto; border: 1px solid #8884; border-radius: 4px; font-size: 11px; }
  .list-row { padding: 4px 6px; border-bottom: 1px solid #8884; cursor: pointer; display: flex; gap: 6px; align-items: baseline; }
  .list-row:hover { background: #8881; }
  .list-row.active { background: #2563eb22; }
  .row-badge { font-family: ui-monospace, monospace; color: #1d4ed8; min-width: 16px; }
  .row-tag { font-family: ui-monospace, monospace; }
  .row-meta { color: #888; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .node-info { margin-top: 8px; padding: 8px; border: 1px solid #8884; border-radius: 4px; font-family: ui-monospace, monospace; font-size: 11px; white-space: pre-wrap; word-break: break-word; min-height: 42px; }
  @media (max-width: 1000px) { .inspector-layout { flex-direction: column; } .inspector-side { width: 100%; max-height: none; } }
</style>
</head>
<body>
  <div id="pane">
    <h1>colophon ui</h1>
    <div class="row">
      <label>Local HTML file (live-reloaded on change)</label><br>
      <input type="text" id="file" placeholder="C:\\\\path\\\\to\\\\deck.html">
      <button id="watch">Watch & convert</button>
      <div class="state" id="watchState"></div>
    </div>
    <div class="row">
      <label>…or paste HTML</label>
      <textarea id="html" placeholder="&lt;main&gt;&lt;section class=&quot;page-section&quot;&gt;…&lt;/section&gt;&lt;/main&gt;"></textarea>
      <div style="display:flex;gap:8px;margin-top:6px">
        <label>orientation <select id="orientation"><option value="portrait">portrait</option><option value="landscape">landscape</option></select></label>
        <label>background <input type="text" id="background" size="10" placeholder="auto"></label>
      </div>
      <button id="convert">Convert</button>
    </div>
    <div class="state" id="status"></div>
    <div id="log"></div>
  </div>
  <div id="main">
    <div id="tabs">
      <button id="tabPdf" class="tab active" type="button">PDF</button>
      <button id="tabInspector" class="tab" type="button">Page inspector</button>
      <a id="traceLink" class="trace-link" href="/trace?key=__TYP_KEY__" download>Export trace</a>
    </div>
    <div id="pdfPane"><iframe id="pdf" title="PDF preview"></iframe></div>
    <div id="inspectorPane" class="hidden">
      <div id="inspectorSummary" class="state muted">Convert a document to inspect its page layout.</div>
      <div class="inspector-controls">
        <strong>Page inspector</strong>
        <label><input type="checkbox" class="insp-toggle" data-layer="boxes" checked> Page &amp; margin boxes</label>
        <label><input type="checkbox" class="insp-toggle" data-layer="elements"> Source boxes</label>
        <label><input type="checkbox" class="insp-toggle" data-layer="overflow" checked> Overflow &amp; clipping</label>
        <label><input type="checkbox" class="insp-toggle" data-layer="order"> Tags &amp; reading order</label>
      </div>
      <div class="inspector-layout">
        <div id="inspectorSheets" class="inspector-sheets"></div>
        <div class="inspector-side">
          <h3>Findings</h3>
          <div id="inspFindings" class="list"></div>
          <h3>Tags &amp; reading order</h3>
          <div id="inspOrder" class="list"></div>
          <h3>Source → page</h3>
          <div id="inspMap" class="list"></div>
          <h3>Break decisions</h3>
          <div id="inspBreaks" class="list"></div>
          <h3>Selected node</h3>
          <div id="inspNode" class="node-info muted">Select a box, a reading-order row, or a finding.</div>
        </div>
      </div>
    </div>
  </div>
<script>
  const log = (m) => { document.getElementById('log').textContent += m + '\\n'; };
  const status = (m) => { document.getElementById('status').textContent = m; };
  const KEY_PLACE = '__TYP_KEY__';
  let inspector = null;
  const pct = (n) => (Math.round((Number(n) || 0) * 10000) / 100) + '%';
  const byId = (id) => document.getElementById(id);
  const setBox = (node, box, sheet) => {
    if (!box || !sheet) return;
    node.style.left = pct(box.x / sheet.w);
    node.style.top = pct(box.y / sheet.h);
    node.style.width = pct(box.w / sheet.w);
    node.style.height = pct(box.h / sheet.h);
  };
  const showPane = (which) => {
    byId('pdfPane').classList.toggle('hidden', which !== 'pdf');
    byId('inspectorPane').classList.toggle('hidden', which !== 'inspector');
    byId('tabPdf').classList.toggle('active', which === 'pdf');
    byId('tabInspector').classList.toggle('active', which === 'inspector');
  };
  byId('tabPdf').onclick = () => showPane('pdf');
  byId('tabInspector').onclick = () => showPane('inspector');
  const pageModel = (num) => {
    if (!inspector) return null;
    for (const pg of inspector.pages || []) if (pg.index === num) return pg;
    return null;
  };
  const elementBy = (page, selector) => {
    const pg = pageModel(page);
    if (!pg) return null;
    for (const entry of pg.elements || []) if (entry.selector === selector) return entry;
    return null;
  };
  const scrollSheet = (num) => {
    const card = byId('ui-page-' + num);
    if (card && card.scrollIntoView) card.scrollIntoView({ block: 'center', behavior: 'smooth' });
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
  const clearSelection = () => {
    for (const n of document.querySelectorAll('.mini-sheet .selected')) n.classList.remove('selected');
    byId('inspNode').textContent = 'Select a box, a reading-order row, or a finding.';
  };
  const selectNode = (page, selector) => {
    for (const n of document.querySelectorAll('.mini-sheet .selected')) n.classList.remove('selected');
    for (const n of document.querySelectorAll('.ui-elbox')) {
      if (Number(n.dataset.page) === Number(page) && n.dataset.selector === selector) n.classList.add('selected');
    }
    for (const n of document.querySelectorAll('.ui-order')) {
      if (Number(n.dataset.page) === Number(page) && n.dataset.selector === selector) n.classList.add('selected');
    }
    byId('inspNode').textContent = describeNode(elementBy(page, selector));
    if (page != null) scrollSheet(page);
  };
  const makeListRow = (parts, onClick, title) => {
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
  };
  const miniSheet = (pg, model) => {
    const sheet = model.sheet;
    const boxes = pg.boxes || model.boxes;
    const content = boxes.content;
    const wrap = document.createElement('div');
    wrap.className = 'mini-sheet';
    wrap.style.aspectRatio = sheet.w + ' / ' + sheet.h;
    const pageBox = document.createElement('div');
    pageBox.className = 'page-box';
    wrap.appendChild(pageBox);
    for (const key of ['top', 'right', 'bottom', 'left']) {
      const mb = boxes.marginBoxes && boxes.marginBoxes[key];
      if (!mb) continue;
      const node = document.createElement('div');
      node.className = 'margin-box ' + key;
      setBox(node, mb, sheet);
      wrap.appendChild(node);
    }
    const usable = document.createElement('div');
    usable.className = 'usable';
    setBox(usable, content, sheet);
    wrap.appendChild(usable);
    const endY = content.y + Math.min(content.h, Number(pg.contentHeightPx) || 0);
    const end = document.createElement('div');
    end.className = 'break';
    end.style.top = pct(endY / sheet.h);
    wrap.appendChild(end);
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = 'p' + pg.index + ' · scale ' + Math.round((Number(pg.scaleApplied) || 1) * 100) + '%';
    wrap.appendChild(tag);
    for (const ov of (pg.overlays && pg.overlays.overflow) || []) {
      const node = document.createElement('div');
      node.className = 'overlay overflow';
      node.dataset.page = String(pg.index);
      node.dataset.selector = ov.selector || '';
      setBox(node, ov.sheetBox, sheet);
      node.title = 'overflow (' + (ov.kinds || []).join(', ') + ') · ' + (ov.selector || '');
      node.onclick = (ev) => { ev.stopPropagation(); selectNode(pg.index, ov.selector); };
      wrap.appendChild(node);
    }
    for (const cl of (pg.overlays && pg.overlays.clipping) || []) {
      const node = document.createElement('div');
      node.className = 'overlay clipping';
      node.dataset.page = String(pg.index);
      node.dataset.selector = cl.selector || '';
      setBox(node, cl.sheetBox, sheet);
      node.title = 'clipping risk (' + (cl.kinds || []).join(', ') + ') · ' + (cl.selector || '');
      node.onclick = (ev) => { ev.stopPropagation(); selectNode(pg.index, cl.selector); };
      wrap.appendChild(node);
    }
    for (const entry of pg.elements || []) {
      const node = document.createElement('div');
      node.className = 'ui-elbox elbox';
      node.dataset.page = String(pg.index);
      node.dataset.selector = entry.selector || '';
      setBox(node, entry.sheetBox, sheet);
      node.title = (entry.pdfTag ? entry.pdfTag + ' · ' : '') + entry.tag + ' ' + (entry.selector || '');
      node.onclick = (ev) => { ev.stopPropagation(); selectNode(pg.index, entry.selector); };
      wrap.appendChild(node);
    }
    for (const item of model.readingOrder || []) {
      if (item.page !== pg.index) continue;
      const badge = document.createElement('span');
      badge.className = 'ui-order order-badge';
      badge.dataset.page = String(pg.index);
      badge.dataset.selector = item.selector || '';
      badge.textContent = String(item.order);
      badge.style.left = pct((item.sheetBox ? item.sheetBox.x : 0) / sheet.w);
      badge.style.top = pct((item.sheetBox ? item.sheetBox.y : 0) / sheet.h);
      badge.title = 'reading order ' + item.order + ' · ' + item.pdfTag + ' · ' + (item.text || item.selector || '');
      badge.onclick = (ev) => { ev.stopPropagation(); selectNode(pg.index, item.selector); };
      wrap.appendChild(badge);
    }
    wrap.onclick = clearSelection;
    return wrap;
  };
  const renderFindings = () => {
    const host = byId('inspFindings');
    host.innerHTML = '';
    const list = (inspector && inspector.findings) || [];
    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'muted';
      empty.style.padding = '6px';
      empty.textContent = 'No findings.';
      host.appendChild(empty);
      return;
    }
    for (const finding of list) {
      const row = document.createElement('div');
      row.className = 'list-row';
      const code = document.createElement('span');
      code.className = 'row-tag';
      code.textContent = (finding.severity || 'note') + ': ' + (finding.rule || 'finding');
      const msg = document.createElement('span');
      msg.className = 'row-meta';
      msg.textContent = finding.message || '';
      row.append(code, msg);
      row.title = finding.message || '';
      row.onclick = () => {
        for (const active of document.querySelectorAll('#inspFindings .list-row.active')) active.classList.remove('active');
        row.classList.add('active');
        const node = finding.node;
        if (node && node.page != null && node.selector) selectNode(node.page, node.selector);
        else if (finding.page != null) scrollSheet(finding.page);
      };
      host.appendChild(row);
    }
  };
  const renderOrder = () => {
    const host = byId('inspOrder');
    host.innerHTML = '';
    const list = (inspector && inspector.readingOrder) || [];
    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'muted';
      empty.style.padding = '6px';
      empty.textContent = 'No tagged source elements mapped.';
      host.appendChild(empty);
      return;
    }
    for (const item of list) {
      host.appendChild(makeListRow(
        [
          { className: 'row-badge', text: String(item.order) },
          { className: 'row-tag', text: item.pdfTag + ' (' + item.sourceTag + ')' },
          { className: 'row-meta', text: 'p' + item.page + (item.text ? ' · ' + item.text : '') },
        ],
        () => selectNode(item.page, item.selector),
        item.selector
      ));
    }
  };
  const renderMap = () => {
    const host = byId('inspMap');
    host.innerHTML = '';
    const list = (inspector && inspector.sourceToPage) || [];
    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'muted';
      empty.style.padding = '6px';
      empty.textContent = 'No source elements collected.';
      host.appendChild(empty);
      return;
    }
    const shown = list.slice(0, 500);
    for (const item of shown) {
      host.appendChild(makeListRow(
        [
          { className: 'row-badge', text: 'p' + item.page },
          { className: 'row-tag', text: item.selector },
          { className: 'row-meta', text: item.pdfTag ? '→ ' + item.pdfTag : (item.tag || '') },
        ],
        () => selectNode(item.page, item.selector),
        item.selector
      ));
    }
    if (list.length > shown.length) {
      const note = document.createElement('div');
      note.className = 'muted';
      note.style.padding = '6px';
      note.textContent = '+ ' + (list.length - shown.length) + ' more in the exported trace';
      host.appendChild(note);
    }
  };
  const renderBreaks = () => {
    const host = byId('inspBreaks');
    host.innerHTML = '';
    const pages = (inspector && inspector.pages) || [];
    let count = 0;
    for (const pg of pages) {
      for (const b of pg.breaks || []) {
        count++;
        host.appendChild(makeListRow(
          [
            { className: 'row-badge', text: 'p' + pg.index },
            { className: 'row-tag', text: b.type || 'break' },
            { className: 'row-meta', text: b.reason || '' },
          ],
          () => scrollSheet(pg.index),
          b.reason || b.type
        ));
      }
    }
    if (!count) {
      const empty = document.createElement('div');
      empty.className = 'muted';
      empty.style.padding = '6px';
      empty.textContent = 'No break decisions recorded.';
      host.appendChild(empty);
    }
  };
  const renderInspector = () => {
    const summary = byId('inspectorSummary');
    const sheetsHost = byId('inspectorSheets');
    sheetsHost.innerHTML = '';
    if (!inspector) {
      summary.textContent = 'Convert a document to inspect its page layout.';
      renderFindings();
      renderOrder();
      renderMap();
      renderBreaks();
      return;
    }
    const s = inspector.summary || {};
    summary.textContent = (inspector.pages ? inspector.pages.length : 0) + ' page(s) · ' +
      (s.elements || 0) + ' element(s) · ' + (s.readingOrder || 0) + ' reading-order item(s) · ' +
      (s.overflow || 0) + ' overflow · ' + (s.clipping || 0) + ' clipping · ' + (s.findings || 0) + ' finding(s)';
    for (const pg of inspector.pages || []) {
      const slot = document.createElement('div');
      slot.className = 'mini-slot';
      slot.id = 'ui-page-' + pg.index;
      const label = document.createElement('div');
      label.className = 'mini-label';
      label.textContent = 'page ' + pg.index + ' · ' + (pg.sectionId || 'section') + (pg.title ? ' · ' + pg.title : '');
      slot.appendChild(label);
      slot.appendChild(miniSheet(pg, inspector));
      sheetsHost.appendChild(slot);
    }
    renderFindings();
    renderOrder();
    renderMap();
    renderBreaks();
    clearSelection();
  };
  const loadInspector = async () => {
    try {
      const r = await fetch('/inspector?key=' + KEY_PLACE);
      if (!r.ok) {
        inspector = null;
        renderInspector();
        return;
      }
      const j = await r.json();
      inspector = j.inspector || null;
      renderInspector();
    } catch (e) {
      inspector = null;
      renderInspector();
    }
  };
  document.body.classList.add('ui-layer-boxes', 'ui-layer-overflow');
  for (const box of document.querySelectorAll('.insp-toggle')) {
    box.addEventListener('change', () => {
      const layer = box.dataset.layer;
      if (!layer) return;
      document.body.classList.toggle('ui-layer-' + layer, box.checked);
    });
  }
  const es = new EventSource('/events?key=' + KEY_PLACE);
  es.onmessage = (e) => {
    const d = JSON.parse(e.data);
    if (d.event === 'detected') log('detected ' + d.data.sections.length + ' section(s) via ' + d.data.strategy);
    else if (d.event === 'section') log('  section ' + d.data.index + '/' + d.data.total + ' (' + d.data.id + ')');
    else if (d.event === 'pass-done') log('merged ' + d.data.sections + ' page(s)');
    else if (d.event === 'converted') {
      status('done');
      document.getElementById('pdf').src = '/pdf?key=' + KEY_PLACE + '&t=' + Date.now();
      loadInspector();
    } else if (d.event === 'error') { status('failed: ' + d.data.message); log('ERROR ' + d.data.message); }
  };
  async function convert(body) {
    status('converting…');
    document.getElementById('log').textContent = '';
    const r = await fetch('/convert?key=' + KEY_PLACE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!j.ok) { status('failed: ' + j.error); log('ERROR ' + j.error); }
    else loadInspector();
  }
  document.getElementById('convert').onclick = () => {
    const html = document.getElementById('html').value.trim();
    if (!html) { status('paste some HTML first'); return; }
    convert({
      html,
      orientation: document.getElementById('orientation').value,
      background: document.getElementById('background').value.trim() || undefined,
    });
  };
  document.getElementById('watch').onclick = () => {
    const file = document.getElementById('file').value.trim();
    if (!file) { status('enter a file path first'); return; }
    convert({ path: file }).then(() => fetch('/watch?key=' + KEY_PLACE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: file }) }))
      .then((r) => r.json()).then((j) => { document.getElementById('watchState').textContent = j.ok ? 'watching for changes…' : ('watch failed: ' + j.error); });
  };
</script>
</body>
</html>`;

/** JSON response helper. */
function json(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(obj));
}

/**
 * Create (not start) the UI server.
 * @param {object} [options]
 * @returns {Promise<import('node:http').Server>}
 */
export function createUiServer(options = {}) {
  // Per-session bearer token. It travels in the QUERY string, not a header:
  // EventSource and the PDF iframe cannot carry custom headers.
  const token = options.token || crypto.randomBytes(24).toString('base64url');
  const page = PAGE.replaceAll('__TYP_KEY__', token);
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-ui-'));
  const state = {
    master: path.join(workdir, 'out.pdf'),
    ready: false,
    inspector: null,
    sourceLabel: null,
    watchPath: null,
    watchMtimeMs: 0,
    watchTimer: null,
    clients: new Set(),
  };

  const emit = (event, data) => {
    const frame = `data: ${JSON.stringify({ event, data })}\n\n`;
    for (const res of state.clients) res.write(frame);
  };

  async function runConvert(inputPath, html, orientation, background) {
    let tempInput = null;
    try {
      if (html != null) {
        tempInput = path.join(workdir, `pasted-${crypto.randomBytes(4).toString('hex')}.html`);
        fs.writeFileSync(tempInput, html);
        inputPath = tempInput;
      }
      const result = await convert(inputPath, {
        out: state.master,
        orientation: orientation === 'landscape' ? 'landscape' : 'portrait',
        background: background || undefined,
        inspector: true,
        // Pasted HTML has no trusted source directory: never read local files.
        ...(html != null ? { _noLocalAssets: true } : {}),
        onProgress: (event, data) => emit(event, data),
      });
      state.ready = true;
      state.inspector = result.inspector || null;
      state.sourceLabel = html != null ? 'pasted.html' : path.basename(inputPath);
      emit('converted', { master: result.master, sections: result.detection.sections.length, inspector: !!state.inspector });
      return {
        ok: true,
        master: result.master,
        sections: result.detection.sections.length,
        inspector: !!state.inspector,
      };
    } catch (e) {
      state.inspector = null;
      emit('error', { message: e && e.message });
      return { ok: false, error: (e && e.message) || String(e) };
    } finally {
      if (tempInput) fs.rmSync(tempInput, { force: true });
    }
  }

  function startWatching(filePath) {
    state.watchPath = filePath;
    state.watchMtimeMs = fs.statSync(filePath).mtimeMs;
    clearInterval(state.watchTimer);
    state.watchTimer = setInterval(() => {
      try {
        const m = fs.statSync(state.watchPath).mtimeMs;
        if (m !== state.watchMtimeMs) {
          state.watchMtimeMs = m;
          emit('reload', { path: state.watchPath });
          runConvert(state.watchPath);
        }
      } catch { /* file vanished mid-save; next tick retries */ }
    }, 600);
  }

  /** Read and parse a JSON body; responds 400 and returns null on garbage. */
  async function readJson(req, res) {
    // Body-type gate behind the token: anything not application/json is
    // refused before parsing (a no-preflight POST ships text/plain or none).
    const cty = String(req.headers['content-type'] || '');
    if (!/^application\/json\b/i.test(cty)) {
      json(res, 415, { ok: false, error: 'refused: POST bodies must be application/json' });
      return null;
    }
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 64 * 1024 * 1024) {
        res.destroy();
        return null;
      }
    }
    try {
      return JSON.parse(body || '{}');
    } catch {
      json(res, 400, { ok: false, error: 'invalid JSON body' });
      return null;
    }
  }

  // ---- the gate ---------------------------------------------------------
  // Host allowlist: a hostile page reaching (or rebinding to) this port must
  // present a loopback hostname on the port ACTUALLY bound, so a forged Host
  // (evil.example) or a rebound DNS name fails. Combined with the per-session
  // token required on every route, both the one-shot no-preflight POST and
  // the rebinding read-back are refused.
  const allowedHosts = new Set(['127.0.0.1', 'localhost', '::1']);
  function gate(req, url) {
    const host = String(req.headers.host || '');
    const colon = host.lastIndexOf(':');
    let name = (colon === -1 ? host : host.slice(0, colon)).toLowerCase().trim();
    if (name.endsWith('.')) name = name.slice(0, -1); // trailing-dot form
    if (name.startsWith('[') && name.endsWith(']')) name = name.slice(1, -1); // [::1]
    const port = colon === -1 ? 80 : Number(host.slice(colon + 1));
    const hostOk = allowedHosts.has(name) && port === req.socket.localPort;
    const presented = url.searchParams.get('key') || '';
    let tokenOk = false;
    try {
      tokenOk = presented.length === token.length && crypto.timingSafeEqual(Buffer.from(presented), Buffer.from(token));
    } catch { tokenOk = false; }
    return hostOk && tokenOk;
  }
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (!gate(req, url)) {
        return json(res, 403, { ok: false, error: 'refused: run colophon-ui and use the URL it printed (per-session token required)' });
      }
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(page);
      } else if (req.method === 'GET' && url.pathname === '/events') {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        res.write('retry: 2000\n\n');
        state.clients.add(res);
        req.on('close', () => {
          state.clients.delete(res);
          try { res.destroy(); } catch { /* socket already gone */ }
        });
      } else if (req.method === 'GET' && url.pathname === '/pdf') {
        if (!state.ready || !fs.existsSync(state.master)) {
          return json(res, 404, { error: 'no PDF converted yet' });
        }
        res.writeHead(200, { 'content-type': 'application/pdf' });
        fs.createReadStream(state.master).pipe(res);
      } else if (req.method === 'GET' && url.pathname === '/inspector') {
        if (!state.inspector) {
          return json(res, 404, { ok: false, error: 'no inspector data yet' });
        }
        return json(res, 200, { ok: true, inspector: state.inspector });
      } else if (req.method === 'GET' && url.pathname === '/trace') {
        if (!state.inspector) {
          return json(res, 404, { ok: false, error: 'no trace available yet' });
        }
        let body;
        try {
          const trace = buildLayoutTrace(state.inspector);
          if (state.sourceLabel) trace.input = state.sourceLabel;
          body = formatLayoutTrace(trace);
        } catch (e) {
          return json(res, 500, { ok: false, error: (e && e.message) || String(e) });
        }
        const name = traceFileName(state.sourceLabel || 'document').replace(/[^A-Za-z0-9._-]/g, '_');
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-disposition': `attachment; filename="${name}"`,
          'cache-control': 'no-store',
        });
        return res.end(body);
      } else if (req.method === 'POST' && url.pathname === '/convert') {
        const payload = await readJson(req, res);
        if (!payload) return;
        const { html, path: filePath, orientation, background } = payload;
        if (html == null && (!filePath || !fs.existsSync(filePath))) {
          return json(res, 400, { ok: false, error: 'provide html or a valid path' });
        }
        return json(res, 200, await runConvert(filePath, html, orientation, background));
      } else if (req.method === 'POST' && url.pathname === '/watch') {
        const payload = await readJson(req, res);
        if (!payload) return;
        const { path: filePath } = payload;
        if (!filePath || !fs.existsSync(filePath)) {
          return json(res, 400, { ok: false, error: 'no such file' });
        }
        startWatching(filePath);
        json(res, 200, { ok: true, watching: filePath });
      } else {
        json(res, 404, { error: 'not found' });
      }
    } catch (e) {
      json(res, 500, { error: (e && e.message) || String(e) });
    }
  });

  server.uiToken = token; // so bin prints the tokenized URL; tests pass options.token
  server.on('close', () => {
    clearInterval(state.watchTimer);
    fs.rmSync(workdir, { recursive: true, force: true });
  });
  return server;
}

/** Parse a port argument the way the bin expects. */
export function parsePort(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}
