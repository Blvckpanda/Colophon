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
 *   GET  /batch/:id/download             ZIP of ready record PDFs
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
  .pane-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 12px; }
  .pane-head h1 { margin: 0; }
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
  .record-row { display: grid; grid-template-columns: 52px minmax(0, 1fr) auto auto auto; grid-template-areas: "thumb main status facts actions"; align-items: center; gap: 12px; padding: 10px 12px; border: 1px solid var(--b-line); border-radius: 12px; background: var(--b-surface-2); }
  .record-row[data-status="failed"] { border-color: rgba(185, 28, 28, 0.3); }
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
  .record-actions { grid-area: actions; display: flex; align-items: center; justify-content: flex-end; gap: 6px; }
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
      grid-template-areas: "thumb main status" "thumb facts actions";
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
</style>
</head>
<body>
  <div id="pane">
    <div class="pane-head">
      <h1>colophon ui</h1>
      <button id="openBatch" class="batch-open" type="button">Batch conversion</button>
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
    <div id="receiptModal" class="modal hidden" role="dialog" aria-modal="true" aria-labelledby="receiptTitle">
      <div class="modal-card">
        <header>
          <h2 id="receiptTitle">Receipt</h2>
          <button id="closeReceipt" class="btn ghost" type="button">Close</button>
        </header>
        <div id="receiptBody" class="receipt-body"></div>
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
    li.appendChild(thumb);
    li.appendChild(main);
    li.appendChild(statusWrap);
    li.appendChild(facts);
    li.appendChild(actions);
    li._batchRow = {
      thumb: thumb,
      label: label,
      sub: sub,
      pill: pill,
      pages: pages,
      receipt: receipt,
      receiptWord: receiptWord,
      receiptState: receiptState,
      actions: actions
    };
    return li;
  }
  function renderRowActions(host, rec) {
    var busy = rec.status === 'queued' || rec.status === 'converting';
    var signature = rec.status + '|' + (rec.hasPdf ? '1' : '0') + '|' + (rec.hasReceipt ? '1' : '0');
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
    var retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'row-action';
    retry.textContent = 'Retry';
    retry.disabled = busy;
    retry.onclick = function () { retryRecord(rec.index); };
    host.appendChild(retry);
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
    renderRowActions(refs.actions, rec);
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
    var box = el('batchConn');
    if (!box) return;
    box.setAttribute('data-state', state);
    el('batchConnText').textContent = text;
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
  updateRunButton();
  updateReadyHint();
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
