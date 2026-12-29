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
 *   - includes a variable-data batch screen (template + optional CSV/JSON data
 *     file, profile + page budget) backed by server-side record jobs, with
 *     per-record PDF/receipt inspection, retry, and Download all (ZIP)
 *
 * Routes:
 *   GET  /            the UI page
 *   GET  /events      SSE progress stream (one connection per page)
 *   POST /convert     { html } or { path } -> { ok, master, sections, inspector }
 *   POST /watch       { path } -> { ok, watching }
 *   GET  /pdf         the latest converted master PDF
 *   GET  /inspector   the latest inspector model (JSON)
 *   GET  /trace       the latest inspector trace (downloadable JSON)
 *   POST /batch       { template, data?, profile?, maxPages? } -> { ok, batch }
 *   GET  /batch/:id   batch snapshot (record statuses, counts, artifact URLs)
 *   GET  /batch/:id/records/:n/pdf       one record's PDF
 *   GET  /batch/:id/records/:n/receipt   one record's receipt JSON
 *   POST /batch/:id/records/:n/retry     re-queue one record
 *   GET  /batch/:id/download             ZIP of ready record PDFs, receipts and proof sheets
 *
 * The out PDF is written into a session temp dir; nothing in the user's
 * project tree is touched.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { convert, writeReceipt, writeProofSheet } from '../index.js';
import { buildLayoutTrace, formatLayoutTrace, traceFileName } from '../inspector.js';
import { PRODUCT_NAME } from '../brand.js';
import { PROFILE_NAMES } from '../profiles.js';
import { createBatchManager, validateBatchRequest } from './batch.js';

const PROFILE_LABELS = {
  web: 'Web',
  document: 'Document',
  accessible: 'Accessible',
  archive: 'Archive',
  archive4: 'Archive 4',
  archive4e: 'Archive 4e',
  accessible2: 'Accessible 2',
  print: 'Print',
  einvoice: 'E-invoice',
};
const PROFILE_CHIPS = PROFILE_NAMES.map(
  (name, i) =>
    '<label class="profile-chip"><input type="radio" name="batchProfile" value="' +
    name +
    '"' +
    (i === 0 ? ' checked' : '') +
    '><span>' +
    (PROFILE_LABELS[name] || name) +
    '</span></label>'
).join('');
const EDITOR_PROFILE_CHIPS = PROFILE_NAMES.map(
  (name, i) =>
    '<label class="profile-chip"><input type="radio" name="templateEditorProfile" value="' +
    name +
    '"' +
    (i === 0 ? ' checked' : '') +
    '><span>' +
    (PROFILE_LABELS[name] || name) +
    '</span></label>'
).join('');

/**
 * Analyze `{{field}}` placeholders in template HTML: unique field names with
 * occurrence counts (order of first appearance) and inline warnings for empty
 * or malformed placeholder names. Pure and self-contained so the same function
 * source is embedded in the Template editor page.
 * @param {string} template
 * @returns {{fields: Array<{name: string, count: number}>, warnings: Array<{token: string, reason: string}>}}
 */
export function analyzeTemplatePlaceholders(template) {
  const src = typeof template === 'string' ? template : '';
  const fields = [];
  const byName = new Map();
  const warnings = [];
  const warned = new Set();
  const re = /\{\{([\s\S]*?)\}\}/g;
  let m;
  while ((m = re.exec(src))) {
    const token = m[0];
    const name = m[1].trim();
    if (!name) {
      if (!warned.has('empty:' + token)) {
        warned.add('empty:' + token);
        warnings.push({ token, reason: 'empty placeholder name' });
      }
      continue;
    }
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(name)) {
      if (!warned.has('malformed:' + token)) {
        warned.add('malformed:' + token);
        warnings.push({ token, reason: 'malformed placeholder name' });
      }
      continue;
    }
    if (!byName.has(name)) {
      const entry = { name, count: 0 };
      byName.set(name, entry);
      fields.push(entry);
    }
    byName.get(name).count += 1;
  }
  return { fields, warnings };
}

const ANALYZE_PLACEHOLDERS_SOURCE = analyzeTemplatePlaceholders
  .toString()
  .replace(/^export\s+/, '');

/**
 * Build the `colophonUi.loadBatchTemplate` payload from the Template editor's
 * current fields without saving. Pure and self-contained so the same function
 * source is embedded in the editor page.
 * @param {{name?: string, html?: string, profile?: string, maxPages?: string|number|null}} input
 * @returns {{ok: true, template: {name: string, html: string, profile: string, maxPages: number|null}}|{ok: false, error: string, focus: string}}
 */
export function templateEditorBatchTemplate(input) {
  const src = input && typeof input === 'object' ? input : {};
  const html = typeof src.html === 'string' ? src.html : '';
  if (!html.trim()) {
    return { ok: false, error: 'HTML must not be empty.', focus: 'html' };
  }
  const name = typeof src.name === 'string' ? src.name.trim() : '';
  const profile = typeof src.profile === 'string' && src.profile ? src.profile : 'web';
  let maxPages = null;
  const rawBudget = src.maxPages == null ? '' : String(src.maxPages).trim();
  if (rawBudget !== '') {
    const n = Number(rawBudget);
    if (!Number.isInteger(n) || n < 1) {
      return {
        ok: false,
        error: 'Page budget must be a whole number of pages, 1 or more.',
        focus: 'maxPages',
      };
    }
    maxPages = n;
  }
  return {
    ok: true,
    template: { name: name || 'template.html', html, profile, maxPages },
  };
}

const TEMPLATE_EDITOR_BATCH_SOURCE = templateEditorBatchTemplate
  .toString()
  .replace(/^export\s+/, '');

const PAGE = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23111' stroke-width='2'%3E%3Cpath d='M7 3h7l5 5v13H7z'/%3E%3Cpath d='M14 3v5h5'/%3E%3C/svg%3E">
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
  .pane-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 12px; }
  .pane-head h1 { margin: 0; }
  .pane-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
  .batch-open { margin-top: 0; padding: 5px 10px; font-size: 12px; border-radius: 999px; border: 1px solid #8886; background: #8881; color: inherit; cursor: pointer; }
  /* ------------------------------------------------------ batch screen */
  .batch-screen {
    --b-bg: #f4f0e8; --b-surface: #fffdf8; --b-surface-2: #f8f4ec; --b-ink: #1d1b17; --b-muted: #6b655b;
    --b-line: #dcd5c7; --b-accent: #0f766e; --b-accent-ink: #ffffff; --b-pass: #15803d; --b-fail: #b91c1c;
    --b-warn: #b45309; --b-queue: #64748b; --b-shadow: 0 8px 24px rgba(40, 33, 22, 0.08);
    position: fixed; inset: 0; z-index: 1000; display: flex; flex-direction: column;
    background: var(--b-bg); color: var(--b-ink); font-family: system-ui, -apple-system, 'Segoe UI', sans-serif;
  }
  @media (prefers-color-scheme: dark) {
    .batch-screen {
      --b-bg: #121411; --b-surface: #1b1e1a; --b-surface-2: #22261f; --b-ink: #f0ede5; --b-muted: #a8a296;
      --b-line: #343830; --b-accent: #2dd4bf; --b-accent-ink: #062420; --b-pass: #4ade80; --b-fail: #f87171;
      --b-warn: #fbbf24; --b-queue: #94a3b8; --b-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
    }
  }
  .batch-screen.hidden { display: none !important; }
  .batch-screen button, .batch-screen a { margin-top: 0; }
  .batch-header { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 12px 24px; border-bottom: 1px solid var(--b-line); background: var(--b-surface); }
  .batch-brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .brand-mark { width: 34px; height: 34px; flex: 0 0 auto; display: grid; place-items: center; border-radius: 10px; background: var(--b-accent); color: var(--b-accent-ink); }
  .brand-name { font-size: 15px; font-weight: 700; line-height: 1.2; }
  .brand-sub { font-size: 10px; letter-spacing: 0.09em; text-transform: uppercase; color: var(--b-muted); margin-top: 2px; }
  .batch-header-right { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; justify-content: flex-end; }
  .conn-status { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--b-muted); white-space: nowrap; }
  .conn-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--b-queue); }
  .conn-status[data-state="online"] .conn-dot { background: var(--b-pass); box-shadow: 0 0 0 3px rgba(21, 128, 61, 0.16); }
  .conn-status[data-state="offline"] .conn-dot { background: var(--b-warn); box-shadow: 0 0 0 3px rgba(180, 83, 9, 0.16); }
  .batch-main { flex: 1 1 auto; min-height: 0; overflow-y: auto; width: 100%; max-width: 1180px; margin: 0 auto; padding: 22px 24px 28px; }
  .setup-card, .records-card { background: var(--b-surface); border: 1px solid var(--b-line); border-radius: 16px; box-shadow: var(--b-shadow); }
  .setup-card { padding: 18px; }
  .drop-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 14px; }
  .dropzone { position: relative; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; min-height: 144px; padding: 16px; border: 1.5px dashed var(--b-line); border-radius: 12px; background: var(--b-surface-2); text-align: center; cursor: pointer; outline: none; transition: border-color .15s ease, background .15s ease; }
  .dropzone:hover, .dropzone:focus-visible { border-color: var(--b-accent); }
  .dropzone:focus-visible { box-shadow: 0 0 0 3px rgba(15, 118, 110, 0.2); }
  .dropzone.drag { border-color: var(--b-accent); background: rgba(15, 118, 110, 0.08); }
  .dropzone.has-file { border-style: solid; border-color: var(--b-accent); background: var(--b-surface); }
  .drop-icon { width: 34px; height: 34px; display: grid; place-items: center; border-radius: 50%; background: var(--b-surface); border: 1px solid var(--b-line); color: var(--b-muted); }
  .dropzone.has-file .drop-icon { color: var(--b-accent); border-color: var(--b-accent); }
  .drop-title { font-size: 13px; font-weight: 650; display: flex; align-items: center; gap: 6px; }
  .drop-hint { font-size: 12px; color: var(--b-muted); max-width: 34ch; line-height: 1.4; }
  .req-tag, .optional-tag { font-size: 10px; font-weight: 600; text-transform: uppercase; letter-spacing: .05em; padding: 1px 6px; border-radius: 999px; }
  .req-tag { background: rgba(15, 118, 110, 0.14); color: var(--b-accent); }
  .optional-tag { background: var(--b-surface-2); color: var(--b-muted); border: 1px solid var(--b-line); }
  .drop-file { font: 11px/1.4 ui-monospace, monospace; color: var(--b-ink); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 3px 8px; border-radius: 999px; background: var(--b-surface-2); border: 1px solid var(--b-line); }
  .drop-clear { padding: 3px 9px; font-size: 11px; border-radius: 999px; border: 1px solid var(--b-line); background: var(--b-surface); color: var(--b-muted); cursor: pointer; }
  .drop-clear:hover { color: var(--b-fail); border-color: var(--b-fail); }
  .settings-row { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 16px; align-items: end; margin-top: 18px; padding-top: 16px; border-top: 1px solid var(--b-line); }
  .profile-field { border: 0; padding: 0; margin: 0; min-width: 0; }
  .profile-field legend, .budget-field label { display: block; padding: 0; margin-bottom: 7px; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .06em; color: var(--b-muted); }
  .profile-chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .profile-chip { position: relative; display: inline-flex; }
  .profile-chip input { position: absolute; opacity: 0; width: 1px; height: 1px; pointer-events: none; }
  .profile-chip span { display: inline-flex; align-items: center; padding: 6px 11px; border-radius: 999px; border: 1px solid var(--b-line); background: var(--b-surface-2); color: var(--b-ink); font-size: 12px; font-weight: 550; cursor: pointer; user-select: none; transition: background .12s ease, border-color .12s ease, color .12s ease; }
  .profile-chip span:hover { border-color: var(--b-accent); }
  .profile-chip input:checked + span { background: var(--b-accent); border-color: var(--b-accent); color: var(--b-accent-ink); font-weight: 650; }
  .profile-chip input:focus-visible + span { outline: 2px solid var(--b-accent); outline-offset: 2px; }
  .budget-field { min-width: 128px; }
  .budget-wrap { display: flex; align-items: center; gap: 6px; padding: 0 9px; border: 1px solid var(--b-line); border-radius: 9px; background: var(--b-surface-2); }
  .budget-wrap:focus-within { border-color: var(--b-accent); box-shadow: 0 0 0 3px rgba(15, 118, 110, 0.14); }
  .budget-wrap input { width: 74px; border: 0; outline: 0; background: transparent; color: var(--b-ink); padding: 8px 0; font: inherit; font-size: 13px; }
  .budget-wrap span { font-size: 11px; color: var(--b-muted); }
  .btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; border-radius: 9px; border: 1px solid var(--b-line); padding: 9px 15px; font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; text-decoration: none; white-space: nowrap; }
  .btn.primary { background: var(--b-accent); border-color: var(--b-accent); color: var(--b-accent-ink); }
  .btn.primary:hover { filter: brightness(1.05); }
  .btn.ghost { background: var(--b-surface); color: var(--b-ink); }
  .btn.ghost:hover { border-color: var(--b-accent); color: var(--b-accent); }
  .btn:disabled, .btn[aria-disabled="true"], .batch-screen .btn.disabled { opacity: .45; cursor: default; pointer-events: none; }
  .batch-run { min-width: 118px; }
  .setup-error { margin-top: 12px; padding: 9px 12px; border-radius: 9px; border: 1px solid rgba(185, 28, 28, 0.35); background: rgba(185, 28, 28, 0.08); color: var(--b-fail); font-size: 12px; line-height: 1.45; }
  .records-card { margin-top: 18px; padding: 18px; }
  .records-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
  .records-head h2 { margin: 0; font-size: 15px; font-weight: 700; }
  .records-sub { margin-top: 3px; font-size: 12px; color: var(--b-muted); }
  .batch-state { padding: 34px 18px; border-radius: 12px; border: 1px dashed var(--b-line); text-align: center; color: var(--b-muted); background: var(--b-surface-2); }
  .batch-state.empty .state-icon { width: 44px; height: 44px; margin: 0 auto 10px; display: grid; place-items: center; border-radius: 12px; border: 1px solid var(--b-line); background: var(--b-surface); color: var(--b-muted); }
  .batch-state.empty h3, .batch-state.error h3 { margin: 0 0 4px; font-size: 14px; color: var(--b-ink); }
  .batch-state p { margin: 0; font-size: 12px; line-height: 1.5; max-width: 48ch; margin-inline: auto; }
  .batch-state.loading { display: flex; align-items: center; justify-content: center; gap: 10px; padding: 22px 16px; margin-bottom: 10px; font-size: 12px; }
  .spinner { width: 16px; height: 16px; border-radius: 50%; border: 2px solid var(--b-line); border-top-color: var(--b-accent); animation: batch-spin .8s linear infinite; flex: 0 0 auto; }
  @keyframes batch-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }
  .batch-state.error { display: flex; align-items: flex-start; gap: 12px; text-align: left; border-style: solid; border-color: rgba(185, 28, 28, 0.35); background: rgba(185, 28, 28, 0.07); color: var(--b-ink); }
  .batch-state.error .state-icon { width: 26px; height: 26px; flex: 0 0 auto; display: grid; place-items: center; border-radius: 50%; background: rgba(185, 28, 28, 0.14); color: var(--b-fail); font-weight: 700; }
  .batch-state.error h3 { color: var(--b-fail); }
  .batch-state.error p { margin: 0; max-width: none; color: var(--b-ink); word-break: break-word; }
  .record-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
  .record-row { display: grid; grid-template-columns: 52px minmax(0, 1fr) auto auto auto; grid-template-areas: "thumb main status facts actions" "detail detail detail detail detail"; align-items: center; gap: 12px; padding: 10px 12px; border: 1px solid var(--b-line); border-radius: 12px; background: var(--b-surface-2); }
  .record-row[data-status="failed"] { border-color: rgba(185, 28, 28, 0.3); }
  .record-detail { grid-area: detail; border-top: 1px solid var(--b-line); padding-top: 9px; margin-top: 2px; font-size: 12px; color: var(--b-muted); display: flex; flex-wrap: wrap; gap: 8px 16px; }
  .record-detail.hidden { display: none; }
  .record-detail strong { color: var(--b-ink); font-weight: 650; }
  .record-detail-error { color: var(--b-fail); }
  .record-thumb { grid-area: thumb; display: block; text-decoration: none; color: inherit; }
  .record-thumb[aria-disabled="true"] { pointer-events: none; }
  .thumb-sheet { width: 46px; height: 62px; display: flex; flex-direction: column; gap: 3px; padding: 6px 5px; border-radius: 5px; border: 1px solid var(--b-line); background: #fffdf8; box-shadow: 0 1px 4px rgba(0, 0, 0, .08); overflow: hidden; }
  .thumb-sheet .thumb-head { width: 16px; height: 4px; border-radius: 2px; background: var(--b-accent); margin-bottom: 2px; }
  .thumb-sheet .thumb-line { height: 2px; border-radius: 1px; background: #c9c2b4; }
  .thumb-sheet .thumb-line.short { width: 62%; }
  .record-row[data-status="queued"] .thumb-sheet, .record-row[data-status="converting"] .thumb-sheet { opacity: .55; }
  .record-row[data-status="converting"] .thumb-sheet { border-color: var(--b-warn); }
  .record-row[data-status="passed"] .thumb-sheet { border-color: var(--b-pass); }
  .record-row[data-status="failed"] .thumb-sheet { border-color: var(--b-fail); opacity: .7; }
  .record-main { grid-area: main; min-width: 0; }
  .record-label { font-size: 13px; font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .record-sub { font-size: 11px; color: var(--b-fail); margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .record-status { grid-area: status; }
  .status-pill { display: inline-flex; align-items: center; gap: 5px; padding: 3px 9px; border-radius: 999px; font-size: 11px; font-weight: 650; white-space: nowrap; border: 1px solid transparent; }
  .status-pill::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: currentColor; opacity: .85; }
  .status-pill.status-queued { background: rgba(100, 116, 139, 0.14); color: var(--b-queue); }
  .status-pill.status-converting { background: rgba(180, 83, 9, 0.14); color: var(--b-warn); }
  .status-pill.status-converting::before { animation: batch-pulse 1s ease-in-out infinite; }
  @keyframes batch-pulse { 50% { opacity: .25; } }
  .status-pill.status-passed { background: rgba(21, 128, 61, 0.14); color: var(--b-pass); }
  .status-pill.status-failed { background: rgba(185, 28, 28, 0.14); color: var(--b-fail); }
  .record-facts { grid-area: facts; display: flex; flex-direction: column; align-items: flex-end; gap: 2px; font-size: 11px; color: var(--b-muted); white-space: nowrap; }
  .fact-receipt.good { color: var(--b-pass); }
  .fact-receipt.bad { color: var(--b-fail); }
  .record-actions { grid-area: actions; display: flex; align-items: center; justify-content: flex-end; gap: 6px; flex-wrap: wrap; min-width: 0; }
  .row-action { padding: 4px 8px; font: inherit; font-size: 11px; font-weight: 600; border-radius: 7px; border: 1px solid var(--b-line); background: var(--b-surface); color: var(--b-ink); cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; white-space: nowrap; }
  .row-action:hover:not(:disabled) { border-color: var(--b-accent); color: var(--b-accent); }
  .row-action:disabled { opacity: .42; cursor: default; }
  .batch-bar { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 12px 24px; border-top: 1px solid var(--b-line); background: var(--b-surface); box-shadow: 0 -4px 16px rgba(0, 0, 0, .05); }
  .batch-counts { display: flex; align-items: center; flex-wrap: wrap; gap: 14px; font-size: 12px; color: var(--b-muted); }
  .batch-counts .count { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
  .batch-counts .count strong { color: var(--b-ink); font-variant-numeric: tabular-nums; }
  .count-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--b-queue); }
  .count.pass .count-dot { background: var(--b-pass); }
  .count.fail .count-dot { background: var(--b-fail); }
  .count.skip .count-dot { background: var(--b-warn); }
  .batch-progress { font-size: 11px; color: var(--b-muted); }
  .modal { position: fixed; inset: 0; z-index: 1100; display: flex; align-items: center; justify-content: center; padding: 20px; background: rgba(20, 18, 14, 0.5); }
  .modal-card { width: min(760px, 100%); max-height: 82vh; display: flex; flex-direction: column; border-radius: 14px; border: 1px solid var(--b-line); background: var(--b-surface); color: var(--b-ink); box-shadow: 0 20px 60px rgba(0, 0, 0, .35); }
  .modal-card header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 16px; border-bottom: 1px solid var(--b-line); }
  .modal-card h2 { margin: 0; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .receipt-body { padding: 14px 16px; overflow: auto; }
  .receipt-body pre { margin: 0; padding: 12px; border-radius: 8px; border: 1px solid var(--b-line); background: var(--b-surface-2); font: 11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; word-break: break-word; max-height: 52vh; overflow: auto; }
  .receipt-summary { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
  .receipt-chip { font-size: 11px; font-weight: 600; padding: 3px 8px; border-radius: 999px; border: 1px solid var(--b-line); background: var(--b-surface-2); color: var(--b-muted); }
  .receipt-chip.good { color: var(--b-pass); border-color: rgba(21, 128, 61, 0.35); }
  .receipt-chip.bad { color: var(--b-fail); border-color: rgba(185, 28, 28, 0.35); }
  @media (prefers-color-scheme: dark) {
    .thumb-sheet { background: #f7f3ea; border-color: #857f73; }
    .thumb-sheet .thumb-line { background: #b8b1a3; }
    .profile-chip span, .budget-wrap, .btn.ghost, .row-action { background: var(--b-surface-2); }
    .modal { background: rgba(0, 0, 0, 0.65); }
  }
  @media (max-width: 760px) {
    .batch-screen { font-size: 13px; }
    .batch-header { padding: 10px 14px; gap: 10px; }
    .brand-sub { display: none; }
    .brand-mark { width: 30px; height: 30px; }
    .batch-header-right { gap: 8px; }
    .batch-main { padding: 14px; }
    .setup-card, .records-card { padding: 13px; border-radius: 13px; }
    .drop-grid { grid-template-columns: 1fr; }
    .dropzone { min-height: 116px; padding: 12px; }
    .settings-row { grid-template-columns: 1fr; gap: 12px; align-items: stretch; }
    .budget-field { min-width: 0; }
    .batch-run { width: 100%; }
    .record-row {
      grid-template-columns: 40px minmax(0, 1fr) auto;
      grid-template-areas: "thumb main status" "thumb facts actions" "detail detail detail";
      gap: 6px 9px; padding: 8px 9px;
    }
    .thumb-sheet { width: 38px; height: 52px; padding: 5px 4px; }
    .record-facts { flex-direction: row; align-items: center; gap: 8px; justify-self: start; white-space: normal; }
    .record-actions { gap: 4px; }
    .row-action { padding: 4px 6px; font-size: 11px; }
    .record-sub { display: none; }
    .receipt-word { display: none; }
    .batch-bar { padding: 10px 14px; gap: 10px; flex-wrap: wrap; }
    .batch-counts { gap: 10px; }
    .batch-bar .btn { margin-left: auto; }
    .modal { padding: 10px; }
    .modal-card { max-height: 88vh; }
  }
  .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
  /* --------------------------------------------------- conversion history */
  .history-main { flex: 1 1 auto; min-height: 0; overflow-y: auto; width: 100%; max-width: 1040px; margin: 0 auto; padding: 22px 24px 28px; }
  .history-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
  .history-filters { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .filter-chip { display: inline-flex; align-items: center; padding: 6px 13px; border-radius: 999px; border: 1px solid var(--b-line); background: var(--b-surface-2); color: var(--b-ink); font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }
  .filter-chip:hover { border-color: var(--b-accent); }
  .filter-chip.active { background: var(--b-accent); border-color: var(--b-accent); color: var(--b-accent-ink); }
  .history-search-wrap { flex: 1 1 220px; max-width: 320px; }
  .history-search-wrap input { width: 100%; padding: 8px 11px; border-radius: 9px; border: 1px solid var(--b-line); background: var(--b-surface-2); color: var(--b-ink); font: inherit; font-size: 13px; }
  .history-search-wrap input:focus { outline: 2px solid var(--b-accent); outline-offset: 1px; }
  .history-card { margin-top: 0; }
  .history-head-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
  .history-confirm { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 10px 12px; margin-bottom: 10px; border: 1px solid rgba(185, 28, 28, 0.35); border-radius: 10px; background: rgba(185, 28, 28, 0.07); font-size: 12px; }
  .history-confirm.hidden { display: none; }
  .history-confirm p { margin: 2px 0 0; color: var(--b-muted); }
  .history-confirm-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .history-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
  .history-row { display: grid; grid-template-columns: 40px minmax(0, 1fr) auto auto; grid-template-areas: "icon main status actions" "detail detail detail detail"; align-items: center; gap: 10px 12px; padding: 12px; border: 1px solid var(--b-line); border-radius: 12px; background: var(--b-surface-2); }
  .history-row[data-status="failed"] { border-color: rgba(185, 28, 28, 0.3); }
  .history-row.busy { opacity: .65; }
  .history-icon { grid-area: icon; width: 36px; height: 44px; display: grid; place-items: center; border-radius: 8px; border: 1px solid var(--b-line); background: var(--b-surface); color: var(--b-muted); }
  .history-row[data-status="passed"] .history-icon { color: var(--b-pass); border-color: rgba(21, 128, 61, 0.35); }
  .history-row[data-status="failed"] .history-icon { color: var(--b-fail); border-color: rgba(185, 28, 28, 0.35); }
  .history-main-col { grid-area: main; min-width: 0; }
  .history-source { font-size: 13px; font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .history-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 3px; font-size: 11px; color: var(--b-muted); }
  .profile-badge { display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--b-line); background: var(--b-surface); font-size: 10px; font-weight: 650; text-transform: uppercase; letter-spacing: .04em; color: var(--b-muted); }
  .history-status { grid-area: status; }
  .history-actions { grid-area: actions; display: flex; align-items: center; justify-content: flex-end; gap: 6px; flex-wrap: wrap; }
  .history-detail { grid-area: detail; border-top: 1px solid var(--b-line); padding-top: 9px; margin-top: 2px; font-size: 12px; color: var(--b-muted); display: flex; flex-wrap: wrap; gap: 8px 16px; }
  .history-detail.hidden { display: none; }
  .history-detail strong { color: var(--b-ink); font-weight: 650; }
  .history-detail-error { color: var(--b-fail); }
  .status-pill.status-unverified { background: rgba(100, 116, 139, 0.14); color: var(--b-queue); }
  /* ---------------------------------------------------- saved templates */
  .templates-main { flex: 1 1 auto; min-height: 0; overflow-y: auto; width: 100%; max-width: 1040px; margin: 0 auto; padding: 22px 24px 28px; }
  .templates-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
  .templates-search-wrap { flex: 1 1 220px; max-width: 340px; }
  .templates-search-wrap input { width: 100%; padding: 8px 11px; border-radius: 9px; border: 1px solid var(--b-line); background: var(--b-surface-2); color: var(--b-ink); font: inherit; font-size: 13px; }
  .templates-search-wrap input:focus { outline: 2px solid var(--b-accent); outline-offset: 1px; }
  .templates-toolbar-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .template-save { margin-bottom: 12px; padding: 12px; border: 1px solid var(--b-line); border-radius: 12px; background: var(--b-surface-2); display: flex; flex-wrap: wrap; align-items: flex-end; gap: 10px; }
  .template-save.hidden { display: none; }
  .template-save-field { flex: 1 1 240px; min-width: 0; }
  .template-save-field label { display: block; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .06em; color: var(--b-muted); margin-bottom: 5px; }
  .template-save-field input { width: 100%; padding: 8px 10px; border-radius: 9px; border: 1px solid var(--b-line); background: var(--b-surface); color: var(--b-ink); font: inherit; font-size: 13px; }
  .template-save-meta { flex: 1 1 100%; font-size: 11px; color: var(--b-muted); }
  .template-save-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .template-save .setup-error { flex: 1 1 100%; margin-top: 0; }
  .templates-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
  .template-row { display: grid; grid-template-columns: 40px minmax(0, 1fr) auto; grid-template-areas: "icon main actions" "preview preview preview"; align-items: center; gap: 10px 12px; padding: 12px; border: 1px solid var(--b-line); border-radius: 12px; background: var(--b-surface-2); }
  .template-row.busy { opacity: .65; }
  .template-icon { grid-area: icon; width: 36px; height: 44px; display: grid; place-items: center; border-radius: 8px; border: 1px solid var(--b-line); background: var(--b-surface); color: var(--b-muted); }
  .template-main-col { grid-area: main; min-width: 0; }
  .template-name { font-size: 13px; font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .template-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 3px; font-size: 11px; color: var(--b-muted); }
  .template-actions { grid-area: actions; display: flex; align-items: center; justify-content: flex-end; gap: 6px; flex-wrap: wrap; }
  .template-preview { grid-area: preview; border-top: 1px solid var(--b-line); padding-top: 9px; margin-top: 2px; }
  .template-preview.hidden { display: none; }
  .template-preview pre { margin: 0; padding: 9px 10px; border-radius: 8px; border: 1px solid var(--b-line); background: var(--b-surface); color: var(--b-ink); font: 11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; word-break: break-word; max-height: 120px; overflow: auto; }
  /* ---------------------------------------------------- template editor */
  .template-editor-main { flex: 1 1 auto; min-height: 0; overflow-y: auto; width: 100%; max-width: 1180px; margin: 0 auto; padding: 22px 24px 0; display: flex; flex-direction: column; }
  .template-editor-card { flex: 1 1 auto; }
  .template-editor-grid { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: 16px; align-items: stretch; }
  .template-editor-left { display: flex; flex-direction: column; min-width: 0; }
  .template-editor-label, .template-editor-field label { display: block; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .06em; color: var(--b-muted); margin-bottom: 6px; }
  .template-editor-html { flex: 1 1 auto; width: 100%; min-height: 360px; padding: 12px; border: 1px solid var(--b-line); border-radius: 12px; background: var(--b-surface); color: var(--b-ink); font: 12px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace; resize: vertical; }
  .template-editor-html:focus, .template-editor-field input:focus { outline: 2px solid var(--b-accent); outline-offset: 1px; }
  .template-editor-counts { margin-top: 6px; font-size: 11px; color: var(--b-muted); }
  .template-editor-placeholders { margin-top: 12px; padding: 12px; border: 1px solid var(--b-line); border-radius: 12px; background: var(--b-surface-2); }
  .template-editor-placeholders-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
  .template-editor-placeholders-title { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .06em; color: var(--b-muted); }
  .template-editor-placeholders-summary { font-size: 11px; color: var(--b-muted); }
  .template-editor-placeholder-list { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; }
  .template-editor-placeholder-item { display: inline-flex; align-items: center; gap: 6px; padding: 5px 9px; border: 1px solid var(--b-line); border-radius: 8px; background: var(--b-surface); }
  .template-editor-placeholder-token { font: 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--b-ink); }
  .template-editor-placeholder-hits { font-size: 10px; color: var(--b-muted); }
  .template-editor-placeholder-empty { font-size: 12px; color: var(--b-muted); }
  .template-editor-placeholder-warnings { margin-top: 8px; display: flex; flex-direction: column; gap: 5px; padding: 8px 10px; border-radius: 8px; border: 1px solid rgba(180, 83, 9, 0.35); background: rgba(180, 83, 9, 0.08); color: var(--b-warn); font-size: 11px; line-height: 1.4; }
  .template-editor-placeholder-warnings.hidden { display: none; }
  .template-editor-settings { display: flex; flex-direction: column; gap: 14px; padding: 14px; border: 1px solid var(--b-line); border-radius: 12px; background: var(--b-surface-2); min-width: 0; }
  .template-editor-field input { width: 100%; padding: 8px 10px; border-radius: 9px; border: 1px solid var(--b-line); background: var(--b-surface); color: var(--b-ink); font: inherit; font-size: 13px; }
  .template-editor-footer { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 14px 0 22px; margin-top: 12px; background: var(--b-bg); }
  .template-editor-actions { display: flex; align-items: center; gap: 6px; margin-left: auto; flex-wrap: wrap; }
  .template-editor-saved { font-size: 12px; font-weight: 600; color: var(--b-pass); }
  .template-editor-saved.hidden { display: none; }
  .template-editor-revisions { margin-top: 16px; padding: 14px; border: 1px solid var(--b-line); border-radius: 12px; background: var(--b-surface-2); }
  .template-editor-revisions-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
  .template-editor-revisions-title { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .06em; color: var(--b-muted); }
  .template-editor-revisions-summary { font-size: 11px; color: var(--b-muted); }
  .template-editor-revision-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
  .template-editor-revision { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 10px 12px; border: 1px solid var(--b-line); border-radius: 10px; background: var(--b-surface); }
  .template-editor-revision-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .template-editor-revision-name { font-size: 12px; font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .template-editor-revision-meta, .template-editor-revision-time { font-size: 11px; color: var(--b-muted); }
  .template-editor-revision-empty { font-size: 12px; color: var(--b-muted); }
  .status-pill.status-unverified { background: rgba(100, 116, 139, 0.14); color: var(--b-queue); }
  @media (prefers-color-scheme: dark) {
    .filter-chip, .history-search-wrap input, .history-row, .history-icon { background: var(--b-surface-2); }
  }
  @media (max-width: 760px) {
    .history-main { padding: 14px; }
    .history-card { padding: 13px; border-radius: 13px; }
    .history-search-wrap { max-width: none; flex-basis: 100%; }
    .history-row {
      grid-template-columns: 34px minmax(0, 1fr) auto;
      grid-template-areas: "icon main status" "actions actions actions" "detail detail detail";
      gap: 6px 9px; padding: 9px;
    }
    .history-icon { width: 32px; height: 40px; }
    .history-actions { justify-content: flex-start; gap: 4px; }
    .history-actions .row-action { padding: 4px 7px; font-size: 11px; }
  }
  /* ---------------------------------------------------- saved templates */
  @media (max-width: 760px) {
    .templates-main { padding: 14px; }
    .templates-search-wrap { max-width: none; flex-basis: 100%; }
    .templates-toolbar-actions { width: 100%; }
    .templates-toolbar-actions .btn { flex: 1 1 auto; }
    .template-row { grid-template-columns: 34px minmax(0, 1fr); grid-template-areas: "icon main" "actions actions" "preview preview"; gap: 6px 9px; padding: 9px; }
    .template-icon { width: 32px; height: 40px; }
    .template-actions { justify-content: flex-start; gap: 4px; }
    .template-actions .row-action { padding: 4px 7px; font-size: 11px; }
  }
  /* ---------------------------------------------------- template editor */
  @media (max-width: 760px) {
    .template-editor-main { padding: 14px 14px 0; }
    .template-editor-grid { grid-template-columns: 1fr; }
    .template-editor-html { min-height: 220px; }
    .template-editor-settings { padding: 12px; }
    .template-editor-footer {
      position: sticky; bottom: 0; margin: 10px -14px 0; padding: 10px 14px;
      border-top: 1px solid var(--b-line); box-shadow: 0 -4px 12px rgba(40, 33, 22, 0.08);
    }
    .template-editor-actions { width: 100%; }
    .template-editor-actions .btn { flex: 1 1 0; }
  }
</style>
</head>
<body>
  <div id="pane">
    <div class="pane-head">
      <h1>colophon ui</h1>
      <div class="pane-actions">
        <button id="openTemplates" class="batch-open" type="button">Saved templates</button>
        <button id="openTemplateEditor" class="batch-open" type="button">Template editor</button>
        <button id="openHistory" class="batch-open" type="button">History</button>
        <button id="openBatch" class="batch-open" type="button">Batch conversion</button>
      </div>
    </div>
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
  <div id="batchScreen" class="batch-screen hidden" role="region" aria-label="Batch conversion">
    <header class="batch-header">
      <div class="batch-brand">
        <span class="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/><path d="M10 13h6M10 17h6"/></svg>
        </span>
        <div>
          <div class="brand-name">${PRODUCT_NAME}</div>
          <div class="brand-sub">Batch conversion · local UI</div>
        </div>
      </div>
      <div class="batch-header-right">
        <span class="conn-status" id="batchConn" data-state="connecting" role="status"><span class="conn-dot" aria-hidden="true"></span><span id="batchConnText">Connecting…</span></span>
        <button id="closeBatch" class="btn ghost" type="button">Single convert</button>
      </div>
    </header>
    <main class="batch-main">
      <section class="setup-card" aria-label="Batch setup">
        <div class="drop-grid">
          <div class="dropzone" id="templateDrop" role="button" tabindex="0" aria-label="Choose an HTML template">
            <input type="file" id="templateInput" accept=".html,.htm,text/html" hidden>
            <div class="drop-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/></svg>
            </div>
            <div class="drop-title">Template <span class="req-tag">required</span></div>
            <div class="drop-hint" id="templateHint">Drop an HTML template here or click to browse</div>
            <div class="drop-file hidden" id="templateFile"></div>
            <button type="button" class="drop-clear hidden" id="clearTemplate">Remove</button>
          </div>
          <div class="dropzone" id="dataDrop" role="button" tabindex="0" aria-label="Choose an optional CSV or JSON data file">
            <input type="file" id="dataInput" accept=".csv,.json,text/csv,application/json" hidden>
            <div class="drop-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/><path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/></svg>
            </div>
            <div class="drop-title">Data file <span class="optional-tag">optional</span></div>
            <div class="drop-hint" id="dataHint">Drop a CSV or JSON file here or click to browse. Without one, the template converts once.</div>
            <div class="drop-file hidden" id="dataFile"></div>
            <button type="button" class="drop-clear hidden" id="clearData">Remove</button>
          </div>
        </div>
        <div class="settings-row">
          <fieldset class="profile-field">
            <legend>Profile</legend>
            <div class="profile-chips" id="profileChips">${PROFILE_CHIPS}</div>
          </fieldset>
          <div class="budget-field">
            <label for="batchMaxPages">Page budget</label>
            <div class="budget-wrap">
              <input type="number" id="batchMaxPages" min="1" step="1" inputmode="numeric" placeholder="No limit">
              <span>pages</span>
            </div>
          </div>
          <button id="batchRun" class="btn primary batch-run" type="button" disabled>Run batch</button>
        </div>
        <div id="setupError" class="setup-error hidden" role="alert"></div>
      </section>
      <section class="records-card" aria-labelledby="recordsTitle">
        <div class="records-head">
          <div>
            <h2 id="recordsTitle">Records</h2>
            <div class="records-sub" id="recordsSub">Choose a template to get started.</div>
          </div>
        </div>
        <div id="batchEmpty" class="batch-state empty">
          <div class="state-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M8 9v11"/></svg>
          </div>
          <h3>No batch yet</h3>
          <p>Pick an HTML template and an optional CSV or JSON data file above, then run the batch to see one row per record.</p>
        </div>
        <div id="batchLoading" class="batch-state loading hidden" role="status" aria-live="polite">
          <span class="spinner" aria-hidden="true"></span><span id="batchLoadingText">Preparing batch…</span>
        </div>
        <div id="batchError" class="batch-state error hidden" role="alert">
          <div class="state-icon" aria-hidden="true">!</div>
          <div>
            <h3 id="batchErrorTitle">Batch could not start</h3>
            <p id="batchErrorText"></p>
          </div>
        </div>
        <ul id="recordList" class="record-list hidden" aria-label="Batch records"></ul>
      </section>
    </main>
    <footer class="batch-bar" id="batchBar" aria-label="Batch summary">
      <div class="batch-counts" aria-live="polite">
        <span class="count pass"><span class="count-dot" aria-hidden="true"></span>Passed <strong id="countPassed">0</strong></span>
        <span class="count fail"><span class="count-dot" aria-hidden="true"></span>Failed <strong id="countFailed">0</strong></span>
        <span class="count skip"><span class="count-dot" aria-hidden="true"></span>Skipped <strong id="countSkipped">0</strong></span>
        <span class="batch-progress" id="batchProgress"></span>
      </div>
      <a id="downloadAll" class="btn primary disabled" aria-disabled="true">Download all</a>
    </footer>
  </div>
  <div id="historyScreen" class="batch-screen history-screen hidden" role="region" aria-label="Conversion history">
    <header class="batch-header">
      <div class="batch-brand">
        <span class="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>
        </span>
        <div>
          <div class="brand-name">${PRODUCT_NAME}</div>
          <div class="brand-sub">Conversion history · local UI</div>
        </div>
      </div>
      <div class="batch-header-right">
        <span class="conn-status" id="historyConn" data-state="connecting" role="status"><span class="conn-dot" aria-hidden="true"></span><span id="historyConnText">Connecting…</span></span>
        <button id="closeHistory" class="btn ghost" type="button">Single convert</button>
      </div>
    </header>
    <main class="history-main">
      <section class="history-toolbar" aria-label="History filters">
        <div class="history-filters" role="group" aria-label="Filter conversions">
          <button type="button" class="filter-chip history-filter active" data-filter="all" aria-pressed="true">All</button>
          <button type="button" class="filter-chip history-filter" data-filter="passed" aria-pressed="false">Passed</button>
          <button type="button" class="filter-chip history-filter" data-filter="failed" aria-pressed="false">Failed</button>
        </div>
        <div class="history-search-wrap">
          <label class="sr-only" for="historySearch">Search conversions</label>
          <input type="search" id="historySearch" placeholder="Search conversions" autocomplete="off">
        </div>
      </section>
      <section class="records-card history-card" aria-labelledby="historyTitle">
        <div class="records-head">
          <div>
            <h2 id="historyTitle">Recent conversions</h2>
            <div class="records-sub" id="historySub">Local conversions from this session, newest first.</div>
          </div>
          <div class="history-head-actions">
            <button id="historyRetryFailed" class="btn ghost" type="button" disabled>Retry failed</button>
            <button id="historyClear" class="btn ghost" type="button" disabled>Clear history</button>
            <button id="historyExport" class="btn ghost" type="button" disabled>Export JSON</button>
            <button id="historyRefresh" class="btn ghost" type="button">Refresh</button>
          </div>
        </div>
        <div id="historyEmpty" class="batch-state empty hidden">
          <div class="state-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>
          </div>
          <h3 id="historyEmptyTitle">No conversions yet</h3>
          <p id="historyEmptyText">Convert a document or run a batch; completed conversions appear here.</p>
        </div>
        <div id="historyLoading" class="batch-state loading" role="status" aria-live="polite">
          <span class="spinner" aria-hidden="true"></span><span id="historyLoadingText">Loading history…</span>
        </div>
        <div id="historyError" class="batch-state error hidden" role="alert">
          <div class="state-icon" aria-hidden="true">!</div>
          <div>
            <h3>Could not load history</h3>
            <p id="historyErrorText"></p>
          </div>
        </div>
        <div id="historyActionError" class="setup-error hidden" role="alert"></div>
        <div id="historyClearConfirm" class="history-confirm hidden" role="alertdialog" aria-modal="false" aria-labelledby="historyClearTitle" aria-describedby="historyClearText">
          <div>
            <strong id="historyClearTitle">Clear conversion history?</strong>
            <p id="historyClearText">This removes all session history entries and their session PDF, receipt, and proof sheet copies.</p>
          </div>
          <div class="history-confirm-actions">
            <button id="confirmClearHistory" class="btn ghost" type="button">Confirm clear</button>
            <button id="cancelClearHistory" class="btn ghost" type="button">Cancel</button>
          </div>
        </div>
        <ul id="historyList" class="history-list hidden" aria-label="Conversion history"></ul>
      </section>
    </main>
  </div>
  <div id="templatesScreen" class="batch-screen templates-screen hidden" role="region" aria-label="Saved templates">
    <header class="batch-header">
      <div class="batch-brand">
        <span class="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
        </span>
        <div>
          <div class="brand-name">${PRODUCT_NAME}</div>
          <div class="brand-sub">Saved templates · local UI</div>
        </div>
      </div>
      <div class="batch-header-right">
        <span class="conn-status" id="templatesConn" data-state="connecting" role="status"><span class="conn-dot" aria-hidden="true"></span><span id="templatesConnText">Connecting…</span></span>
        <button id="closeTemplates" class="btn ghost" type="button">Single convert</button>
      </div>
    </header>
    <main class="templates-main">
      <section class="templates-toolbar" aria-label="Saved template tools">
        <div class="templates-search-wrap">
          <label class="sr-only" for="templatesSearch">Search templates</label>
          <input type="search" id="templatesSearch" placeholder="Search templates" autocomplete="off">
        </div>
        <div class="templates-toolbar-actions">
          <button id="templatesImport" class="btn ghost" type="button">Import JSON</button>
          <input type="file" id="templatesImportInput" accept=".json,application/json" hidden>
          <button id="templatesExport" class="btn ghost" type="button" disabled>Export JSON</button>
          <button id="newTemplate" class="btn ghost" type="button">New template</button>
          <button id="saveCurrentTemplate" class="btn primary" type="button">Save current template</button>
        </div>
      </section>
      <section class="records-card history-card" aria-labelledby="templatesTitle">
        <div class="records-head">
          <div>
            <h2 id="templatesTitle">Saved templates</h2>
            <div class="records-sub" id="templatesSub">Named HTML templates with their default profile and page budget.</div>
          </div>
          <button id="templatesRefresh" class="btn ghost" type="button">Refresh</button>
        </div>
        <div id="templatesSavePanel" class="template-save hidden">
          <div class="template-save-field">
            <label for="templateSaveName">Template name</label>
            <input type="text" id="templateSaveName" placeholder="invoice-template.html" autocomplete="off">
          </div>
          <div class="template-save-actions">
            <button id="confirmSaveTemplate" class="btn primary" type="button">Save template</button>
            <button id="cancelSaveTemplate" class="btn ghost" type="button">Cancel</button>
          </div>
          <div class="template-save-meta" id="templateSaveMeta"></div>
          <div id="templateSaveError" class="setup-error hidden" role="alert"></div>
        </div>
        <div id="templatesActionError" class="setup-error hidden" role="alert"></div>
        <div id="templatesEmpty" class="batch-state empty hidden">
          <div class="state-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
          </div>
          <h3 id="templatesEmptyTitle">No saved templates</h3>
          <p id="templatesEmptyText">Load a template in Batch conversion, then save it here for reuse.</p>
        </div>
        <div id="templatesLoading" class="batch-state loading" role="status" aria-live="polite">
          <span class="spinner" aria-hidden="true"></span><span id="templatesLoadingText">Loading saved templates…</span>
        </div>
        <div id="templatesError" class="batch-state error hidden" role="alert">
          <div class="state-icon" aria-hidden="true">!</div>
          <div>
            <h3>Could not load templates</h3>
            <p id="templatesErrorText"></p>
          </div>
        </div>
        <ul id="templatesList" class="templates-list hidden" aria-label="Saved templates"></ul>
      </section>
    </main>
  </div>
  <div id="templateEditorScreen" class="batch-screen template-editor-screen hidden" role="region" aria-label="Template editor">
    <header class="batch-header">
      <div class="batch-brand">
        <span class="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/><path d="M10 13h6M10 17h4"/></svg>
        </span>
        <div>
          <div class="brand-name">${PRODUCT_NAME}</div>
          <div class="brand-sub">Template editor · local UI</div>
        </div>
      </div>
      <div class="batch-header-right">
        <span class="conn-status" id="templateEditorConn" data-state="connecting" role="status"><span class="conn-dot" aria-hidden="true"></span><span id="templateEditorConnText">Connecting…</span></span>
      </div>
    </header>
    <main class="template-editor-main">
      <div id="templateEditorLoading" class="batch-state loading hidden" role="status" aria-live="polite">
        <span class="spinner" aria-hidden="true"></span><span id="templateEditorLoadingText">Loading template…</span>
      </div>
      <div id="templateEditorLoadError" class="batch-state error hidden" role="alert">
        <div class="state-icon" aria-hidden="true">!</div>
        <div>
          <h3>Could not load template</h3>
          <p id="templateEditorLoadErrorText"></p>
        </div>
      </div>
      <section id="templateEditorWorkspace" class="template-editor-card hidden" aria-label="Template workspace">
        <div class="template-editor-grid">
          <div class="template-editor-left">
            <label class="template-editor-label" for="templateEditorHtml">HTML</label>
            <textarea id="templateEditorHtml" class="template-editor-html" spellcheck="false" placeholder="Write or paste HTML here"></textarea>
            <div id="templateEditorCounts" class="template-editor-counts" aria-live="polite">0 characters · 0 lines</div>
            <div id="templateEditorPlaceholders" class="template-editor-placeholders" aria-label="Template placeholders">
              <div class="template-editor-placeholders-head">
                <span class="template-editor-placeholders-title">Placeholders</span>
                <span id="templateEditorPlaceholderCount" class="template-editor-placeholders-summary">0 fields</span>
              </div>
              <ul id="templateEditorPlaceholderList" class="template-editor-placeholder-list"></ul>
              <div id="templateEditorPlaceholderEmpty" class="template-editor-placeholder-empty">No {{field}} placeholders detected.</div>
              <div id="templateEditorPlaceholderWarnings" class="template-editor-placeholder-warnings hidden" role="status" aria-live="polite"></div>
            </div>
          </div>
          <aside class="template-editor-settings" aria-label="Template settings">
            <div class="template-editor-field">
              <label for="templateEditorName">Template name</label>
              <input type="text" id="templateEditorName" placeholder="invoice-template.html" autocomplete="off">
            </div>
            <fieldset class="profile-field" id="templateEditorProfile">
              <legend>Profile</legend>
              <div class="profile-chips" id="templateEditorProfileChips">${EDITOR_PROFILE_CHIPS}</div>
            </fieldset>
            <div class="template-editor-field">
              <label for="templateEditorMaxPages">Page budget</label>
              <input type="number" id="templateEditorMaxPages" min="1" step="1" inputmode="numeric" placeholder="No limit">
            </div>
          </aside>
        </div>
        <div id="templateEditorRevisions" class="template-editor-revisions" aria-label="Template revisions">
          <div class="template-editor-revisions-head">
            <span class="template-editor-revisions-title">Revision history</span>
            <span id="templateEditorRevisionCount" class="template-editor-revisions-summary">0 revisions</span>
          </div>
          <ul id="templateEditorRevisionList" class="template-editor-revision-list"></ul>
          <div id="templateEditorRevisionEmpty" class="template-editor-revision-empty">No previous revisions yet.</div>
        </div>
        <div id="templateEditorFormError" class="setup-error hidden" role="alert"></div>
      </section>
      <div class="template-editor-footer">
        <div id="templateEditorSaved" class="template-editor-saved hidden" role="status" aria-live="polite"></div>
        <div class="template-editor-actions">
          <button id="templateEditorSave" class="btn primary" type="button" disabled>Save template</button>
          <button id="templateEditorUseInBatch" class="btn ghost" type="button" disabled>Use in batch</button>
          <button id="templateEditorCancel" class="btn ghost" type="button">Cancel</button>
        </div>
      </div>
    </main>
  </div>
  <div id="receiptModal" class="modal hidden" role="dialog" aria-modal="true" aria-labelledby="receiptTitle">
    <div class="modal-card">
      <header>
        <h2 id="receiptTitle">Receipt</h2>
        <button id="closeReceipt" class="btn ghost" type="button">Close</button>
      </header>
      <div id="receiptBody" class="receipt-body"></div>
    </div>
  </div>
<script>
  const log = (m) => { document.getElementById('log').textContent += m + '\\n'; };
  const status = (m) => { document.getElementById('status').textContent = m; };
  const KEY_PLACE = '__TYP_KEY__';
  const analyzeTemplatePlaceholders = ${ANALYZE_PLACEHOLDERS_SOURCE};
  const templateEditorBatchTemplate = ${TEMPLATE_EDITOR_BATCH_SOURCE};
  const colophonUi = (window.colophonUi = window.colophonUi || {});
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
(function initBatchScreen() {
  var el = function (id) { return document.getElementById(id); };
  var templateFile = null;
  var dataFile = null;
  var batchJob = null;
  var batchSubmitting = false;
  var pollTimer = null;
  var rowMap = {};
  var lastReceiptFocus = null;
  var statusText = { queued: 'Queued', converting: 'Converting', passed: 'Passed', failed: 'Failed', skipped: 'Skipped' };

  function api(path) {
    return path + (path.indexOf('?') === -1 ? '?' : '&') + 'key=' + encodeURIComponent(KEY_PLACE);
  }
  function fmtBytes(n) {
    if (!Number.isFinite(n) || n < 0) return '';
    if (n < 1024) return Math.round(n) + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }
  function extOf(name) {
    var s = String(name || '');
    var i = s.lastIndexOf('.');
    return i === -1 ? '' : s.slice(i).toLowerCase();
  }
  function readFileText(file) {
    if (file && typeof file.text === 'function') return file.text();
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || '')); };
      reader.onerror = function () { reject(reader.error || new Error('Could not read file')); };
      reader.readAsText(file);
    });
  }
  function setSetupError(msg) {
    var node = el('setupError');
    if (!msg) { node.textContent = ''; node.classList.add('hidden'); }
    else { node.textContent = msg; node.classList.remove('hidden'); }
  }
  function updateRunButton() {
    var button = el('batchRun');
    var missing = !templateFile || batchSubmitting;
    button.disabled = missing;
  }
  function updateReadyHint() {
    if (batchJob) return;
    var sub = el('recordsSub');
    if (templateFile && dataFile) {
      sub.textContent = 'Ready to run ' + templateFile.name + ' with ' + dataFile.name + '.';
    } else if (templateFile) {
      sub.textContent = 'Ready to run ' + templateFile.name + ' once (no data file).';
    } else {
      sub.textContent = 'Choose a template to get started.';
    }
  }
  function updateChosen(kind, file) {
    var isTemplate = kind === 'template';
    var display = el(isTemplate ? 'templateFile' : 'dataFile');
    var clear = el(isTemplate ? 'clearTemplate' : 'clearData');
    var zone = el(isTemplate ? 'templateDrop' : 'dataDrop');
    if (file) {
      display.textContent = file.name + ' · ' + fmtBytes(file.size);
      display.title = file.name;
      display.classList.remove('hidden');
      clear.classList.remove('hidden');
      zone.classList.add('has-file');
    } else {
      display.textContent = '';
      display.removeAttribute('title');
      display.classList.add('hidden');
      clear.classList.add('hidden');
      zone.classList.remove('has-file');
    }
    updateRunButton();
    updateReadyHint();
  }
  async function handleTemplateFile(file) {
    setSetupError('');
    var ext = extOf(file.name);
    if (ext !== '.html' && ext !== '.htm') {
      setSetupError('Template must be an HTML file (.html or .htm).');
      return;
    }
    try {
      var text = await readFileText(file);
      if (!String(text || '').trim()) {
        setSetupError('The selected template is empty.');
        return;
      }
      templateFile = { name: file.name, html: text, size: file.size || text.length };
      updateChosen('template', templateFile);
    } catch (e) {
      setSetupError('Could not read the template file: ' + ((e && e.message) || String(e)));
    }
  }
  async function handleDataFile(file) {
    setSetupError('');
    var ext = extOf(file.name);
    if (ext !== '.csv' && ext !== '.json') {
      setSetupError('Data file must be a CSV (.csv) or JSON (.json) file.');
      return;
    }
    try {
      var text = await readFileText(file);
      if (!String(text || '').trim()) {
        setSetupError('The selected data file is empty.');
        return;
      }
      dataFile = { name: file.name, text: text, size: file.size || text.length };
      updateChosen('data', dataFile);
    } catch (e) {
      setSetupError('Could not read the data file: ' + ((e && e.message) || String(e)));
    }
  }
  function setupZone(zoneId, inputId, onFile) {
    var zone = el(zoneId);
    var input = el(inputId);
    zone.addEventListener('click', function (ev) {
      if (ev.target === input) return;
      if (ev.target && ev.target.closest && ev.target.closest('.drop-clear')) return;
      input.click();
    });
    zone.addEventListener('keydown', function (ev) {
      if (ev.target !== zone) return;
      if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'Spacebar') {
        ev.preventDefault();
        input.click();
      }
    });
    zone.addEventListener('dragenter', function (ev) { ev.preventDefault(); zone.classList.add('drag'); });
    zone.addEventListener('dragover', function (ev) {
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
      zone.classList.add('drag');
    });
    zone.addEventListener('dragleave', function (ev) { ev.preventDefault(); zone.classList.remove('drag'); });
    zone.addEventListener('drop', function (ev) {
      ev.preventDefault();
      zone.classList.remove('drag');
      var file = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
      if (file) onFile(file);
    });
    input.addEventListener('change', function () {
      var file = input.files && input.files[0];
      if (file) onFile(file);
      input.value = '';
    });
  }
  setupZone('templateDrop', 'templateInput', handleTemplateFile);
  setupZone('dataDrop', 'dataInput', handleDataFile);
  el('clearTemplate').addEventListener('click', function (ev) {
    ev.stopPropagation();
    templateFile = null;
    setSetupError('');
    updateChosen('template', null);
  });
  el('clearData').addEventListener('click', function (ev) {
    ev.stopPropagation();
    dataFile = null;
    setSetupError('');
    updateChosen('data', null);
  });
  el('batchMaxPages').addEventListener('input', function () { setSetupError(''); });

  function showEmpty() { el('batchEmpty').classList.remove('hidden'); }
  function hideEmpty() { el('batchEmpty').classList.add('hidden'); }
  function showLoading(msg) {
    el('batchLoadingText').textContent = msg || 'Loading…';
    el('batchLoading').classList.remove('hidden');
  }
  function hideLoading() { el('batchLoading').classList.add('hidden'); }
  function showList() { el('recordList').classList.remove('hidden'); }
  function hideList() { el('recordList').classList.add('hidden'); }
  function showError(title, message, keepList) {
    el('batchErrorTitle').textContent = title;
    el('batchErrorText').textContent = message || '';
    el('batchError').classList.remove('hidden');
    hideLoading();
    hideEmpty();
    if (!keepList) hideList();
  }
  function hideError() { el('batchError').classList.add('hidden'); }
  function resetRows() {
    var list = el('recordList');
    while (list.firstChild) list.removeChild(list.firstChild);
    rowMap = {};
  }
  function updateSummary(batch) {
    var c = batch && batch.counts ? batch.counts : { passed: 0, failed: 0, skipped: 0, total: 0, pending: 0, pdfCount: 0 };
    el('countPassed').textContent = String(c.passed || 0);
    el('countFailed').textContent = String(c.failed || 0);
    el('countSkipped').textContent = String(c.skipped || 0);
    var total = c.total || 0;
    var done = (c.passed || 0) + (c.failed || 0) + (c.skipped || 0);
    var progress = '';
    if (total && done < total) progress = done + ' of ' + total + ' done';
    else if (total && done === total) progress = total + ' record(s) complete';
    el('batchProgress').textContent = progress;
    var link = el('downloadAll');
    var canDownload = !!(batch && batch.downloadUrl && c.pdfCount > 0);
    if (canDownload) {
      link.href = api(batch.downloadUrl);
      link.setAttribute('download', '');
      link.classList.remove('disabled');
      link.setAttribute('aria-disabled', 'false');
    } else {
      link.removeAttribute('href');
      link.removeAttribute('download');
      link.classList.add('disabled');
      link.setAttribute('aria-disabled', 'true');
    }
  }
  el('downloadAll').addEventListener('click', function (ev) {
    if (this.getAttribute('aria-disabled') === 'true') ev.preventDefault();
  });

  function batchDetailLine(label, value, extraClass) {
    var span = document.createElement('span');
    if (extraClass) span.className = extraClass;
    span.appendChild(document.createTextNode(label + ': '));
    var strong = document.createElement('strong');
    strong.textContent = value == null || value === '' ? '—' : String(value);
    span.appendChild(strong);
    return span;
  }
  function renderRowDetails(host, rec) {
    if (!host) return;
    while (host.firstChild) host.removeChild(host.firstChild);
    var verification = rec.verification || {};
    host.appendChild(batchDetailLine('Verification', verification.summary || statusText[rec.status] || rec.status));
    host.appendChild(batchDetailLine('Output size', fmtBytes(rec.bytes) || '—'));
    host.appendChild(batchDetailLine('Pages', rec.pages == null ? '—' : rec.pages));
    if (verification.total > 0) {
      host.appendChild(batchDetailLine('Checks', (verification.passed || 0) + ' passed, ' + (verification.failed || 0) + ' failed'));
    }
    host.appendChild(batchDetailLine('Receipt status', rec.receiptStatus || (rec.hasReceipt ? 'Available' : 'None')));
    host.appendChild(batchDetailLine('Receipt id', rec.receiptId || '—'));
    host.appendChild(batchDetailLine('Proof sheet', rec.hasProof ? 'Available' : 'Not available'));
    if (rec.error) host.appendChild(batchDetailLine('Error', rec.error, 'record-detail-error'));
  }

  function buildRow(index) {
    var li = document.createElement('li');
    li.className = 'record-row';
    li.dataset.index = String(index);
    var thumb = document.createElement('a');
    thumb.className = 'record-thumb';
    var sheet = document.createElement('div');
    sheet.className = 'thumb-sheet';
    sheet.setAttribute('aria-hidden', 'true');
    var head = document.createElement('span');
    head.className = 'thumb-head';
    sheet.appendChild(head);
    for (var i = 0; i < 3; i++) {
      var line = document.createElement('span');
      line.className = 'thumb-line' + (i === 2 ? ' short' : '');
      sheet.appendChild(line);
    }
    thumb.appendChild(sheet);
    var main = document.createElement('div');
    main.className = 'record-main';
    var label = document.createElement('div');
    label.className = 'record-label';
    var sub = document.createElement('div');
    sub.className = 'record-sub hidden';
    main.appendChild(label);
    main.appendChild(sub);
    var statusWrap = document.createElement('div');
    statusWrap.className = 'record-status';
    var pill = document.createElement('span');
    pill.className = 'status-pill status-queued';
    statusWrap.appendChild(pill);
    var facts = document.createElement('div');
    facts.className = 'record-facts';
    var pages = document.createElement('span');
    pages.className = 'fact fact-pages';
    var receipt = document.createElement('span');
    receipt.className = 'fact fact-receipt';
    var receiptWord = document.createElement('span');
    receiptWord.className = 'receipt-word';
    receiptWord.textContent = 'Receipt ';
    var receiptState = document.createElement('span');
    receipt.appendChild(receiptWord);
    receipt.appendChild(receiptState);
    facts.appendChild(pages);
    facts.appendChild(receipt);
    var actions = document.createElement('div');
    actions.className = 'record-actions';
    var detail = document.createElement('div');
    detail.className = 'record-detail hidden';
    detail.setAttribute('aria-label', 'Record details');
    li.appendChild(thumb);
    li.appendChild(main);
    li.appendChild(statusWrap);
    li.appendChild(facts);
    li.appendChild(actions);
    li.appendChild(detail);
    li._batchRow = {
      thumb: thumb,
      label: label,
      sub: sub,
      pill: pill,
      pages: pages,
      receipt: receipt,
      receiptWord: receiptWord,
      receiptState: receiptState,
      actions: actions,
      detail: detail
    };
    return li;
  }
  function renderRowActions(host, rec, refs) {
    var busy = rec.status === 'queued' || rec.status === 'converting';
    var signature = rec.status + '|' + (rec.hasPdf ? '1' : '0') + '|' + (rec.hasReceipt ? '1' : '0') + '|' + (rec.hasProof ? '1' : '0');
    if (host.dataset.sig === signature) return;
    host.dataset.sig = signature;
    while (host.firstChild) host.removeChild(host.firstChild);
    if (rec.hasPdf && rec.pdfUrl) {
      var open = document.createElement('a');
      open.className = 'row-action';
      open.textContent = 'Open PDF';
      open.href = api(rec.pdfUrl);
      open.target = '_blank';
      open.rel = 'noopener';
      host.appendChild(open);
    } else {
      var openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'row-action';
      openBtn.textContent = 'Open PDF';
      openBtn.disabled = true;
      host.appendChild(openBtn);
    }
    if (rec.hasReceipt && rec.receiptUrl) {
      var view = document.createElement('button');
      view.type = 'button';
      view.className = 'row-action';
      view.textContent = 'View receipt';
      view.onclick = function () { openReceiptByIndex(rec.index); };
      host.appendChild(view);
    } else {
      var viewBtn = document.createElement('button');
      viewBtn.type = 'button';
      viewBtn.className = 'row-action';
      viewBtn.textContent = 'View receipt';
      viewBtn.disabled = true;
      host.appendChild(viewBtn);
    }
    if (rec.hasReceipt && rec.hasProof && rec.proofUrl) {
      var proof = document.createElement('a');
      proof.className = 'row-action';
      proof.textContent = 'Proof sheet';
      proof.href = api(rec.proofUrl);
      proof.target = '_blank';
      proof.rel = 'noopener';
      host.appendChild(proof);
    } else {
      var proofBtn = document.createElement('button');
      proofBtn.type = 'button';
      proofBtn.className = 'row-action';
      proofBtn.textContent = 'Proof sheet';
      proofBtn.disabled = true;
      host.appendChild(proofBtn);
    }
    var retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'row-action';
    retry.textContent = 'Retry';
    retry.disabled = busy;
    retry.onclick = function () { retryRecord(rec.index); };
    host.appendChild(retry);
    var detailsButton = document.createElement('button');
    detailsButton.type = 'button';
    detailsButton.className = 'row-action';
    var detailNode = refs && refs.detail ? refs.detail : null;
    var detailOpen = detailNode ? !detailNode.classList.contains('hidden') : false;
    detailsButton.textContent = detailOpen ? 'Hide details' : 'Details';
    detailsButton.setAttribute('aria-expanded', detailOpen ? 'true' : 'false');
    detailsButton.onclick = function () {
      if (!detailNode) return;
      var next = detailNode.classList.contains('hidden');
      detailNode.classList.toggle('hidden', !next);
      detailsButton.setAttribute('aria-expanded', next ? 'true' : 'false');
      detailsButton.textContent = next ? 'Hide details' : 'Details';
    };
    host.appendChild(detailsButton);
  }
  function updateRow(li, rec) {
    var refs = li._batchRow;
    li.dataset.status = rec.status;
    refs.label.textContent = rec.label;
    refs.label.title = rec.label;
    if (rec.error) {
      refs.sub.textContent = rec.error;
      refs.sub.title = rec.error;
      refs.sub.classList.remove('hidden');
      li.title = rec.error;
    } else {
      refs.sub.textContent = '';
      refs.sub.removeAttribute('title');
      refs.sub.classList.add('hidden');
      li.removeAttribute('title');
    }
    refs.pill.className = 'status-pill status-' + (rec.status || 'queued');
    refs.pill.textContent = statusText[rec.status] || rec.status || 'Queued';
    if (rec.status === 'failed' && rec.error) refs.pill.title = rec.error;
    else refs.pill.removeAttribute('title');
    refs.pages.textContent = rec.pages == null ? '—' : rec.pages + (rec.pages === 1 ? ' page' : ' pages');
    if (rec.receiptStatus) {
      refs.receiptWord.classList.remove('hidden');
      refs.receiptState.textContent = rec.receiptStatus;
      refs.receipt.className = 'fact fact-receipt ' + (rec.receiptStatus === 'passed' ? 'good' : 'bad');
    } else {
      refs.receiptWord.classList.add('hidden');
      refs.receiptState.textContent = 'No receipt';
      refs.receipt.className = 'fact fact-receipt';
    }
    if (rec.hasPdf && rec.pdfUrl) {
      refs.thumb.href = api(rec.pdfUrl);
      refs.thumb.target = '_blank';
      refs.thumb.rel = 'noopener';
      refs.thumb.setAttribute('aria-label', 'Open PDF for ' + rec.label);
      refs.thumb.removeAttribute('aria-disabled');
    } else {
      refs.thumb.removeAttribute('href');
      refs.thumb.removeAttribute('target');
      refs.thumb.removeAttribute('rel');
      refs.thumb.setAttribute('aria-disabled', 'true');
      refs.thumb.setAttribute('aria-label', rec.label + ' has no PDF yet');
    }
    renderRowDetails(refs.detail, rec);
    renderRowActions(refs.actions, rec, refs);
  }
  function reconcileRows(records) {
    var list = el('recordList');
    var seen = {};
    records.forEach(function (rec) {
      seen[String(rec.index)] = true;
      var key = String(rec.index);
      var li = rowMap[key];
      if (!li) {
        li = buildRow(rec.index);
        rowMap[key] = li;
        list.appendChild(li);
      }
      updateRow(li, rec);
    });
    Object.keys(rowMap).forEach(function (key) {
      if (!seen[key]) {
        var node = rowMap[key];
        if (node.parentNode) node.parentNode.removeChild(node);
        delete rowMap[key];
      }
    });
  }
  function renderBatch() {
    var batch = batchJob;
    if (!batch) {
      updateSummary(null);
      return;
    }
    hideError();
    var records = batch.records || [];
    var counts = batch.counts || { total: records.length, passed: 0, failed: 0, skipped: 0, queued: 0, converting: 0, pending: 0, pdfCount: 0 };
    updateSummary(batch);
    if (!records.length) {
      hideLoading();
      hideList();
      showEmpty();
      return;
    }
    if (counts.pending > 0) {
      var active = records.filter(function (r) { return r.status === 'converting'; })[0];
      showLoading(active ? ('Converting ' + active.label + '…') : ('Queued ' + counts.queued + ' record(s)…'));
    } else {
      hideLoading();
    }
    hideEmpty();
    showList();
    var budget = batch.options && batch.options.maxPages != null ? ' · budget ' + batch.options.maxPages + ' page(s)' : '';
    el('recordsSub').textContent =
      records.length + ' record(s) · profile ' + ((batch.options && batch.options.profile) || 'web') + budget;
    reconcileRows(records);
  }

  function closeReceipt() {
    var modal = el('receiptModal');
    if (modal.classList.contains('hidden')) return;
    modal.classList.add('hidden');
    el('receiptBody').textContent = '';
    if (lastReceiptFocus && lastReceiptFocus.focus) lastReceiptFocus.focus();
    lastReceiptFocus = null;
  }
  function findRecord(index) {
    if (!batchJob) return null;
    var list = batchJob.records || [];
    for (var i = 0; i < list.length; i++) if (list[i].index === index) return list[i];
    return null;
  }
  function renderReceipt(body, receipt) {
    body.textContent = '';
    var summary = document.createElement('div');
    summary.className = 'receipt-summary';
    var addChip = function (text, cls) {
      if (!text) return;
      var chip = document.createElement('span');
      chip.className = 'receipt-chip' + (cls ? ' ' + cls : '');
      chip.textContent = text;
      summary.appendChild(chip);
    };
    var status = receipt && receipt.status ? String(receipt.status) : 'unknown';
    addChip('status: ' + status, status === 'passed' ? 'good' : status === 'failed' ? 'bad' : '');
    if (receipt && receipt.receiptId) addChip(receipt.receiptId);
    if (receipt && receipt.output) addChip((receipt.output.pages || 0) + ' page(s)');
    if (receipt && receipt.output) addChip(fmtBytes(receipt.output.bytes));
    body.appendChild(summary);
    var pre = document.createElement('pre');
    pre.textContent = JSON.stringify(receipt, null, 2);
    body.appendChild(pre);
  }
  async function openReceiptByIndex(index) {
    var rec = findRecord(index);
    if (!rec || !rec.receiptUrl) return;
    lastReceiptFocus = document.activeElement;
    el('receiptTitle').textContent = 'Receipt · ' + rec.label;
    var body = el('receiptBody');
    body.textContent = '';
    var loading = document.createElement('div');
    loading.className = 'muted';
    loading.textContent = 'Loading receipt…';
    body.appendChild(loading);
    el('receiptModal').classList.remove('hidden');
    el('closeReceipt').focus();
    try {
      var r = await fetch(api(rec.receiptUrl));
      var j = await r.json().catch(function () { return { ok: false, error: 'Unreadable receipt response.' }; });
      if (!r.ok || !j.ok) throw new Error(j.error || 'Request failed (' + r.status + ')');
      renderReceipt(body, j.receipt);
    } catch (e) {
      body.textContent = '';
      var err = document.createElement('div');
      err.className = 'batch-state error';
      err.textContent = 'Could not load receipt: ' + ((e && e.message) || String(e));
      body.appendChild(err);
    }
  }
  el('closeReceipt').addEventListener('click', closeReceipt);
  el('receiptModal').addEventListener('click', function (ev) { if (ev.target === el('receiptModal')) closeReceipt(); });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && !el('receiptModal').classList.contains('hidden')) closeReceipt();
  });

  function stopPolling() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }
  function startPolling() {
    stopPolling();
    if (!batchJob || !batchJob.counts || !batchJob.counts.pending) return;
    var id = batchJob.id;
    async function tick() {
      if (!batchJob || batchJob.id !== id) return;
      if (!batchJob.counts || !batchJob.counts.pending) return;
      try {
        var r = await fetch(api('/batch/' + id));
        var j = await r.json().catch(function () { return { ok: false, error: 'Unreadable batch response.' }; });
        if (!r.ok || !j.ok) throw new Error(j.error || 'Request failed (' + r.status + ')');
        batchJob = j.batch;
        renderBatch();
        if (batchJob.counts && batchJob.counts.pending > 0) pollTimer = setTimeout(tick, 350);
        else pollTimer = null;
      } catch (e) {
        pollTimer = null;
        showError('Could not refresh the batch', (e && e.message) || String(e));
      }
    }
    pollTimer = setTimeout(tick, 120);
  }
  async function retryRecord(index) {
    if (!batchJob || batchSubmitting) return;
    hideError();
    try {
      var r = await fetch(api('/batch/' + batchJob.id + '/records/' + index + '/retry'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}'
      });
      var j = await r.json().catch(function () { return { ok: false, error: 'Unreadable response.' }; });
      if (!r.ok || !j.ok) throw new Error(j.error || 'Retry failed (' + r.status + ')');
      batchJob = j.batch;
      renderBatch();
      if (batchJob.counts && batchJob.counts.pending > 0) startPolling();
    } catch (e) {
      showError('Could not retry record', (e && e.message) || String(e), true);
    }
  }
  async function startBatch() {
    if (batchSubmitting) return;
    setSetupError('');
    if (!templateFile) {
      setSetupError('Pick an HTML template first.');
      return;
    }
    var rawBudget = el('batchMaxPages').value.trim();
    var maxPages = null;
    if (rawBudget !== '') {
      var n = Number(rawBudget);
      if (!Number.isInteger(n) || n < 1) {
        setSetupError('Page budget must be a whole number of pages, 1 or more.');
        return;
      }
      maxPages = n;
    }
    var profileInput = document.querySelector('input[name="batchProfile"]:checked');
    var payload = {
      template: { name: templateFile.name, html: templateFile.html },
      profile: profileInput ? profileInput.value : 'web'
    };
    if (dataFile) payload.data = { name: dataFile.name, text: dataFile.text };
    if (maxPages != null) payload.maxPages = maxPages;
    batchSubmitting = true;
    updateRunButton();
    stopPolling();
    batchJob = null;
    hideError();
    setSetupError('');
    hideEmpty();
    hideList();
    updateSummary(null);
    showLoading('Starting batch…');
    resetRows();
    try {
      var r = await fetch(api('/batch'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload)
      });
      var j = await r.json().catch(function () { return { ok: false, error: 'The server returned an unreadable response.' }; });
      if (!r.ok || !j.ok) throw new Error(j.error || 'Batch request failed (' + r.status + ')');
      batchJob = j.batch;
      renderBatch();
      if (batchJob && batchJob.counts && batchJob.counts.pending > 0) startPolling();
    } catch (e) {
      hideLoading();
      showError('Batch could not start', (e && e.message) || String(e));
    } finally {
      batchSubmitting = false;
      updateRunButton();
    }
  }
  el('batchRun').addEventListener('click', startBatch);
  el('batchMaxPages').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter' && !el('batchRun').disabled) startBatch();
  });

  function setConn(state, text) {
    [['batchConn', 'batchConnText'], ['historyConn', 'historyConnText'], ['templatesConn', 'templatesConnText'], ['templateEditorConn', 'templateEditorConnText']].forEach(function (pair) {
      var box = el(pair[0]);
      if (!box) return;
      box.setAttribute('data-state', state);
      var label = el(pair[1]);
      if (label) label.textContent = text;
    });
  }
  if (es && es.addEventListener) {
    es.addEventListener('open', function () { setConn('online', 'Connected'); });
    es.addEventListener('error', function () { setConn('offline', 'Reconnecting…'); });
    if (es.readyState === 1) setConn('online', 'Connected');
    else if (es.readyState === 2) setConn('offline', 'Reconnecting…');
  }
  el('openBatch').addEventListener('click', function () {
    el('batchScreen').classList.remove('hidden');
    if (batchJob && batchJob.counts && batchJob.counts.pending > 0) startPolling();
  });
  el('closeBatch').addEventListener('click', function () {
    stopPolling();
    closeReceipt();
    el('batchScreen').classList.add('hidden');
  });
  colophonUi.getBatchTemplate = function () {
    if (!templateFile) return null;
    var profileInput = document.querySelector('input[name="batchProfile"]:checked');
    var rawBudget = el('batchMaxPages').value.trim();
    var maxPages = null;
    if (rawBudget !== '') {
      var n = Number(rawBudget);
      if (Number.isInteger(n) && n >= 1) maxPages = n;
    }
    return {
      name: templateFile.name,
      html: templateFile.html,
      profile: profileInput ? profileInput.value : 'web',
      maxPages: maxPages
    };
  };
  colophonUi.loadBatchTemplate = function (tpl) {
    if (!tpl || typeof tpl.html !== 'string' || !tpl.html.trim()) return false;
    stopPolling();
    batchJob = null;
    batchSubmitting = false;
    hideError();
    setSetupError('');
    hideEmpty();
    hideLoading();
    hideList();
    updateSummary(null);
    resetRows();
    templateFile = { name: String(tpl.name || 'template.html'), html: tpl.html, size: tpl.html.length };
    updateChosen('template', templateFile);
    var wanted = typeof tpl.profile === 'string' && tpl.profile ? tpl.profile : 'web';
    var inputs = document.querySelectorAll('input[name="batchProfile"]');
    for (var i = 0; i < inputs.length; i++) {
      if (inputs[i].value === wanted) inputs[i].checked = true;
    }
    el('batchMaxPages').value = tpl.maxPages == null ? '' : String(tpl.maxPages);
    updateReadyHint();
    updateRunButton();
    return true;
  };
  updateRunButton();
  updateReadyHint();
})();
(function initHistoryScreen() {
  var el = function (id) { return document.getElementById(id); };
  var profileLabels = ${JSON.stringify(PROFILE_LABELS)};
  var entries = [];
  var currentFilter = 'all';
  var loading = false;
  var retrying = false;
  var clearing = false;
  var refreshTimer = null;

  function api(path) {
    return path + (path.indexOf('?') === -1 ? '?' : '&') + 'key=' + encodeURIComponent(KEY_PLACE);
  }
  function fmtBytes(n) {
    if (!Number.isFinite(n) || n < 0) return '';
    if (n < 1024) return Math.round(n) + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }
  function profileLabel(name) {
    return profileLabels[name] || name || 'Web';
  }
  function relTime(iso) {
    var t = Date.parse(iso || '');
    if (!Number.isFinite(t)) return '—';
    var diff = Date.now() - t;
    if (diff < 5000) return 'just now';
    if (diff < 60000) return Math.max(1, Math.floor(diff / 1000)) + 's ago';
    if (diff < 3600000) return Math.floor(diff / 60000) + 'm ago';
    if (diff < 86400000) return Math.floor(diff / 3600000) + 'h ago';
    return new Date(t).toLocaleString();
  }
  function statusLabel(status) {
    if (status === 'passed') return 'Passed';
    if (status === 'failed') return 'Failed';
    return 'Unverified';
  }
  function setActionError(msg) {
    var node = el('historyActionError');
    if (!msg) {
      node.textContent = '';
      node.classList.add('hidden');
    } else {
      node.textContent = msg;
      node.classList.remove('hidden');
    }
  }
  function updateHistoryActions() {
    var failedCount = 0;
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].status === 'failed') failedCount++;
    }
    var busy = loading || retrying || clearing;
    el('historyRetryFailed').disabled = busy || failedCount === 0;
    el('historyRetryFailed').title = failedCount
      ? 'Retry ' + failedCount + ' failed conversion' + (failedCount === 1 ? '' : 's')
      : 'No failed conversions';
    el('historyClear').disabled = busy || entries.length === 0;
    el('historyExport').disabled = busy || entries.length === 0;
  }
  function hideClearConfirm() {
    el('historyClearConfirm').classList.add('hidden');
  }
  function showState(which) {
    el('historyLoading').classList.toggle('hidden', which !== 'loading');
    el('historyEmpty').classList.toggle('hidden', which !== 'empty');
    el('historyError').classList.toggle('hidden', which !== 'error');
    el('historyList').classList.toggle('hidden', which !== 'list');
  }
  function detailLine(label, value, extraClass) {
    var span = document.createElement('span');
    if (extraClass) span.className = extraClass;
    span.appendChild(document.createTextNode(label + ': '));
    var strong = document.createElement('strong');
    strong.textContent = value == null || value === '' ? '—' : String(value);
    span.appendChild(strong);
    return span;
  }
  function rowButton(text, onClick, disabled) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'row-action';
    button.textContent = text;
    if (disabled) button.disabled = true;
    if (onClick) button.onclick = onClick;
    return button;
  }
  function renderHistoryReceipt(body, receipt) {
    body.textContent = '';
    var summary = document.createElement('div');
    summary.className = 'receipt-summary';
    var addChip = function (text, cls) {
      if (!text) return;
      var chip = document.createElement('span');
      chip.className = 'receipt-chip' + (cls ? ' ' + cls : '');
      chip.textContent = text;
      summary.appendChild(chip);
    };
    var status = receipt && receipt.status ? String(receipt.status) : 'unknown';
    addChip('status: ' + status, status === 'passed' ? 'good' : status === 'failed' ? 'bad' : '');
    if (receipt && receipt.receiptId) addChip(receipt.receiptId);
    if (receipt && receipt.output) addChip((receipt.output.pages || 0) + ' page(s)');
    if (receipt && receipt.output) addChip(fmtBytes(receipt.output.bytes));
    body.appendChild(summary);
    var pre = document.createElement('pre');
    pre.textContent = JSON.stringify(receipt, null, 2);
    body.appendChild(pre);
  }
  function openHistoryReceipt(entry, trigger) {
    if (!entry.receiptUrl) return;
    el('receiptTitle').textContent = 'Receipt · ' + entry.source;
    var body = el('receiptBody');
    body.textContent = '';
    var loadingNode = document.createElement('div');
    loadingNode.className = 'muted';
    loadingNode.textContent = 'Loading receipt…';
    body.appendChild(loadingNode);
    el('receiptModal').classList.remove('hidden');
    el('closeReceipt').focus();
    fetch(api(entry.receiptUrl))
      .then(function (r) {
        return r.json().catch(function () {
          return { ok: false, error: 'Unreadable receipt response.' };
        }).then(function (j) { return { r: r, j: j }; });
      })
      .then(function (res) {
        if (!res.r.ok || !res.j.ok) throw new Error(res.j.error || 'Request failed (' + res.r.status + ')');
        renderHistoryReceipt(body, res.j.receipt);
      })
      .catch(function (e) {
        body.textContent = '';
        var err = document.createElement('div');
        err.className = 'batch-state error';
        err.textContent = 'Could not load receipt: ' + ((e && e.message) || String(e));
        body.appendChild(err);
      });
    if (trigger && trigger.blur) trigger.blur();
  }
  function retryHistory(entry, button, row) {
    if (button.disabled || !entry.retryUrl) return;
    button.disabled = true;
    row.classList.add('busy');
    setActionError('');
    fetch(api(entry.retryUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    })
      .then(function (r) {
        return r.json().catch(function () {
          return { ok: false, error: 'Unreadable response.' };
        }).then(function (j) { return { r: r, j: j }; });
      })
      .then(function (res) {
        if (!res.r.ok || !res.j.ok) throw new Error(res.j.error || 'Retry failed (' + res.r.status + ')');
        if (res.j.entry) {
          var found = -1;
          for (var i = 0; i < entries.length; i++) {
            if (entries[i].id === res.j.entry.id) found = i;
          }
          if (found === -1) entries.unshift(res.j.entry);
          else entries[found] = res.j.entry;
          renderHistory();
        } else {
          loadHistory(true);
          if (refreshTimer) clearTimeout(refreshTimer);
          refreshTimer = setTimeout(function () { loadHistory(true); }, 800);
        }
      })
      .catch(function (e) {
        row.classList.remove('busy');
        button.disabled = false;
        setActionError('Retry failed: ' + ((e && e.message) || String(e)));
      });
  }
  function buildHistoryRow(entry) {
    var li = document.createElement('li');
    li.className = 'history-row';
    li.dataset.status = entry.status || 'failed';
    li.dataset.id = entry.id || '';
    li.dataset.kind = entry.kind || 'single';

    var icon = document.createElement('span');
    icon.className = 'history-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML =
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/><path d="M10 13h6M10 17h6"/></svg>';

    var main = document.createElement('div');
    main.className = 'history-main-col';
    var source = document.createElement('div');
    source.className = 'history-source';
    source.textContent = entry.source || 'Untitled conversion';
    source.title = entry.source || '';
    var meta = document.createElement('div');
    meta.className = 'history-meta';
    var badge = document.createElement('span');
    badge.className = 'profile-badge';
    badge.textContent = profileLabel(entry.profile);
    var pages = document.createElement('span');
    pages.textContent = entry.pages == null ? '— pages' : entry.pages + (entry.pages === 1 ? ' page' : ' pages');
    var time = document.createElement('span');
    time.textContent = relTime(entry.finishedAt || entry.createdAt);
    time.title = entry.finishedAt || entry.createdAt || '';
    meta.appendChild(badge);
    meta.appendChild(pages);
    meta.appendChild(time);
    main.appendChild(source);
    main.appendChild(meta);

    var statusWrap = document.createElement('div');
    statusWrap.className = 'history-status';
    var pill = document.createElement('span');
    pill.className = 'status-pill status-' + (entry.status || 'failed');
    pill.textContent = statusLabel(entry.status);
    if (entry.error) pill.title = entry.error;
    statusWrap.appendChild(pill);

    var actions = document.createElement('div');
    actions.className = 'history-actions';
    if (entry.pdfUrl) {
      var open = document.createElement('a');
      open.className = 'row-action';
      open.textContent = 'Open PDF';
      open.href = api(entry.pdfUrl);
      open.target = '_blank';
      open.rel = 'noopener';
      actions.appendChild(open);
    } else {
      actions.appendChild(rowButton('Open PDF', null, true));
    }
    actions.appendChild(rowButton('View receipt', function () { openHistoryReceipt(entry); }, !entry.receiptUrl));
    if (entry.receiptUrl && entry.proofUrl) {
      var proofLink = document.createElement('a');
      proofLink.className = 'row-action';
      proofLink.textContent = 'Proof sheet';
      proofLink.href = api(entry.proofUrl);
      proofLink.target = '_blank';
      proofLink.rel = 'noopener';
      actions.appendChild(proofLink);
    } else {
      actions.appendChild(rowButton('Proof sheet', null, true));
    }
    actions.appendChild(rowButton('Retry', function () { retryHistory(entry, this, li); }, !entry.retryUrl));

    var detail = document.createElement('div');
    detail.className = 'history-detail hidden';
    detail.appendChild(detailLine('Verification', (entry.verification && entry.verification.summary) || statusLabel(entry.status)));
    detail.appendChild(detailLine('Output size', fmtBytes(entry.bytes) || '—'));
    detail.appendChild(detailLine('Pages', entry.pages == null ? '—' : entry.pages));
    detail.appendChild(detailLine('Profile', profileLabel(entry.profile)));
    if (entry.verification && entry.verification.total != null) {
      detail.appendChild(detailLine('Checks', entry.verification.passed + ' passed, ' + entry.verification.failed + ' failed'));
    }
    if (entry.receiptId) detail.appendChild(detailLine('Receipt', entry.receiptId));
    if (entry.error) detail.appendChild(detailLine('Error', entry.error, 'history-detail-error'));

    var detailsButton = rowButton('Details', function () {
      var openDetails = detail.classList.contains('hidden');
      detail.classList.toggle('hidden', !openDetails);
      detailsButton.setAttribute('aria-expanded', openDetails ? 'true' : 'false');
      detailsButton.textContent = openDetails ? 'Hide details' : 'Details';
    }, false);
    detailsButton.setAttribute('aria-expanded', 'false');
    actions.appendChild(detailsButton);

    li.appendChild(icon);
    li.appendChild(main);
    li.appendChild(statusWrap);
    li.appendChild(actions);
    li.appendChild(detail);
    return li;
  }
  function renderHistory() {
    var query = String(el('historySearch').value || '').trim().toLowerCase();
    var filtered = entries.filter(function (entry) {
      if (currentFilter === 'passed' && entry.status !== 'passed') return false;
      if (currentFilter === 'failed' && entry.status !== 'failed') return false;
      if (!query) return true;
      var hay = [entry.source, entry.profile, entry.kind, entry.status].join(' ').toLowerCase();
      return hay.indexOf(query) !== -1;
    });
    el('historySub').textContent = entries.length
      ? entries.length + ' conversion' + (entries.length === 1 ? '' : 's') + ' in this session, newest first.'
      : 'Local conversions from this session, newest first.';
    var list = el('historyList');
    while (list.firstChild) list.removeChild(list.firstChild);
    if (!filtered.length) {
      if (!entries.length) {
        el('historyEmptyTitle').textContent = 'No conversions yet';
        el('historyEmptyText').textContent = 'Convert a document or run a batch; completed conversions appear here.';
      } else {
        el('historyEmptyTitle').textContent = 'No matching conversions';
        el('historyEmptyText').textContent = 'Try another filter or search term.';
      }
      showState('empty');
      updateHistoryActions();
      return;
    }
    showState('list');
    filtered.forEach(function (entry) { list.appendChild(buildHistoryRow(entry)); });
    updateHistoryActions();
  }
  function loadHistory(quiet) {
    if (loading) return Promise.resolve();
    loading = true;
    setActionError('');
    el('historyLoadingText').textContent = 'Loading history…';
    if (!quiet) showState('loading');
    updateHistoryActions();
    return fetch(api('/history'))
      .then(function (r) {
        return r.json().catch(function () {
          return { ok: false, error: 'Unreadable history response.' };
        }).then(function (j) { return { r: r, j: j }; });
      })
      .then(function (res) {
        if (!res.r.ok || !res.j.ok) throw new Error(res.j.error || 'Request failed (' + res.r.status + ')');
        entries = Array.isArray(res.j.history) ? res.j.history : [];
        loading = false;
        renderHistory();
      })
      .catch(function (e) {
        loading = false;
        el('historyErrorText').textContent = (e && e.message) || String(e);
        showState('error');
        updateHistoryActions();
      });
  }
  function clearHistoryNow() {
    if (clearing || retrying) return;
    clearing = true;
    setActionError('');
    hideClearConfirm();
    el('historyLoadingText').textContent = 'Clearing history…';
    showState('loading');
    updateHistoryActions();
    fetch(api('/history'), { method: 'DELETE' })
      .then(function (r) {
        return r.json().catch(function () {
          return { ok: false, error: 'Unreadable response.' };
        }).then(function (j) { return { r: r, j: j }; });
      })
      .then(function (res) {
        if (!res.r.ok || !res.j.ok) throw new Error(res.j.error || 'Clear failed (' + res.r.status + ')');
        entries = Array.isArray(res.j.history) ? res.j.history : [];
        clearing = false;
        renderHistory();
      })
      .catch(function (e) {
        clearing = false;
        el('historyErrorText').textContent = (e && e.message) || String(e);
        showState('error');
        updateHistoryActions();
      });
  }
  function retryFailedNow() {
    if (retrying || clearing || loading) return;
    retrying = true;
    setActionError('');
    hideClearConfirm();
    el('historyLoadingText').textContent = 'Retrying failed conversions…';
    showState('loading');
    updateHistoryActions();
    fetch(api('/history/retry-failed'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    })
      .then(function (r) {
        return r.json().catch(function () {
          return { ok: false, error: 'Unreadable response.' };
        }).then(function (j) { return { r: r, j: j }; });
      })
      .then(function (res) {
        if (!res.r.ok || !res.j.ok) throw new Error(res.j.error || 'Retry failed (' + res.r.status + ')');
        entries = Array.isArray(res.j.history) ? res.j.history : entries;
        retrying = false;
        renderHistory();
        if (res.j.pending) {
          if (refreshTimer) clearTimeout(refreshTimer);
          refreshTimer = setTimeout(function () { loadHistory(true); }, 800);
        }
      })
      .catch(function (e) {
        retrying = false;
        el('historyErrorText').textContent = (e && e.message) || String(e);
        showState('error');
        updateHistoryActions();
      });
  }
  function closeHistory() {
    if (refreshTimer) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
    hideClearConfirm();
    setActionError('');
    el('historyScreen').classList.add('hidden');
  }
  el('openHistory').addEventListener('click', function () {
    el('historyScreen').classList.remove('hidden');
    loadHistory();
  });
  el('closeHistory').addEventListener('click', closeHistory);
  el('historyRefresh').addEventListener('click', function () { loadHistory(); });
  el('historyClear').addEventListener('click', function () {
    if (!entries.length) return;
    setActionError('');
    el('historyClearConfirm').classList.remove('hidden');
    el('confirmClearHistory').focus();
  });
  el('cancelClearHistory').addEventListener('click', function () {
    hideClearConfirm();
    el('historyClear').focus();
  });
  function exportHistoryNow() {
    if (loading || retrying || clearing || !entries.length) return;
    var query = String(el('historySearch').value || '').trim();
    var href = api('/history/export?filter=' + encodeURIComponent(currentFilter) + '&q=' + encodeURIComponent(query));
    var link = document.createElement('a');
    link.href = href;
    link.download = 'colophon-history.json';
    link.className = 'sr-only';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }
  el('confirmClearHistory').addEventListener('click', clearHistoryNow);
  el('historyRetryFailed').addEventListener('click', retryFailedNow);
  el('historyExport').addEventListener('click', exportHistoryNow);
  var filters = document.querySelectorAll('.history-filter');
  for (var i = 0; i < filters.length; i++) {
    filters[i].addEventListener('click', function () {
      currentFilter = this.dataset.filter || 'all';
      for (var j = 0; j < filters.length; j++) {
        var active = filters[j] === this;
        filters[j].classList.toggle('active', active);
        filters[j].setAttribute('aria-pressed', active ? 'true' : 'false');
      }
      renderHistory();
    });
  }
  el('historySearch').addEventListener('input', function () { renderHistory(); });
  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape') return;
    if (!el('receiptModal').classList.contains('hidden')) return;
    if (!el('historyClearConfirm').classList.contains('hidden')) {
      hideClearConfirm();
      el('historyClear').focus();
      return;
    }
    if (!el('historyScreen').classList.contains('hidden')) closeHistory();
  });
})();
(function initTemplatesScreen() {
  var el = function (id) { return document.getElementById(id); };
  var profileLabels = ${JSON.stringify(PROFILE_LABELS)};
  var templates = [];
  var loading = false;
  var saving = false;
  var pendingSave = null;
  var importing = false;

  function api(path) {
    return path + (path.indexOf('?') === -1 ? '?' : '&') + 'key=' + encodeURIComponent(KEY_PLACE);
  }
  function readFileText(file) {
    if (file && typeof file.text === 'function') return file.text();
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || '')); };
      reader.onerror = function () { reject(reader.error || new Error('Could not read file')); };
      reader.readAsText(file);
    });
  }
  function formatImportFailures(failures, fallback) {
    if (!Array.isArray(failures) || !failures.length) return fallback;
    var parts = failures.map(function (f) {
      var n = Number(f && f.index);
      var label = Number.isInteger(n) && n >= 0 ? 'Template ' + (n + 1) : 'Template';
      if (f && f.name) label += ' (' + f.name + ')';
      return label + ': ' + ((f && f.error) || 'invalid template');
    });
    return parts.join('; ');
  }
  function updateTemplateActions() {
    el('templatesExport').disabled = loading || importing || templates.length === 0;
    el('templatesImport').disabled = loading || importing;
  }
  function fmtBytes(n) {
    if (!Number.isFinite(n) || n < 0) return '';
    if (n < 1024) return Math.round(n) + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }
  function profileLabel(name) {
    return profileLabels[name] || name || 'Web';
  }
  function setActionError(msg) {
    var node = el('templatesActionError');
    if (!msg) {
      node.textContent = '';
      node.classList.add('hidden');
    } else {
      node.textContent = msg;
      node.classList.remove('hidden');
    }
  }
  function setSaveError(msg) {
    var node = el('templateSaveError');
    if (!msg) {
      node.textContent = '';
      node.classList.add('hidden');
    } else {
      node.textContent = msg;
      node.classList.remove('hidden');
    }
  }
  function showState(which) {
    el('templatesLoading').classList.toggle('hidden', which !== 'loading');
    el('templatesEmpty').classList.toggle('hidden', which !== 'empty');
    el('templatesError').classList.toggle('hidden', which !== 'error');
    el('templatesList').classList.toggle('hidden', which !== 'list');
  }
  function hideSavePanel() {
    el('templatesSavePanel').classList.add('hidden');
    pendingSave = null;
    setSaveError('');
    el('confirmSaveTemplate').disabled = false;
  }
  function buildTemplateRow(entry) {
    var li = document.createElement('li');
    li.className = 'template-row';
    li.dataset.id = entry.id || '';

    var icon = document.createElement('span');
    icon.className = 'template-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML =
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/><path d="M10 13h6M10 17h6"/></svg>';

    var main = document.createElement('div');
    main.className = 'template-main-col';
    var name = document.createElement('div');
    name.className = 'template-name';
    name.textContent = entry.name || 'Untitled template';
    name.title = entry.name || '';
    var meta = document.createElement('div');
    meta.className = 'template-meta';
    var badge = document.createElement('span');
    badge.className = 'profile-badge';
    badge.textContent = profileLabel(entry.profile);
    var budget = document.createElement('span');
    budget.textContent = entry.maxPages == null
      ? 'No page budget'
      : entry.maxPages + ' page' + (entry.maxPages === 1 ? '' : 's') + ' budget';
    var size = document.createElement('span');
    size.textContent = fmtBytes(entry.bytes) || '—';
    meta.appendChild(badge);
    meta.appendChild(budget);
    meta.appendChild(size);
    main.appendChild(name);
    main.appendChild(meta);

    var actions = document.createElement('div');
    actions.className = 'template-actions';
    var use = document.createElement('button');
    use.type = 'button';
    use.className = 'row-action';
    use.textContent = 'Use in batch';
    actions.appendChild(use);
    var edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'row-action';
    edit.textContent = 'Edit';
    actions.appendChild(edit);
    var previewToggle = document.createElement('button');
    previewToggle.type = 'button';
    previewToggle.className = 'row-action';
    previewToggle.textContent = 'Preview';
    previewToggle.setAttribute('aria-expanded', 'false');
    actions.appendChild(previewToggle);
    var del = document.createElement('button');
    del.type = 'button';
    del.className = 'row-action';
    del.textContent = 'Delete';
    actions.appendChild(del);

    var preview = document.createElement('div');
    preview.className = 'template-preview hidden';
    var pre = document.createElement('pre');
    pre.textContent = entry.preview || String(entry.html || '').slice(0, 240);
    preview.appendChild(pre);

    use.onclick = function () { useTemplate(entry, use); };
    edit.onclick = function () { openEditor(entry.id); };
    del.onclick = function () { deleteTemplate(entry, del, li); };
    previewToggle.onclick = function () {
      var open = preview.classList.contains('hidden');
      preview.classList.toggle('hidden', !open);
      previewToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      previewToggle.textContent = open ? 'Hide preview' : 'Preview';
    };

    li.appendChild(icon);
    li.appendChild(main);
    li.appendChild(actions);
    li.appendChild(preview);
    return li;
  }
  function renderTemplates() {
    var query = String(el('templatesSearch').value || '').trim().toLowerCase();
    var filtered = templates.filter(function (entry) {
      if (!query) return true;
      var hay = [entry.name, entry.profile, entry.preview || ''].join(' ').toLowerCase();
      return hay.indexOf(query) !== -1;
    });
    el('templatesSub').textContent = templates.length
      ? templates.length + ' saved template' + (templates.length === 1 ? '' : 's') + ', newest first.'
      : 'Named HTML templates with their default profile and page budget.';
    var list = el('templatesList');
    while (list.firstChild) list.removeChild(list.firstChild);
    if (!filtered.length) {
      if (!templates.length) {
        el('templatesEmptyTitle').textContent = 'No saved templates';
        el('templatesEmptyText').textContent = 'Load a template in Batch conversion, then save it here for reuse.';
      } else {
        el('templatesEmptyTitle').textContent = 'No matching templates';
        el('templatesEmptyText').textContent = 'Try another search term.';
      }
      showState('empty');
      updateTemplateActions();
      return;
    }
    showState('list');
    filtered.forEach(function (entry) { list.appendChild(buildTemplateRow(entry)); });
    updateTemplateActions();
  }
  function loadTemplates() {
    if (loading) return Promise.resolve();
    loading = true;
    setActionError('');
    el('templatesLoadingText').textContent = 'Loading saved templates…';
    showState('loading');
    updateTemplateActions();
    return fetch(api('/templates'))
      .then(function (r) {
        return r.json().catch(function () {
          return { ok: false, error: 'Unreadable templates response.' };
        }).then(function (j) { return { r: r, j: j }; });
      })
      .then(function (res) {
        if (!res.r.ok || !res.j.ok) throw new Error(res.j.error || 'Request failed (' + res.r.status + ')');
        templates = Array.isArray(res.j.templates) ? res.j.templates : [];
        loading = false;
        renderTemplates();
      })
      .catch(function (e) {
        loading = false;
        el('templatesErrorText').textContent = (e && e.message) || String(e);
        showState('error');
        updateTemplateActions();
      });
  }
  function openSavePanel() {
    setActionError('');
    var current = colophonUi.getBatchTemplate && colophonUi.getBatchTemplate();
    if (!current) {
      setActionError('Load a template in Batch conversion first, then save it here.');
      return;
    }
    pendingSave = current;
    el('templateSaveName').value = current.name || '';
    el('templateSaveMeta').textContent =
      'Profile: ' + profileLabel(current.profile) + ' · ' +
      (current.maxPages == null
        ? 'No page budget'
        : 'Page budget ' + current.maxPages + ' page' + (current.maxPages === 1 ? '' : 's'));
    setSaveError('');
    el('confirmSaveTemplate').disabled = false;
    el('templatesSavePanel').classList.remove('hidden');
    el('templateSaveName').focus();
    if (el('templateSaveName').select) el('templateSaveName').select();
  }
  function openEditor(id) {
    if (!colophonUi.openTemplateEditor) return;
    colophonUi.openTemplateEditor(id ? { id: id } : {});
  }
  function saveTemplateNow() {
    if (saving) return;
    var name = String(el('templateSaveName').value || '').trim();
    if (!name) {
      setSaveError('Template name is required.');
      return;
    }
    if (!pendingSave) {
      setSaveError('Load a template in Batch conversion first.');
      return;
    }
    saving = true;
    el('confirmSaveTemplate').disabled = true;
    setSaveError('');
    fetch(api('/templates'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: name,
        html: pendingSave.html,
        profile: pendingSave.profile,
        maxPages: pendingSave.maxPages
      })
    })
      .then(function (r) {
        return r.json().catch(function () {
          return { ok: false, error: 'Unreadable response.' };
        }).then(function (j) { return { r: r, j: j }; });
      })
      .then(function (res) {
        if (!res.r.ok || !res.j.ok) throw new Error(res.j.error || 'Save failed (' + res.r.status + ')');
        saving = false;
        hideSavePanel();
        loadTemplates();
      })
      .catch(function (e) {
        saving = false;
        el('confirmSaveTemplate').disabled = false;
        setSaveError((e && e.message) || String(e));
      });
  }
  function useTemplate(entry, button) {
    if (!entry || !entry.id) return;
    button.disabled = true;
    setActionError('');
    fetch(api('/templates/' + encodeURIComponent(entry.id)))
      .then(function (r) {
        return r.json().catch(function () {
          return { ok: false, error: 'Unreadable template response.' };
        }).then(function (j) { return { r: r, j: j }; });
      })
      .then(function (res) {
        if (!res.r.ok || !res.j.ok) throw new Error(res.j.error || 'Template request failed (' + res.r.status + ')');
        var loaded = colophonUi.loadBatchTemplate && colophonUi.loadBatchTemplate(res.j.template);
        if (!loaded) throw new Error('The batch setup could not load this template.');
        closeTemplates();
        el('batchScreen').classList.remove('hidden');
        if (el('batchRun').focus) el('batchRun').focus();
      })
      .catch(function (e) {
        button.disabled = false;
        setActionError('Could not use template: ' + ((e && e.message) || String(e)));
      });
  }
  function deleteTemplate(entry, button, row) {
    if (!entry || !entry.id) return;
    button.disabled = true;
    row.classList.add('busy');
    setActionError('');
    fetch(api('/templates/' + encodeURIComponent(entry.id)), { method: 'DELETE' })
      .then(function (r) {
        return r.json().catch(function () {
          return { ok: false, error: 'Unreadable response.' };
        }).then(function (j) { return { r: r, j: j }; });
      })
      .then(function (res) {
        if (!res.r.ok || !res.j.ok) throw new Error(res.j.error || 'Delete failed (' + res.r.status + ')');
        return loadTemplates();
      })
      .catch(function (e) {
        button.disabled = false;
        row.classList.remove('busy');
        setActionError('Could not delete template: ' + ((e && e.message) || String(e)));
      });
  }
  function exportTemplatesNow() {
    if (loading || importing || !templates.length) return;
    var link = document.createElement('a');
    link.href = api('/templates/export');
    link.download = 'colophon-templates.json';
    link.className = 'sr-only';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }
  function importTemplatesFile(file) {
    if (importing) return;
    importing = true;
    setActionError('');
    hideSavePanel();
    updateTemplateActions();
    readFileText(file)
      .then(function (text) {
        return fetch(api('/templates/import'), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: text
        });
      })
      .then(function (r) {
        return r.json().catch(function () {
          return { ok: false, error: 'Unreadable import response.' };
        }).then(function (j) { return { r: r, j: j }; });
      })
      .then(function (res) {
        importing = false;
        var failures = Array.isArray(res.j.failures) ? res.j.failures : [];
        if (!res.r.ok || !res.j.ok) {
          if (Array.isArray(res.j.templates)) {
            templates = res.j.templates;
            renderTemplates();
          }
          updateTemplateActions();
          var detail = formatImportFailures(failures, '');
          setActionError(
            'Could not import templates: ' + (res.j.error || ('Import failed (' + res.r.status + ')')) +
            (detail ? ' — ' + detail : '')
          );
          return;
        }
        var importedCount = Number(res.j.imported) || 0;
        return loadTemplates().then(function () {
          if (failures.length) {
            setActionError(
              'Imported ' + importedCount + ' template' + (importedCount === 1 ? '' : 's') +
              ', ' + failures.length + ' failed: ' + formatImportFailures(failures, '')
            );
          }
        });
      })
      .catch(function (e) {
        importing = false;
        updateTemplateActions();
        setActionError('Could not import templates: ' + ((e && e.message) || String(e)));
      });
  }
  function closeTemplates() {
    hideSavePanel();
    setActionError('');
    el('templatesScreen').classList.add('hidden');
  }
  colophonUi.refreshTemplates = function () {
    if (!el('templatesScreen').classList.contains('hidden')) return loadTemplates();
    return Promise.resolve();
  };
  colophonUi.closeTemplatesScreen = closeTemplates;
  el('openTemplates').addEventListener('click', function () {
    el('templatesScreen').classList.remove('hidden');
    loadTemplates();
  });
  el('closeTemplates').addEventListener('click', closeTemplates);
  el('templatesRefresh').addEventListener('click', loadTemplates);
  el('templatesSearch').addEventListener('input', renderTemplates);
  el('templatesExport').addEventListener('click', exportTemplatesNow);
  el('templatesImport').addEventListener('click', function () {
    if (loading || importing) return;
    setActionError('');
    el('templatesImportInput').click();
  });
  el('templatesImportInput').addEventListener('change', function () {
    var file = this.files && this.files[0];
    this.value = '';
    if (file) importTemplatesFile(file);
  });
  el('newTemplate').addEventListener('click', function () { openEditor(null); });
  el('saveCurrentTemplate').addEventListener('click', openSavePanel);
  el('confirmSaveTemplate').addEventListener('click', saveTemplateNow);
  el('cancelSaveTemplate').addEventListener('click', hideSavePanel);
  el('templateSaveName').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') saveTemplateNow();
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape') return;
    if (!el('receiptModal').classList.contains('hidden')) return;
    if (!el('templateEditorScreen').classList.contains('hidden')) return;
    if (el('templatesScreen').classList.contains('hidden')) return;
    if (!el('templatesSavePanel').classList.contains('hidden')) {
      hideSavePanel();
      el('saveCurrentTemplate').focus();
      return;
    }
    closeTemplates();
  });
})();
(function initTemplateEditorScreen() {
  var el = function (id) { return document.getElementById(id); };
  var profileLabels = ${JSON.stringify(PROFILE_LABELS)};
  var saving = false;
  var loading = false;
  var viewState = 'idle';
  var editingId = null;
  var loadSeq = 0;
  var currentRevisions = [];

  function api(path) {
    return path + (path.indexOf('?') === -1 ? '?' : '&') + 'key=' + encodeURIComponent(KEY_PLACE);
  }
  function profileLabel(name) {
    return profileLabels[name] || name || 'Web';
  }
  function setLoadError(msg) {
    var node = el('templateEditorLoadError');
    var text = el('templateEditorLoadErrorText');
    text.textContent = msg || '';
    node.classList.toggle('hidden', !msg);
  }
  function setFormError(msg) {
    var node = el('templateEditorFormError');
    if (!msg) {
      node.textContent = '';
      node.classList.add('hidden');
    } else {
      node.textContent = msg;
      node.classList.remove('hidden');
    }
  }
  function setSavedStatus(msg) {
    var node = el('templateEditorSaved');
    if (!msg) {
      node.textContent = '';
      node.classList.add('hidden');
    } else {
      node.textContent = msg;
      node.classList.remove('hidden');
    }
  }
  function updateEditorActions() {
    var busy = saving || loading || viewState !== 'form';
    el('templateEditorSave').disabled = busy;
    el('templateEditorUseInBatch').disabled = busy;
    el('templateEditorCancel').disabled = saving;
    var restoreButtons = document.querySelectorAll('.template-editor-revision-restore');
    for (var i = 0; i < restoreButtons.length; i++) {
      restoreButtons[i].disabled = busy || !editingId;
    }
  }
  function showState(which) {
    viewState = which;
    el('templateEditorLoading').classList.toggle('hidden', which !== 'loading');
    el('templateEditorLoadError').classList.toggle('hidden', which !== 'error');
    el('templateEditorWorkspace').classList.toggle('hidden', which !== 'form');
    updateEditorActions();
  }
  function updateCounts() {
    var text = String(el('templateEditorHtml').value || '');
    var lines = text ? text.split('\\n').length : 0;
    el('templateEditorCounts').textContent =
      text.length + (text.length === 1 ? ' character' : ' characters') + ' · ' +
      lines + (lines === 1 ? ' line' : ' lines');
  }
  function renderPlaceholders() {
    var analysis = analyzeTemplatePlaceholders(String(el('templateEditorHtml').value || ''));
    var fields = analysis && Array.isArray(analysis.fields) ? analysis.fields : [];
    var warnings = analysis && Array.isArray(analysis.warnings) ? analysis.warnings : [];
    el('templateEditorPlaceholderCount').textContent =
      fields.length + ' field' + (fields.length === 1 ? '' : 's');
    var list = el('templateEditorPlaceholderList');
    while (list.firstChild) list.removeChild(list.firstChild);
    for (var i = 0; i < fields.length; i++) {
      var item = document.createElement('li');
      item.className = 'template-editor-placeholder-item';
      var token = document.createElement('code');
      token.className = 'template-editor-placeholder-token';
      token.textContent = '{{' + fields[i].name + '}}';
      var hits = document.createElement('span');
      hits.className = 'template-editor-placeholder-hits';
      hits.textContent = fields[i].count + ' occurrence' + (fields[i].count === 1 ? '' : 's');
      item.appendChild(token);
      item.appendChild(hits);
      list.appendChild(item);
    }
    el('templateEditorPlaceholderEmpty').classList.toggle('hidden', fields.length > 0);
    var warnBox = el('templateEditorPlaceholderWarnings');
    while (warnBox.firstChild) warnBox.removeChild(warnBox.firstChild);
    for (var j = 0; j < warnings.length; j++) {
      var warn = document.createElement('div');
      warn.className = 'template-editor-placeholder-warning';
      var label = warnings[j].reason === 'empty placeholder name' ? 'Empty placeholder name' : 'Malformed placeholder name';
      warn.textContent = label + ': ' + warnings[j].token;
      warnBox.appendChild(warn);
    }
    warnBox.classList.toggle('hidden', warnings.length === 0);
  }
  function renderRevisions() {
    var revisions = Array.isArray(currentRevisions) ? currentRevisions : [];
    el('templateEditorRevisionCount').textContent =
      revisions.length + ' revision' + (revisions.length === 1 ? '' : 's');
    var list = el('templateEditorRevisionList');
    while (list.firstChild) list.removeChild(list.firstChild);
    for (var i = 0; i < revisions.length; i++) {
      var rev = revisions[i] || {};
      var item = document.createElement('li');
      item.className = 'template-editor-revision';
      var main = document.createElement('div');
      main.className = 'template-editor-revision-main';
      var name = document.createElement('span');
      name.className = 'template-editor-revision-name';
      name.textContent = rev.name || 'Untitled template';
      var meta = document.createElement('span');
      meta.className = 'template-editor-revision-meta';
      meta.textContent =
        profileLabel(rev.profile) + ' · ' +
        (rev.maxPages == null
          ? 'No page budget'
          : rev.maxPages + ' page' + (rev.maxPages === 1 ? '' : 's'));
      var time = document.createElement('time');
      time.className = 'template-editor-revision-time';
      time.textContent = rev.updatedAt || '';
      if (rev.updatedAt) time.setAttribute('datetime', rev.updatedAt);
      main.appendChild(name);
      main.appendChild(meta);
      main.appendChild(time);
      var restore = document.createElement('button');
      restore.type = 'button';
      restore.className = 'row-action template-editor-revision-restore';
      restore.textContent = 'Restore';
      restore.disabled = saving || loading || viewState !== 'form' || !editingId;
      restore.onclick = (function (snapshot) {
        return function () { restoreTemplateRevision(snapshot); };
      })(rev);
      item.appendChild(main);
      item.appendChild(restore);
      list.appendChild(item);
    }
    el('templateEditorRevisionEmpty').classList.toggle('hidden', revisions.length > 0);
  }
  function setProfile(profile) {
    var wanted = typeof profile === 'string' && profile ? profile : 'web';
    var inputs = document.querySelectorAll('input[name="templateEditorProfile"]');
    var matched = false;
    for (var i = 0; i < inputs.length; i++) {
      var on = inputs[i].value === wanted;
      inputs[i].checked = on;
      if (on) matched = true;
    }
    if (!matched) {
      for (var j = 0; j < inputs.length; j++) {
        if (inputs[j].value === 'web') inputs[j].checked = true;
      }
    }
  }
  function fillEditor(tpl) {
    var t = tpl || {};
    editingId = typeof t.id === 'string' && t.id ? t.id : null;
    el('templateEditorName').value = t.name || '';
    el('templateEditorHtml').value = typeof t.html === 'string' ? t.html : '';
    el('templateEditorMaxPages').value = t.maxPages == null ? '' : String(t.maxPages);
    setProfile(t.profile || 'web');
    currentRevisions = Array.isArray(t.revisions) ? t.revisions : [];
    updateCounts();
    renderPlaceholders();
    renderRevisions();
    setFormError('');
    setSavedStatus('');
    showState('form');
  }
  function syncEditorFromSaved(saved) {
    editingId = saved.id;
    el('templateEditorName').value = saved.name;
    el('templateEditorHtml').value = saved.html;
    el('templateEditorMaxPages').value = saved.maxPages == null ? '' : String(saved.maxPages);
    setProfile(saved.profile);
    currentRevisions = Array.isArray(saved.revisions) ? saved.revisions : [];
    updateCounts();
    renderPlaceholders();
    renderRevisions();
  }
  function openTemplateEditor(opts) {
    opts = opts || {};
    var id = typeof opts.id === 'string' && opts.id ? opts.id : null;
    el('templateEditorScreen').classList.remove('hidden');
    setLoadError('');
    setFormError('');
    setSavedStatus('');
    if (!id) {
      loading = false;
      fillEditor({});
      el('templateEditorName').focus();
      if (el('templateEditorName').select) el('templateEditorName').select();
      return;
    }
    loading = true;
    editingId = id;
    showState('loading');
    var seq = ++loadSeq;
    fetch(api('/templates/' + encodeURIComponent(id)))
      .then(function (r) {
        return r.json().catch(function () {
          return { ok: false, error: 'Unreadable template response.' };
        }).then(function (j) { return { r: r, j: j }; });
      })
      .then(function (res) {
        if (seq !== loadSeq) return;
        loading = false;
        if (!res.r.ok || !res.j.ok) throw new Error(res.j.error || 'Template request failed (' + res.r.status + ')');
        fillEditor(res.j.template);
        el('templateEditorHtml').focus();
      })
      .catch(function (e) {
        if (seq !== loadSeq) return;
        loading = false;
        setLoadError((e && e.message) || String(e));
        showState('error');
        el('templateEditorCancel').focus();
      });
  }
  function saveTemplateEditorNow() {
    if (saving || loading || viewState !== 'form') return;
    var name = String(el('templateEditorName').value || '').trim();
    if (!name) {
      setFormError('Template name is required.');
      el('templateEditorName').focus();
      return;
    }
    var html = String(el('templateEditorHtml').value || '');
    if (!html.trim()) {
      setFormError('HTML must not be empty.');
      el('templateEditorHtml').focus();
      return;
    }
    var profileInput = document.querySelector('input[name="templateEditorProfile"]:checked');
    var profile = profileInput ? profileInput.value : 'web';
    var rawBudget = String(el('templateEditorMaxPages').value || '').trim();
    var maxPages = null;
    if (rawBudget !== '') {
      var n = Number(rawBudget);
      if (!Number.isInteger(n) || n < 1) {
        setFormError('Page budget must be a whole number of pages, 1 or more.');
        el('templateEditorMaxPages').focus();
        return;
      }
      maxPages = n;
    }
    saving = true;
    setFormError('');
    setSavedStatus('');
    updateEditorActions();
    var url = editingId ? '/templates/' + encodeURIComponent(editingId) : '/templates';
    var method = editingId ? 'PUT' : 'POST';
    fetch(api(url), {
      method: method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: name, html: html, profile: profile, maxPages: maxPages })
    })
      .then(function (r) {
        return r.json().catch(function () {
          return { ok: false, error: 'Unreadable response.' };
        }).then(function (j) { return { r: r, j: j }; });
      })
      .then(function (res) {
        saving = false;
        if (!res.r.ok || !res.j.ok) throw new Error(res.j.error || 'Save failed (' + res.r.status + ')');
        var saved = res.j.template;
        syncEditorFromSaved(saved);
        setSavedStatus('Template saved · ' + saved.name);
        updateEditorActions();
        if (colophonUi.refreshTemplates) colophonUi.refreshTemplates();
      })
      .catch(function (e) {
        saving = false;
        updateEditorActions();
        setFormError((e && e.message) || String(e));
      });
  }
  function restoreTemplateRevision(rev) {
    if (!rev || saving || loading || viewState !== 'form' || !editingId) return;
    saving = true;
    setFormError('');
    setSavedStatus('');
    updateEditorActions();
    fetch(api('/templates/' + encodeURIComponent(editingId)), {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: rev.name,
        html: rev.html,
        profile: rev.profile,
        maxPages: rev.maxPages
      })
    })
      .then(function (r) {
        return r.json().catch(function () {
          return { ok: false, error: 'Unreadable response.' };
        }).then(function (j) { return { r: r, j: j }; });
      })
      .then(function (res) {
        saving = false;
        if (!res.r.ok || !res.j.ok) throw new Error(res.j.error || 'Restore failed (' + res.r.status + ')');
        var saved = res.j.template;
        syncEditorFromSaved(saved);
        setSavedStatus('Revision restored · ' + saved.name);
        updateEditorActions();
        if (colophonUi.refreshTemplates) colophonUi.refreshTemplates();
      })
      .catch(function (e) {
        saving = false;
        updateEditorActions();
        setFormError((e && e.message) || String(e));
      });
  }
  function useTemplateInBatchNow() {
    if (saving || loading || viewState !== 'form') return;
    var profileInput = document.querySelector('input[name="templateEditorProfile"]:checked');
    var result = templateEditorBatchTemplate({
      name: el('templateEditorName').value,
      html: el('templateEditorHtml').value,
      profile: profileInput ? profileInput.value : 'web',
      maxPages: el('templateEditorMaxPages').value
    });
    if (!result.ok) {
      setFormError(result.error);
      if (result.focus === 'html') el('templateEditorHtml').focus();
      else if (result.focus === 'maxPages') el('templateEditorMaxPages').focus();
      return;
    }
    if (!colophonUi.loadBatchTemplate || !colophonUi.loadBatchTemplate(result.template)) {
      setFormError('Could not load this template into the batch setup.');
      return;
    }
    setFormError('');
    closeTemplateEditor();
    if (colophonUi.closeTemplatesScreen) colophonUi.closeTemplatesScreen();
    else el('templatesScreen').classList.add('hidden');
    el('batchScreen').classList.remove('hidden');
    if (el('batchRun').focus) el('batchRun').focus();
  }
  function closeTemplateEditor() {
    if (saving) return;
    loadSeq++;
    loading = false;
    editingId = null;
    setLoadError('');
    setFormError('');
    setSavedStatus('');
    viewState = 'idle';
    el('templateEditorScreen').classList.add('hidden');
    updateEditorActions();
  }
  function markDirty() {
    if (viewState !== 'form' || saving) return;
    setFormError('');
    setSavedStatus('');
  }
  el('openTemplateEditor').addEventListener('click', function () { openTemplateEditor({}); });
  el('templateEditorSave').addEventListener('click', saveTemplateEditorNow);
  el('templateEditorUseInBatch').addEventListener('click', useTemplateInBatchNow);
  el('templateEditorCancel').addEventListener('click', closeTemplateEditor);
  el('templateEditorName').addEventListener('input', markDirty);
  el('templateEditorHtml').addEventListener('input', function () {
    updateCounts();
    renderPlaceholders();
    markDirty();
  });
  el('templateEditorMaxPages').addEventListener('input', markDirty);
  var editorProfileInputs = document.querySelectorAll('input[name="templateEditorProfile"]');
  for (var i = 0; i < editorProfileInputs.length; i++) {
    editorProfileInputs[i].addEventListener('change', markDirty);
  }
  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape') return;
    if (!el('receiptModal').classList.contains('hidden')) return;
    if (el('templateEditorScreen').classList.contains('hidden')) return;
    closeTemplateEditor();
  });
  colophonUi.openTemplateEditor = openTemplateEditor;
})();
</script>
</body>
</html>`;

/** JSON response helper. */
function json(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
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
  const batchManager = createBatchManager({ workdir });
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

  const historyDir = path.join(workdir, 'history');
  const singleHistory = new Map();
  const MAX_SINGLE_HISTORY = 50;
  let historySeq = 0;

  const historyPdfUrl = (id) => '/history/' + encodeURIComponent(id) + '/pdf';
  const historyReceiptUrl = (id) => '/history/' + encodeURIComponent(id) + '/receipt';
  const historyProofUrl = (id) => '/history/' + encodeURIComponent(id) + '/proof';
  const historyRetryUrl = (id) => '/history/' + encodeURIComponent(id) + '/retry';

  function publicSingleHistory(entry) {
    const hasPdf = !!(entry.pdfPath && fs.existsSync(entry.pdfPath));
    const hasReceipt = !!(entry.receiptPath && fs.existsSync(entry.receiptPath) && entry.receipt);
    const hasProof = !!(entry.proofPath && fs.existsSync(entry.proofPath));
    return {
      id: entry.id,
      kind: 'single',
      source: entry.source,
      profile: entry.profile,
      pages: entry.pages,
      bytes: entry.bytes,
      status: entry.status,
      receiptStatus: entry.receiptStatus,
      receiptId: entry.receiptId,
      error: entry.error,
      verification: entry.verification,
      createdAt: entry.createdAt,
      finishedAt: entry.finishedAt,
      pdfUrl: hasPdf ? historyPdfUrl(entry.id) : null,
      receiptUrl: hasReceipt ? historyReceiptUrl(entry.id) : null,
      proofUrl: hasProof ? historyProofUrl(entry.id) : null,
      retryUrl: historyRetryUrl(entry.id),
    };
  }

  function batchHistoryEntries() {
    const out = [];
    for (const batch of batchManager.list()) {
      for (const rec of batch.records || []) {
        if (rec.status !== 'passed' && rec.status !== 'failed') continue;
        const id = 'batch-' + batch.id + '-' + rec.index;
        const ok = rec.status === 'passed';
        const summary =
          rec.error ||
          (rec.receiptStatus
            ? 'Receipt ' + rec.receiptStatus
            : ok
              ? 'Verification passed'
              : 'Conversion failed');
        out.push({
          id,
          kind: 'batch',
          source: rec.label,
          profile: (batch.options && batch.options.profile) || 'web',
          pages: rec.pages,
          bytes: rec.bytes,
          status: rec.status,
          receiptStatus: rec.receiptStatus || null,
          receiptId: rec.receiptId || null,
          error: rec.error || null,
          verification: {
            ok,
            status: rec.receiptStatus || (ok ? 'passed' : 'failed'),
            passed: ok ? 1 : 0,
            failed: ok ? 0 : 1,
            total: 1,
            summary,
          },
          createdAt: batch.createdAt,
          finishedAt: rec.finishedAt || batch.finishedAt || batch.createdAt,
          pdfUrl: rec.hasPdf ? historyPdfUrl(id) : null,
          receiptUrl: rec.hasReceipt ? historyReceiptUrl(id) : null,
          proofUrl: rec.hasProof ? historyProofUrl(id) : null,
          retryUrl: historyRetryUrl(id),
        });
      }
    }
    return out;
  }

  function listHistory() {
    const rows = [];
    for (const entry of singleHistory.values()) {
      const pub = publicSingleHistory(entry);
      rows.push({ entry: pub, t: Date.parse(pub.finishedAt || pub.createdAt || '') || 0, seq: entry.seq || 0 });
    }
    for (const pub of batchHistoryEntries()) {
      rows.push({ entry: pub, t: Date.parse(pub.finishedAt || pub.createdAt || '') || 0, seq: 0 });
    }
    rows.sort((a, b) => b.t - a.t || b.seq - a.seq || String(a.entry.id).localeCompare(String(b.entry.id)));
    return rows.map((row) => row.entry);
  }

  function filteredHistory(filter, query) {
    const statusFilter = filter === 'passed' || filter === 'failed' ? filter : null;
    const needle = String(query == null ? '' : query).trim().toLowerCase();
    return listHistory().filter((entry) => {
      if (statusFilter && entry.status !== statusFilter) return false;
      if (!needle) return true;
      const hay = [entry.source, entry.profile, entry.kind, entry.status].join(' ').toLowerCase();
      return hay.includes(needle);
    });
  }

  function clearSingleArtifacts(entry) {
    for (const key of ['pdfPath', 'receiptPath', 'proofPath']) {
      if (!entry[key]) continue;
      try {
        fs.rmSync(entry[key], { force: true });
      } catch {
        /* best effort */
      }
      entry[key] = null;
    }
    entry.receipt = null;
  }

  async function recordSingleHistory({
    existing = null,
    source,
    sourceSpec,
    options,
    startedAt,
    result = null,
    error = null,
  }) {
    const now = new Date().toISOString();
    const entry = existing || {
      id: 'single-' + crypto.randomBytes(6).toString('hex'),
      createdAt: startedAt || now,
      kind: 'single',
      source,
      sourceSpec,
      options,
    };
    entry.kind = 'single';
    entry.source = source;
    entry.sourceSpec = sourceSpec;
    entry.options = options;
    entry.finishedAt = now;
    entry.seq = ++historySeq;
    entry.profile = (result && result.profile) || entry.profile || 'web';
    clearSingleArtifacts(entry);
    entry.receiptStatus = null;
    entry.receiptId = null;
    entry.error = error || null;
    entry.pages = null;
    entry.bytes = null;
    if (result) {
      try {
        fs.mkdirSync(historyDir, { recursive: true });
        const pdfPath = path.join(historyDir, entry.id + '.pdf');
        const receiptPath = path.join(historyDir, entry.id + '.receipt.json');
        if (result.master && fs.existsSync(result.master)) fs.copyFileSync(result.master, pdfPath);
        if (fs.existsSync(pdfPath)) {
          entry.pdfPath = pdfPath;
          const written = writeReceipt({ ...result, master: pdfPath }, { input: source }, receiptPath);
          entry.receipt = written.receipt;
          entry.receiptPath = receiptPath;
          entry.receiptStatus = written.receipt.status;
          entry.receiptId = written.receipt.receiptId;
          entry.pages = written.receipt.output.pages;
          entry.bytes = written.receipt.output.bytes;
          const proofPath = path.join(historyDir, entry.id + '-proof.pdf');
          await writeProofSheet({ ...result, master: pdfPath }, { input: source }, proofPath, written.receipt);
          if (fs.existsSync(proofPath)) entry.proofPath = proofPath;
        }
      } catch (e) {
        entry.error = entry.error || ((e && e.message) || String(e));
      }
    }
    const verificationOk = result
      ? result.verification
        ? result.verification.ok !== false
        : entry.receiptStatus === 'passed'
      : false;
    entry.status = verificationOk ? 'passed' : 'failed';
    if (entry.status === 'failed' && !entry.error) {
      const failedCheck =
        entry.receipt && Array.isArray(entry.receipt.checks)
          ? entry.receipt.checks.find((c) => c && c.ok === false)
          : null;
      entry.error = (failedCheck && failedCheck.detail) || 'verification failed';
    }
    const checks = entry.receipt && Array.isArray(entry.receipt.checks) ? entry.receipt.checks : [];
    const passed = checks.filter((c) => c && c.ok === true).length;
    const failed = checks.filter((c) => c && c.ok === false).length;
    const summary =
      entry.error ||
      (entry.receipt
        ? 'Verification ' + entry.receipt.status + ' (' + passed + ' passed, ' + failed + ' failed)'
        : entry.status === 'passed'
          ? 'Verification passed'
          : 'Conversion failed');
    entry.verification = {
      ok: entry.status === 'passed',
      status: entry.receipt ? entry.receipt.status : entry.status,
      passed,
      failed,
      total: checks.length,
      summary,
    };
    if (!existing) {
      singleHistory.set(entry.id, entry);
      while (singleHistory.size > MAX_SINGLE_HISTORY) {
        let oldest = null;
        for (const item of singleHistory.values()) {
          if (!oldest || (item.seq || 0) < (oldest.seq || 0)) oldest = item;
        }
        if (!oldest) break;
        singleHistory.delete(oldest.id);
        clearSingleArtifacts(oldest);
      }
    }
    return entry;
  }

  function findSingleHistory(id) {
    return singleHistory.get(id) || null;
  }

  function parseBatchHistoryId(id) {
    const match = /^batch-(.+)-(\d+)$/.exec(String(id || ''));
    if (!match) return null;
    return { batchId: match[1], index: Number(match[2]) };
  }

  function historyPdf(id) {
    const single = findSingleHistory(id);
    if (single) {
      if (!single.pdfPath || !fs.existsSync(single.pdfPath)) {
        return { ok: false, status: 404, error: 'no PDF for this conversion' };
      }
      return { ok: true, path: single.pdfPath, name: single.id + '.pdf' };
    }
    const batch = parseBatchHistoryId(id);
    if (batch) return batchManager.pdfFor(batch.batchId, batch.index);
    return { ok: false, status: 404, error: 'no such history entry' };
  }

  function historyReceipt(id) {
    const single = findSingleHistory(id);
    if (single) {
      if (!single.receipt || !single.receiptPath || !fs.existsSync(single.receiptPath)) {
        return { ok: false, status: 404, error: 'no receipt for this conversion' };
      }
      return { ok: true, receipt: single.receipt };
    }
    const batch = parseBatchHistoryId(id);
    if (batch) return batchManager.receiptFor(batch.batchId, batch.index);
    return { ok: false, status: 404, error: 'no such history entry' };
  }

  function historyProof(id) {
    const single = findSingleHistory(id);
    if (single) {
      if (!single.proofPath || !fs.existsSync(single.proofPath)) {
        return { ok: false, status: 404, error: 'no proof sheet for this conversion' };
      }
      return { ok: true, path: single.proofPath, name: path.basename(single.proofPath) };
    }
    const batch = parseBatchHistoryId(id);
    if (batch) return batchManager.proofFor(batch.batchId, batch.index);
    return { ok: false, status: 404, error: 'no such history entry' };
  }

  async function retryHistoryEntry(id) {
    const single = findSingleHistory(id);
    if (single) {
      if (!single.sourceSpec) return { ok: false, status: 404, error: 'no source for this conversion' };
      const html = single.sourceSpec.kind === 'html' ? single.sourceSpec.html : null;
      const inputPath = single.sourceSpec.kind === 'file' ? single.sourceSpec.path : null;
      const opts = single.options || {};
      await runConvert(inputPath, html, opts.orientation, opts.background, { existing: single });
      return { ok: true, entry: publicSingleHistory(single) };
    }
    const batch = parseBatchHistoryId(id);
    if (batch) {
      const retried = batchManager.retry(batch.batchId, batch.index);
      if (!retried.ok) return { ok: false, status: retried.status || 400, error: retried.error };
      return { ok: true, pending: true, batch: retried.batch };
    }
    return { ok: false, status: 404, error: 'no such history entry' };
  }

  async function retryFailedHistory() {
    let retried = 0;
    let pending = 0;
    const failedSingles = [...singleHistory.values()]
      .filter((entry) => entry.status === 'failed')
      .map((entry) => entry.id);
    for (const id of failedSingles) {
      const outcome = await retryHistoryEntry(id);
      if (outcome.ok) retried++;
    }
    for (const batch of batchManager.list()) {
      for (const rec of batch.records || []) {
        if (rec.status !== 'failed') continue;
        const outcome = batchManager.retry(batch.id, rec.index);
        if (outcome.ok) {
          retried++;
          pending++;
        }
      }
    }
    return { retried, pending };
  }

  function clearHistory() {
    let cleared = 0;
    for (const entry of singleHistory.values()) {
      clearSingleArtifacts(entry);
      cleared++;
    }
    singleHistory.clear();
    cleared += batchManager.clear();
    return { cleared };
  }

  const savedTemplates = new Map();
  const MAX_SAVED_TEMPLATES = 100;
  const MAX_TEMPLATE_REVISIONS = 5;
  let templateSeq = 0;

  function templatePreview(html) {
    const lines = String(html || '')
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 4);
    const joined = lines.join(' ');
    return joined.length > 240 ? joined.slice(0, 240) + '…' : joined;
  }

  function publicRevision(rev) {
    return {
      id: rev.id,
      name: rev.name,
      profile: rev.profile,
      maxPages: rev.maxPages,
      bytes: rev.bytes,
      preview: rev.preview,
      html: rev.html,
      updatedAt: rev.updatedAt,
    };
  }

  function publicTemplate(entry) {
    return {
      id: entry.id,
      name: entry.name,
      profile: entry.profile,
      maxPages: entry.maxPages,
      bytes: entry.bytes,
      preview: entry.preview,
      html: entry.html,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      revisions: (entry.revisions || []).map(publicRevision),
    };
  }

  function listTemplates() {
    return [...savedTemplates.values()]
      .sort((a, b) => b.seq - a.seq || String(a.id).localeCompare(String(b.id)))
      .map(publicTemplate);
  }

  function validateTemplateRequest(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return { ok: false, status: 400, error: 'body must be a JSON object' };
    }
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) return { ok: false, status: 400, error: 'name must be a non-empty string' };
    if (name.length > 160) {
      return { ok: false, status: 400, error: 'name must be 160 characters or fewer' };
    }
    if (typeof body.html !== 'string' || !body.html.trim()) {
      return { ok: false, status: 400, error: 'html must be a non-empty HTML string' };
    }
    let profile = 'web';
    if (body.profile != null && body.profile !== '') {
      if (typeof body.profile !== 'string') {
        return { ok: false, status: 400, error: `profile must be one of ${PROFILE_NAMES.join(', ')}` };
      }
      profile = body.profile.toLowerCase();
      if (!PROFILE_NAMES.includes(profile)) {
        return { ok: false, status: 400, error: `profile must be one of ${PROFILE_NAMES.join(', ')}` };
      }
    }
    let maxPages = null;
    if (body.maxPages != null && body.maxPages !== '') {
      const n = typeof body.maxPages === 'number' ? body.maxPages : Number(String(body.maxPages).trim());
      if (!Number.isInteger(n) || n < 1) {
        return { ok: false, status: 400, error: 'maxPages must be a positive integer' };
      }
      maxPages = n;
    }
    return { ok: true, template: { name, html: body.html, profile, maxPages } };
  }

  function createSavedTemplate(tpl, now) {
    const entry = {
      id: 'tpl-' + crypto.randomBytes(6).toString('hex'),
      name: tpl.name,
      html: tpl.html,
      profile: tpl.profile,
      maxPages: tpl.maxPages,
      bytes: Buffer.byteLength(tpl.html, 'utf8'),
      preview: templatePreview(tpl.html),
      createdAt: now,
      updatedAt: now,
      revisions: [],
      seq: ++templateSeq,
    };
    savedTemplates.set(entry.id, entry);
    return entry;
  }

  function archiveTemplateRevision(entry) {
    const revision = {
      id: 'rev-' + crypto.randomBytes(6).toString('hex'),
      name: entry.name,
      profile: entry.profile,
      maxPages: entry.maxPages,
      bytes: entry.bytes,
      preview: entry.preview,
      html: entry.html,
      updatedAt: entry.updatedAt,
    };
    if (!Array.isArray(entry.revisions)) entry.revisions = [];
    entry.revisions.unshift(revision);
    if (entry.revisions.length > MAX_TEMPLATE_REVISIONS) {
      entry.revisions.length = MAX_TEMPLATE_REVISIONS;
    }
  }

  const emit = (event, data) => {
    const frame = `data: ${JSON.stringify({ event, data })}\n\n`;
    for (const res of state.clients) res.write(frame);
  };

  async function runConvert(inputPath, html, orientation, background, opts = {}) {
    const startedAt = new Date().toISOString();
    const source = html != null ? 'pasted.html' : path.basename(String(inputPath || 'document'));
    const sourceSpec = html != null ? { kind: 'html', html } : { kind: 'file', path: inputPath };
    const options = {
      orientation: orientation === 'landscape' ? 'landscape' : 'portrait',
      background: background || null,
    };
    let tempInput = null;
    try {
      if (html != null) {
        tempInput = path.join(workdir, `pasted-${crypto.randomBytes(4).toString('hex')}.html`);
        fs.writeFileSync(tempInput, html);
        inputPath = tempInput;
      }
      const result = await convert(inputPath, {
        out: state.master,
        orientation: options.orientation,
        background: options.background || undefined,
        inspector: true,
        // Pasted HTML has no trusted source directory: never read local files.
        ...(html != null ? { _noLocalAssets: true } : {}),
        onProgress: (event, data) => emit(event, data),
      });
      state.ready = true;
      state.inspector = result.inspector || null;
      state.sourceLabel = source;
      const historyEntry = await recordSingleHistory({
        existing: opts.existing || null,
        source,
        sourceSpec,
        options,
        startedAt,
        result,
      });
      emit('converted', { master: result.master, sections: result.detection.sections.length, inspector: !!state.inspector });
      return {
        ok: true,
        master: result.master,
        sections: result.detection.sections.length,
        inspector: !!state.inspector,
        historyId: historyEntry.id,
      };
    } catch (e) {
      state.inspector = null;
      const error = (e && e.message) || String(e);
      await recordSingleHistory({
        existing: opts.existing || null,
        source,
        sourceSpec,
        options,
        startedAt,
        error,
      });
      emit('error', { message: e && e.message });
      return { ok: false, error };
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
      } else if (url.pathname === '/batch' || url.pathname.startsWith('/batch/')) {
        const parts = url.pathname.split('/').filter(Boolean);
        if (parts.length === 1) {
          if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'use POST /batch' });
          const payload = await readJson(req, res);
          if (!payload) return;
          const valid = validateBatchRequest(payload);
          if (!valid.ok) return json(res, valid.status, { ok: false, error: valid.error });
          try {
            return json(res, 200, { ok: true, batch: batchManager.create(valid.spec) });
          } catch (e) {
            return json(res, 500, { ok: false, error: (e && e.message) || String(e) });
          }
        }
        const id = parts[1];
        if (parts.length === 2) {
          if (req.method !== 'GET') return json(res, 405, { ok: false, error: 'use GET' });
          const batch = batchManager.get(id);
          if (!batch) return json(res, 404, { ok: false, error: 'no such batch' });
          return json(res, 200, { ok: true, batch });
        }
        if (parts.length === 3 && parts[2] === 'download') {
          if (req.method !== 'GET') return json(res, 405, { ok: false, error: 'use GET' });
          const dl = batchManager.download(id);
          if (!dl.ok) return json(res, dl.status || 404, { ok: false, error: dl.error });
          res.writeHead(200, {
            'content-type': 'application/zip',
            'content-length': dl.buffer.length,
            'content-disposition': `attachment; filename="${dl.filename}"`,
            'cache-control': 'no-store',
          });
          return res.end(dl.buffer);
        }
        if (parts.length === 5 && parts[2] === 'records') {
          const n = Number(parts[3]);
          if (!Number.isInteger(n) || n < 1) return json(res, 404, { ok: false, error: 'no such record' });
          const action = parts[4];
          if (action === 'pdf') {
            if (req.method !== 'GET') return json(res, 405, { ok: false, error: 'use GET' });
            const found = batchManager.pdfFor(id, n);
            if (!found.ok) return json(res, found.status || 404, { ok: false, error: found.error });
            const stat = fs.statSync(found.path);
            res.writeHead(200, {
              'content-type': 'application/pdf',
              'content-length': stat.size,
              'content-disposition': `inline; filename="${found.name}"`,
              'cache-control': 'no-store',
            });
            return fs.createReadStream(found.path).pipe(res);
          }
          if (action === 'receipt') {
            if (req.method !== 'GET') return json(res, 405, { ok: false, error: 'use GET' });
            const found = batchManager.receiptFor(id, n);
            if (!found.ok) return json(res, found.status || 404, { ok: false, error: found.error });
            return json(res, 200, { ok: true, receipt: found.receipt });
          }
          if (action === 'proof') {
            if (req.method !== 'GET') return json(res, 405, { ok: false, error: 'use GET' });
            const found = batchManager.proofFor(id, n);
            if (!found.ok) return json(res, found.status || 404, { ok: false, error: found.error });
            const stat = fs.statSync(found.path);
            res.writeHead(200, {
              'content-type': 'application/pdf',
              'content-length': stat.size,
              'content-disposition': `inline; filename="${found.name}"`,
              'cache-control': 'no-store',
            });
            return fs.createReadStream(found.path).pipe(res);
          }
          if (action === 'retry') {
            if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'use POST' });
            const payload = await readJson(req, res);
            if (!payload) return;
            const retried = batchManager.retry(id, n);
            if (!retried.ok) return json(res, retried.status || 400, { ok: false, error: retried.error });
            return json(res, 200, { ok: true, batch: retried.batch });
          }
          return json(res, 404, { ok: false, error: 'not found' });
        }
        return json(res, 404, { ok: false, error: 'not found' });
      } else if (url.pathname === '/history' || url.pathname.startsWith('/history/')) {
        const parts = url.pathname.split('/').filter(Boolean);
        if (parts.length === 1) {
          if (req.method === 'GET') return json(res, 200, { ok: true, history: listHistory() });
          if (req.method === 'DELETE') {
            const cleared = clearHistory();
            return json(res, 200, { ok: true, cleared: cleared.cleared, history: [] });
          }
          return json(res, 405, { ok: false, error: 'use GET or DELETE /history' });
        }
        if (parts.length === 2 && parts[1] === 'export') {
          if (req.method !== 'GET') return json(res, 405, { ok: false, error: 'use GET' });
          const filterRaw = url.searchParams.get('filter');
          const filter = filterRaw == null || filterRaw === '' ? 'all' : String(filterRaw).toLowerCase();
          if (filter !== 'all' && filter !== 'passed' && filter !== 'failed') {
            return json(res, 400, { ok: false, error: 'filter must be all, passed or failed' });
          }
          const query = String(url.searchParams.get('q') || '');
          const entries = filteredHistory(filter, query);
          const text = JSON.stringify({
            ok: true,
            filter,
            query: query.trim(),
            count: entries.length,
            history: entries,
          }, null, 2) + '\n';
          res.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'content-length': Buffer.byteLength(text),
            'content-disposition': 'attachment; filename="colophon-history.json"',
            'cache-control': 'no-store',
          });
          return res.end(text);
        }
        if (parts.length === 2 && parts[1] === 'retry-failed') {
          if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'use POST' });
          const payload = await readJson(req, res);
          if (!payload) return;
          const outcome = await retryFailedHistory();
          return json(res, 200, {
            ok: true,
            retried: outcome.retried,
            pending: outcome.pending,
            history: listHistory(),
          });
        }
        const id = parts[1];
        if (parts.length === 3) {
          const action = parts[2];
          if (action === 'proof') {
            if (req.method !== 'GET') return json(res, 405, { ok: false, error: 'use GET' });
            const found = historyProof(id);
            if (!found.ok) return json(res, found.status || 404, { ok: false, error: found.error });
            const stat = fs.statSync(found.path);
            res.writeHead(200, {
              'content-type': 'application/pdf',
              'content-length': stat.size,
              'content-disposition': `inline; filename="${found.name}"`,
              'cache-control': 'no-store',
            });
            return fs.createReadStream(found.path).pipe(res);
          }
          if (action === 'pdf') {
            if (req.method !== 'GET') return json(res, 405, { ok: false, error: 'use GET' });
            const found = historyPdf(id);
            if (!found.ok) return json(res, found.status || 404, { ok: false, error: found.error });
            const stat = fs.statSync(found.path);
            res.writeHead(200, {
              'content-type': 'application/pdf',
              'content-length': stat.size,
              'content-disposition': `inline; filename="${found.name}"`,
              'cache-control': 'no-store',
            });
            return fs.createReadStream(found.path).pipe(res);
          }
          if (action === 'receipt') {
            if (req.method !== 'GET') return json(res, 405, { ok: false, error: 'use GET' });
            const found = historyReceipt(id);
            if (!found.ok) return json(res, found.status || 404, { ok: false, error: found.error });
            return json(res, 200, { ok: true, receipt: found.receipt });
          }
          if (action === 'retry') {
            if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'use POST' });
            const payload = await readJson(req, res);
            if (!payload) return;
            const retried = await retryHistoryEntry(id);
            if (!retried.ok) return json(res, retried.status || 400, { ok: false, error: retried.error });
            return json(res, 200, {
              ok: true,
              ...(retried.entry ? { entry: retried.entry } : {}),
              ...(retried.pending ? { pending: true } : {}),
            });
          }
        }
        return json(res, 404, { ok: false, error: 'not found' });
      } else if (url.pathname === '/templates' || url.pathname.startsWith('/templates/')) {
        const parts = url.pathname.split('/').filter(Boolean);
        if (parts.length === 1) {
          if (req.method === 'GET') return json(res, 200, { ok: true, templates: listTemplates() });
          if (req.method === 'POST') {
            const payload = await readJson(req, res);
            if (!payload) return;
            const valid = validateTemplateRequest(payload);
            if (!valid.ok) return json(res, valid.status || 400, { ok: false, error: valid.error });
            if (savedTemplates.size >= MAX_SAVED_TEMPLATES) {
              return json(res, 409, {
                ok: false,
                error: `saved templates limit reached (${MAX_SAVED_TEMPLATES})`,
              });
            }
            const now = new Date().toISOString();
            const entry = createSavedTemplate(valid.template, now);
            return json(res, 200, { ok: true, template: publicTemplate(entry) });
          }
          return json(res, 405, { ok: false, error: 'use GET or POST /templates' });
        }
        if (parts.length === 2 && parts[1] === 'export') {
          if (req.method !== 'GET') return json(res, 405, { ok: false, error: 'use GET' });
          const exported = listTemplates().map((t) => ({
            name: t.name,
            profile: t.profile,
            maxPages: t.maxPages,
            html: t.html,
          }));
          const text = JSON.stringify({ ok: true, count: exported.length, templates: exported }, null, 2) + '\n';
          res.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'content-length': Buffer.byteLength(text),
            'content-disposition': 'attachment; filename="colophon-templates.json"',
            'cache-control': 'no-store',
          });
          return res.end(text);
        }
        if (parts.length === 2 && parts[1] === 'import') {
          if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'use POST' });
          const payload = await readJson(req, res);
          if (!payload && (res.headersSent || res.destroyed)) return;
          if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            return json(res, 400, { ok: false, error: 'import body must be a JSON object' });
          }
          if (!Array.isArray(payload.templates)) {
            return json(res, 400, { ok: false, error: 'templates must be an array' });
          }
          if (!payload.templates.length) {
            return json(res, 400, { ok: false, error: 'templates must contain at least one template' });
          }
          const failures = [];
          const accepted = [];
          const capacity = MAX_SAVED_TEMPLATES - savedTemplates.size;
          for (let i = 0; i < payload.templates.length; i++) {
            const item = payload.templates[i];
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
              failures.push({ index: i, name: null, error: 'template must be a JSON object' });
              continue;
            }
            const rawName = typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 160) : null;
            const valid = validateTemplateRequest(item);
            if (!valid.ok) {
              failures.push({ index: i, name: rawName, error: valid.error });
              continue;
            }
            if (accepted.length >= capacity) {
              failures.push({
                index: i,
                name: valid.template.name,
                error: `saved templates limit reached (${MAX_SAVED_TEMPLATES})`,
              });
              continue;
            }
            accepted.push(valid.template);
          }
          const now = new Date().toISOString();
          for (let i = accepted.length - 1; i >= 0; i--) {
            createSavedTemplate(accepted[i], now);
          }
          const snapshot = listTemplates();
          if (!accepted.length) {
            return json(res, 400, {
              ok: false,
              error: `import failed: ${failures.length} template(s) failed`,
              imported: 0,
              failed: failures.length,
              failures,
              templates: snapshot,
            });
          }
          return json(res, 200, {
            ok: true,
            imported: accepted.length,
            failed: failures.length,
            failures,
            templates: snapshot,
          });
        }
        if (parts.length === 2) {
          const id = parts[1];
          if (req.method === 'GET') {
            const entry = savedTemplates.get(id);
            if (!entry) return json(res, 404, { ok: false, error: 'no such template' });
            return json(res, 200, { ok: true, template: publicTemplate(entry) });
          }
          if (req.method === 'DELETE') {
            const entry = savedTemplates.get(id);
            if (!entry) return json(res, 404, { ok: false, error: 'no such template' });
            entry.revisions = [];
            savedTemplates.delete(id);
            return json(res, 200, { ok: true, deleted: true, id });
          }
          if (req.method === 'PUT' || req.method === 'PATCH') {
            const entry = savedTemplates.get(id);
            if (!entry) return json(res, 404, { ok: false, error: 'no such template' });
            const payload = await readJson(req, res);
            if (!payload) return;
            const valid = validateTemplateRequest(payload);
            if (!valid.ok) return json(res, valid.status || 400, { ok: false, error: valid.error });
            const now = new Date();
            const prevMs = Date.parse(entry.updatedAt) || 0;
            archiveTemplateRevision(entry);
            entry.name = valid.template.name;
            entry.html = valid.template.html;
            entry.profile = valid.template.profile;
            entry.maxPages = valid.template.maxPages;
            entry.bytes = Buffer.byteLength(entry.html, 'utf8');
            entry.preview = templatePreview(entry.html);
            entry.updatedAt = new Date(Math.max(now.getTime(), prevMs + 1)).toISOString();
            return json(res, 200, { ok: true, template: publicTemplate(entry) });
          }
          return json(res, 405, { ok: false, error: 'use GET, PUT, PATCH or DELETE' });
        }
        return json(res, 404, { ok: false, error: 'not found' });
      } else {
        json(res, 404, { error: 'not found' });
      }
    } catch (e) {
      json(res, 500, { error: (e && e.message) || String(e) });
    }
  });

  server.uiToken = token; // so bin prints the tokenized URL; tests pass options.token
  server.batchManager = batchManager; // tests can await idle()/close() without guessing timings
  server.on('close', () => {
    clearInterval(state.watchTimer);
    batchManager.close().catch(() => {});
    fs.rmSync(workdir, { recursive: true, force: true });
  });
  return server;
}

/** Parse a port argument the way the bin expects. */
export function parsePort(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}
