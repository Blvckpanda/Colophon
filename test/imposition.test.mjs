/**
 * imposition.test.mjs — prepress imposition on the print path (fixed N-up grids
 * and saddle-stitch booklets): option validation, pure sheet math and page
 * order, trim/bleed/media box preservation, signature arithmetic, Form
 * XObject placement, spot-color rewriting inside imposed pages, crop marks,
 * preflight checks, and optional browser-backed print runs.
 *
 * Pure and synthetic tests need no Chromium. Browser-backed tests skip cleanly
 * when Chromium is unavailable.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import {
  normalizePrintOptions,
  normalizeImposeOption,
  planImposition,
  validateImpositionPlan,
  applyPrintTail,
  checkPrintStructure,
  PRINT_DEFAULT_GUTTER_IN,
} from '../src/print.js';
import { convert, extractPages, findChromium } from '../src/index.js';
import { buildReceipt } from '../src/receipt.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'bin', 'colophon.js');
const skip = findChromium() ? false : 'Chromium not available';

const A4 = [595.28, 841.89];

/* ---------------------------------------------------------------- helpers */

function boxNumbers(doc, page, name) {
  let value = page.node.get(PDFName.of(name));
  if (value && !(value instanceof PDFArray) && typeof doc.context.lookup === 'function') {
    try {
      value = doc.context.lookup(value, PDFArray);
    } catch {
      return null;
    }
  }
  if (!(value instanceof PDFArray) || value.size() !== 4) return null;
  const out = [];
  for (let i = 0; i < 4; i++) {
    const item = value.get(i);
    if (typeof item === 'number') out.push(item);
    else if (item && typeof item.asNumber === 'function') out.push(item.asNumber());
    else if (item && typeof item.numberValue === 'number') out.push(item.numberValue());
    else if (item && typeof item.value === 'number') out.push(item.value);
    else out.push(Number(item));
  }
  return out;
}

function assertClose(actual, expected, eps = 0.02, label = '') {
  assert.ok(
    Math.abs(Number(actual) - Number(expected)) <= eps,
    `${label}: expected ${expected}, got ${actual}`
  );
}

function decodeStream(doc, entry) {
  const stream = entry && entry.dict ? entry : doc.context.lookup(entry);
  if (!stream || !stream.dict) return '';
  let raw = Buffer.from(stream.contents);
  const filter = String(stream.dict.get(PDFName.of('Filter')) || '');
  if (filter.includes('FlateDecode')) {
    try {
      raw = zlib.inflateSync(raw);
    } catch {
      /* pdf-lib sometimes exposes already-decoded bytes */
    }
  }
  return raw.toString('latin1');
}

function pageContentStreams(doc, page) {
  const val = page.node.get(PDFName.of('Contents'));
  const entries = [];
  if (val instanceof PDFArray) {
    for (let i = 0; i < val.size(); i++) entries.push(val.get(i));
  } else if (val !== undefined) {
    let resolved = val;
    if (val && val.dict === undefined) {
      try {
        resolved = doc.context.lookup(val);
      } catch {
        resolved = val;
      }
    }
    if (resolved instanceof PDFArray) {
      for (let i = 0; i < resolved.size(); i++) entries.push(resolved.get(i));
    } else {
      entries.push(val);
    }
  }
  return entries.map((entry) => decodeStream(doc, entry));
}

function formNamesInOrder(doc, page) {
  const text = pageContentStreams(doc, page).join('\n');
  const names = [];
  const re = /\/ColophonPage(\d+)\s+Do/g;
  let m;
  while ((m = re.exec(text))) names.push(Number(m[1]));
  return names;
}

async function makeSyntheticDoc(pageCount, { width = A4[0], height = A4[1], redFirst = false } = {}) {
  const doc = await PDFDocument.create();
  doc.setTitle('Imposition synthetic');
  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([width, height]);
    const shift = (i % 4) * 3;
    const content =
      (redFirst && i === 0 ? '1 0 0 rg\n' : '0 0 0 rg\n') +
      `0 0 ${10 + shift} 10 re f\n`;
    page.node.set(
      PDFName.of('Contents'),
      doc.context.register(doc.context.flateStream(Buffer.from(content, 'latin1'), {}))
    );
    page.node.set(PDFName.of('Resources'), doc.context.obj({}));
  }
  return doc;
}

/* ------------------------------------------------------------ pure options */

test('imposition options: grid strings, booklet, gutter defaults and validation', () => {
  assert.equal(normalizeImposeOption(null), null);
  assert.deepEqual(normalizeImposeOption('2x2'), { mode: 'grid', columns: 2, rows: 2 });
  assert.deepEqual(normalizeImposeOption(' 3 × 2 '), { mode: 'grid', columns: 3, rows: 2 });
  assert.deepEqual(normalizeImposeOption('booklet'), { mode: 'booklet', columns: 2, rows: 1 });
  assert.deepEqual(normalizeImposeOption('saddle-stitch'), { mode: 'booklet', columns: 2, rows: 1 });
  assert.deepEqual(normalizeImposeOption({ mode: 'grid', columns: 2, rows: 1 }), {
    mode: 'grid',
    columns: 2,
    rows: 1,
  });
  assert.deepEqual(normalizeImposeOption({ mode: 'booklet' }), { mode: 'booklet', columns: 2, rows: 1 });

  for (const bad of ['', 'nope', '2x', '0x2', '5x2', '2.5x2', { mode: 'nope' }, { mode: 'grid', columns: 2.5, rows: 2 }]) {
    assert.throws(() => normalizeImposeOption(bad), /impose|columns|rows|mode/);
  }

  const onlyImpose = normalizePrintOptions({ impose: '2x2' });
  assert.equal(onlyImpose.print, true);
  assert.deepEqual(onlyImpose.impose, {
    mode: 'grid',
    columns: 2,
    rows: 2,
    gutter: PRINT_DEFAULT_GUTTER_IN,
    gutterPt: PRINT_DEFAULT_GUTTER_IN * 72,
    slotsPerSheet: 4,
  });
  const book = normalizePrintOptions({ print: true, impose: 'booklet', gutter: 0 });
  assert.equal(book.impose.mode, 'booklet');
  assert.equal(book.impose.columns, 2);
  assert.equal(book.impose.rows, 1);
  assert.equal(book.impose.slotsPerSheet, 2);
  assert.equal(book.impose.gutter, 0);
  assert.equal(book.impose.gutterPt, 0);
  assert.equal(normalizePrintOptions({ print: true }).impose, null);

  assert.throws(() => normalizePrintOptions({ print: true, gutter: 0.1 }), /gutter requires impose/);
  assert.throws(() => normalizePrintOptions({ print: true, impose: '2x2', gutter: -1 }), /gutter must be/);
  assert.throws(() => normalizePrintOptions({ print: true, impose: '2x2', gutter: 3 }), /gutter must be/);
  assert.throws(() => normalizePrintOptions({ print: true, impose: '2x2', gutter: 'x' }), /gutter must be/);
  assert.throws(() => normalizePrintOptions({ print: true, impose: '2x2', gutter: '' }), /gutter must be/);
  assert.throws(() => normalizePrintOptions({ print: true, impose: '2x2', einvoice: true }), /cannot combine/);
});

/* ----------------------------------------------------------- sheet math */

test('imposition plan: fixed N-up grid math, row-major order and blank slots', () => {
  const spec = normalizePrintOptions({ print: true, impose: '2x2', gutter: 0.25 }).impose;
  const plan = planImposition({ pageCount: 5, pageWidth: 100, pageHeight: 200, impose: spec });
  assert.equal(plan.mode, 'grid');
  assert.equal(plan.columns, 2);
  assert.equal(plan.rows, 2);
  assert.equal(plan.slotsPerSheet, 4);
  assert.equal(plan.gutterIn, 0.25);
  assert.equal(plan.gutterPt, 18);
  assert.equal(plan.sourcePages, 5);
  assert.equal(plan.sheets, 2);
  assert.equal(plan.blankSlots, 3);
  assert.equal(plan.foldedSheets, null);
  assert.equal(plan.sheetWidthPt, 218);
  assert.equal(plan.sheetHeightPt, 418);
  assert.deepEqual(
    plan.placements.map((p) => [p.sheet, p.slot, p.sourcePage, p.row, p.column, p.x, p.y]),
    [
      [1, 1, 1, 1, 1, 0, 218],
      [1, 2, 2, 1, 2, 118, 218],
      [1, 3, 3, 2, 1, 0, 0],
      [1, 4, 4, 2, 2, 118, 0],
      [2, 1, 5, 1, 1, 0, 218],
    ]
  );
  assert.deepEqual(validateImpositionPlan(plan), []);

  const wide = planImposition({
    pageCount: 3,
    pageWidth: 100,
    pageHeight: 200,
    impose: normalizePrintOptions({ print: true, impose: { mode: 'grid', columns: 3, rows: 1 }, gutter: 0 }).impose,
  });
  assert.equal(wide.sheets, 1);
  assert.equal(wide.blankSlots, 0);
  assert.equal(wide.sheetWidthPt, 300);
  assert.equal(wide.sheetHeightPt, 200);
  assert.deepEqual(wide.placements.map((p) => [p.sourcePage, p.column, p.x]), [
    [1, 1, 0],
    [2, 2, 100],
    [3, 3, 200],
  ]);
});

test('imposition plan: saddle-stitch booklet order and signature arithmetic', () => {
  const spec = normalizePrintOptions({ print: true, impose: 'booklet', gutter: 0.125 }).impose;
  const plan = planImposition({ pageCount: 8, pageWidth: 100, pageHeight: 200, impose: spec });
  assert.equal(plan.mode, 'booklet');
  assert.equal(plan.columns, 2);
  assert.equal(plan.rows, 1);
  assert.equal(plan.slotsPerSheet, 2);
  assert.equal(plan.sheets, 4);
  assert.equal(plan.foldedSheets, 2);
  assert.equal(plan.blankSlots, 0);
  assert.equal(plan.sheetWidthPt, 209);
  assert.equal(plan.sheetHeightPt, 200);
  assert.deepEqual(
    plan.placements.map((p) => [p.sheet, p.slot, p.sourcePage, p.column, p.x]),
    [
      [1, 1, 8, 1, 0],
      [1, 2, 1, 2, 109],
      [2, 1, 2, 1, 0],
      [2, 2, 7, 2, 109],
      [3, 1, 6, 1, 0],
      [3, 2, 3, 2, 109],
      [4, 1, 4, 1, 0],
      [4, 2, 5, 2, 109],
    ]
  );
  assert.deepEqual(validateImpositionPlan(plan), []);

  const four = planImposition({ pageCount: 4, pageWidth: 100, pageHeight: 200, impose: spec });
  assert.equal(four.sheets, 2);
  assert.equal(four.foldedSheets, 1);
  assert.deepEqual(four.placements.map((p) => [p.sheet, p.sourcePage]), [
    [1, 4],
    [1, 1],
    [2, 2],
    [2, 3],
  ]);

  for (const bad of [0, 1, 2, 3, 5, 6, 7]) {
    assert.throws(
      () => planImposition({ pageCount: bad, pageWidth: 100, pageHeight: 200, impose: spec }),
      /at least one page|divisible by 4/
    );
  }
  assert.throws(
    () => planImposition({ pageCount: 6, pageWidth: 100, pageHeight: 200, impose: spec }),
    /multiple of 4/
  );
});

test('imposition plan validation catches tampered arithmetic, order, and coordinates', () => {
  const spec = normalizePrintOptions({ print: true, impose: '2x2', gutter: 0.125 }).impose;
  const plan = planImposition({ pageCount: 5, pageWidth: 100, pageHeight: 200, impose: spec });
  assert.deepEqual(validateImpositionPlan(plan), []);

  const badSheets = { ...plan, sheets: 99 };
  assert.ok(validateImpositionPlan(badSheets).some((x) => /sheets is 99/.test(x)));

  const swapped = {
    ...plan,
    placements: plan.placements.map((p, i) => (i === 0 ? { ...p, sourcePage: 2 } : i === 1 ? { ...p, sourcePage: 1 } : p)),
  };
  assert.ok(validateImpositionPlan(swapped).some((x) => /repeats sourcePage|breaks the grid page order/.test(x)));

  const moved = {
    ...plan,
    placements: plan.placements.map((p, i) => (i === 0 ? { ...p, x: 999 } : p)),
  };
  assert.ok(validateImpositionPlan(moved).some((x) => /exceeds the press sheet|breaks the grid page order/.test(x)));

  assert.ok(validateImpositionPlan(null).length > 0);
});

/* --------------------------------------------------- synthetic PDF tails */

test('print tail imposition: 2x2 grid places pages on one press sheet and preserves boxes', async () => {
  const doc = await makeSyntheticDoc(4);
  const spec = normalizePrintOptions({
    print: true,
    pdfx: 'X-4',
    impose: '2x2',
    gutter: 0.25,
    bleed: 0.125,
    cropMarks: true,
  });
  const tail = applyPrintTail(doc, spec, { title: 'Grid synthetic' });
  assert.equal(tail.pages, 1);
  assert.equal(doc.getPageCount(), 1);
  assert.equal(tail.imposition.mode, 'grid');
  assert.equal(tail.imposition.sheets, 1);
  assert.equal(tail.imposition.blankSlots, 0);
  assert.equal(tail.imposition.placements.length, 4);
  assert.deepEqual(formNamesInOrder(doc, doc.getPages()[0]), [1, 2, 3, 4]);

  const page = doc.getPages()[0];
  const sheetW = tail.imposition.sheetWidthPt;
  const sheetH = tail.imposition.sheetHeightPt;
  assertClose(sheetW, 2 * A4[0] + 18, 0.02, 'sheet width');
  assertClose(sheetH, 2 * A4[1] + 18, 0.02, 'sheet height');
  const trim = boxNumbers(doc, page, 'TrimBox');
  const bleed = boxNumbers(doc, page, 'BleedBox');
  const media = boxNumbers(doc, page, 'MediaBox');
  const offset = tail.offsetPt;
  assertClose(trim[0], offset, 0.02, 'trim left');
  assertClose(trim[1], offset, 0.02, 'trim bottom');
  assertClose(trim[2], offset + sheetW, 0.02, 'trim right');
  assertClose(trim[3], offset + sheetH, 0.02, 'trim top');
  assertClose(trim[2] - trim[0], sheetW, 0.02, 'trim width');
  assertClose(trim[3] - trim[1], sheetH, 0.02, 'trim height');
  assertClose(bleed[0], offset - tail.bleedPt, 0.02, 'bleed left');
  assertClose(bleed[2] - bleed[0], sheetW + 2 * tail.bleedPt, 0.02, 'bleed width');
  assertClose(media[2], sheetW + 2 * offset, 0.02, 'media width');
  assertClose(media[3], sheetH + 2 * offset, 0.02, 'media height');

  const preflight = checkPrintStructure(doc, spec, { tail });
  assert.equal(preflight.ok, true, JSON.stringify(preflight.findings));
  assert.equal(preflight.structure.imposition.mode, 'grid');
  assert.equal(preflight.structure.imposition.sheets, 1);
  assert.equal(preflight.structure.imposition.placements, 4);
});

test('print tail imposition: blank slots get no ghost ticks and outer ticks stay outside BleedBox', async () => {
  const doc = await makeSyntheticDoc(5);
  const spec = normalizePrintOptions({
    print: true,
    impose: '2x2',
    gutter: 0.125,
    bleed: 0.125,
    cropMarks: true,
  });
  const tail = applyPrintTail(doc, spec, { title: 'Partial sheet' });
  assert.equal(tail.imposition.sheets, 2);
  assert.equal(tail.imposition.blankSlots, 3);
  const pages = doc.getPages();
  const sheetLines = (page) => {
    const ops = pageContentStreams(doc, page).join('\n');
    return [...ops.matchAll(/(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+m\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+l S/g)]
      .map((m) => m.slice(1).map(Number));
  };
  const lines0 = sheetLines(pages[0]);
  const lines1 = sheetLines(pages[1]);
  assert.ok(lines0.length > lines1.length, `sheet 1 (${lines0.length} marks) should have more marks than sparse sheet 2 (${lines1.length} marks)`);

  for (let i = 0; i < pages.length; i++) {
    const bleed = boxNumbers(doc, pages[i], 'BleedBox');
    const [bx0, by0, bx1, by1] = bleed;
    const strictlyInsideBleed = (x, y) => x > bx0 + 0.05 && x < bx1 - 0.05 && y > by0 + 0.05 && y < by1 - 0.05;
    const lines = sheetLines(pages[i]);
    const pagePlacements = tail.imposition.placements.filter((p) => p.sheet === i + 1);
    // Exterior sheet crop marks must never have endpoints on the outer TrimBox inside BleedBox.
    for (const [x1, y1, x2, y2] of lines) {
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      if (!strictlyInsideBleed(mx, my)) continue;
      // Only interior gutter ticks are allowed inside BleedBox, never over a blank slot's outer edge.
      const nearAnyPlacement = pagePlacements.some((p) => {
        const px0 = tail.offsetPt + p.x;
        const py0 = tail.offsetPt + p.y;
        const px1 = px0 + p.width;
        const py1 = py0 + p.height;
        return mx >= px0 - 6 && mx <= px1 + 6 && my >= py0 - 6 && my <= py1 + 6;
      });
      assert.ok(nearAnyPlacement, `sheet ${i + 1}: unexpected mark inside BleedBox at (${mx}, ${my})`);
    }
    // Specifically verify no mark endpoint sits strictly inside BleedBox along outer margins.
    const trim = boxNumbers(doc, pages[i], 'TrimBox');
    const [tx0, ty0, tx1, ty1] = trim;
    for (const [x1, y1, x2, y2] of lines) {
      for (const [x, y] of [[x1, y1], [x2, y2]]) {
        const onOuterBleedBand =
          (x < tx0 - 0.05 && x > bx0 + 0.05) ||
          (x > tx1 + 0.05 && x < bx1 - 0.05) ||
          (y < ty0 - 0.05 && y > by0 + 0.05) ||
          (y > ty1 + 0.05 && y < by1 - 0.05);
        assert.equal(onOuterBleedBand, false, `sheet ${i + 1}: crop mark enters outer bleed band at (${x}, ${y})`);
      }
    }
  }
});

test('print tail imposition: saddle-stitch booklet order, boxes, and preflight', async () => {
  const doc = await makeSyntheticDoc(8);
  const spec = normalizePrintOptions({
    print: true,
    impose: 'booklet',
    gutter: 0.125,
    bleed: 0.125,
    cropMarks: true,
  });
  const tail = applyPrintTail(doc, spec, { title: 'Booklet synthetic' });
  assert.equal(tail.pages, 4);
  assert.equal(doc.getPageCount(), 4);
  assert.equal(tail.imposition.mode, 'booklet');
  assert.equal(tail.imposition.sourcePages, 8);
  assert.equal(tail.imposition.foldedSheets, 2);
  assert.equal(tail.imposition.sheets, 4);
  assert.deepEqual(
    doc.getPages().map((p) => formNamesInOrder(doc, p)),
    [
      [8, 1],
      [2, 7],
      [6, 3],
      [4, 5],
    ]
  );
  const page0 = doc.getPages()[0];
  const trim = boxNumbers(doc, page0, 'TrimBox');
  assertClose(trim[2] - trim[0], 2 * A4[0] + 9, 0.02, 'booklet spread width');
  assertClose(trim[3] - trim[1], A4[1], 0.02, 'booklet spread height');

  const preflight = checkPrintStructure(doc, spec, { tail });
  assert.equal(preflight.ok, true, JSON.stringify(preflight.findings));
  assert.equal(preflight.structure.imposition.foldedSheets, 2);
  assert.equal(preflight.structure.imposition.sheets, 4);
});

test('print tail imposition: invalid page counts/sizes/rotation fail loudly; spot rewrite reaches forms', async () => {
  const spec = normalizePrintOptions({ print: true, impose: 'booklet', cropMarks: false });
  const six = await makeSyntheticDoc(6);
  assert.throws(() => applyPrintTail(six, spec, { title: 'Bad booklet' }), /multiple of 4/);

  const mixed = await PDFDocument.create();
  mixed.setTitle('Mixed');
  mixed.addPage([595.28, 841.89]);
  mixed.addPage([612, 792]);
  assert.throws(
    () => applyPrintTail(mixed, normalizePrintOptions({ print: true, impose: '2x2' }), { title: 'Mixed' }),
    /uniform source page sizes/
  );

  const rotated = await makeSyntheticDoc(1);
  rotated.getPages()[0].node.set(PDFName.of('Rotate'), rotated.context.obj(90));
  assert.throws(
    () => applyPrintTail(rotated, normalizePrintOptions({ print: true, impose: '2x2' }), { title: 'Rotated' }),
    /rotated source pages/
  );

  const spotDoc = await makeSyntheticDoc(1, { redFirst: true });
  const spotSpec = normalizePrintOptions({
    print: true,
    impose: '2x2',
    cropMarks: false,
    spotColors: ['Brand:0,1,0,0:#ff0000'],
  });
  const spotTail = applyPrintTail(spotDoc, spotSpec, { title: 'Spot imposed' });
  assert.equal(spotTail.spotColors[0].replacements, 1);
  const spotPreflight = checkPrintStructure(spotDoc, spotSpec, { tail: spotTail });
  assert.equal(spotPreflight.ok, true, JSON.stringify(spotPreflight.findings));
  assert.ok(!spotPreflight.findings.some((f) => f.code === 'rgb-content'));
  const formStreams = spotDoc
    .getPages()[0]
    .node.Resources()
    .lookupMaybe(PDFName.of('XObject'), PDFDict);
  assert.ok(formStreams);
  const formRef = formStreams.get(PDFName.of('ColophonPage1'));
  const formText = decodeStream(spotDoc, formRef);
  assert.match(formText, /\/ColophonSpot0\s+cs/);
  assert.match(formText, /1\s+scn/);
});

test('print preflight rejects missing, mismatched, or tampered imposition plans', async () => {
  const doc = await makeSyntheticDoc(4);
  const spec = normalizePrintOptions({ print: true, impose: '2x2', cropMarks: false });
  const tail = applyPrintTail(doc, spec, { title: 'Preflight imposition' });
  assert.equal(checkPrintStructure(doc, spec, { tail }).ok, true);

  const missing = checkPrintStructure(doc, spec, { tail: { ...tail, imposition: null } });
  assert.equal(missing.ok, false);
  assert.ok(missing.findings.some((f) => f.code === 'imposition-missing' && f.severity === 'error'));

  const specMismatch = checkPrintStructure(doc, spec, {
    tail: { ...tail, imposition: { ...tail.imposition, gutterPt: 0 } },
  });
  assert.equal(specMismatch.ok, false);
  assert.ok(specMismatch.findings.some((f) => f.code === 'imposition-spec'));

  const badPlan = checkPrintStructure(doc, spec, {
    tail: { ...tail, imposition: { ...tail.imposition, placements: tail.imposition.placements.slice(1) } },
  });
  assert.equal(badPlan.ok, false);
  assert.ok(badPlan.findings.some((f) => f.code === 'imposition-plan'));

  const badBoxes = checkPrintStructure(doc, spec, {
    tail: { ...tail, imposition: { ...tail.imposition, sheetWidthPt: tail.imposition.sheetWidthPt + 12 } },
  });
  assert.equal(badBoxes.ok, false);
  assert.ok(badBoxes.findings.some((f) => f.code === 'imposition-boxes' || f.code === 'imposition-plan'));
});

/* ---------------------------------------------------------------- CLI flags */

test('CLI: imposition flags validate before conversion (usage errors exit 2)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-impose-cli-'));
  try {
    const file = path.join(dir, 'doc.html');
    fs.writeFileSync(file, '<!DOCTYPE html><html><head><title>CLI</title></head><body><main><section><p>Hi</p></section></main></body></html>');
    const run = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8' });
    const badImpose = run([file, '--flow', '--impose', 'bogus']);
    assert.equal(badImpose.status, 2);
    assert.match(badImpose.stderr, /impose must be/);
    const noFlow = run([file, '--impose', '2x2']);
    assert.equal(noFlow.status, 2);
    assert.match(noFlow.stderr, /--flow only/);
    const noImpose = run([file, '--flow', '--gutter', '0.1']);
    assert.equal(noImpose.status, 2);
    assert.match(noImpose.stderr, /gutter requires impose/);
    const badGutter = run([file, '--flow', '--impose', '2x2', '--gutter', '3']);
    assert.equal(badGutter.status, 2);
    assert.match(badGutter.stderr, /gutter must be/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* -------------------------------------------------------- browser-backed */

function multiPageHtml(pages) {
  const blocks = Array.from({ length: pages }, (_, i) => {
    const last = i === pages - 1;
    return (
      `<section class="p"${last ? '' : ' style="break-after: page; page-break-after: always;"'}>` +
      `<h1>PAGE ${i + 1}</h1><p>Imposition marker ${i + 1}</p></section>`
    );
  }).join('');
  return (
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Imposition e2e</title>' +
    '<style>body{margin:0;font:16px sans-serif}.p{height:600px;padding:20px;box-sizing:border-box}</style>' +
    `</head><body>${blocks}</body></html>`
  );
}

test('print imposition end-to-end: 2x2 grid and saddle-stitch booklet', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-impose-e2e-'));
  try {
    const src = path.join(dir, 'pages.html');
    fs.writeFileSync(src, multiPageHtml(4));

    const gridOut = path.join(dir, 'grid.pdf');
    const grid = await convert(src, {
      flow: true,
      profile: 'print',
      impose: '2x2',
      gutter: 0.125,
      out: gridOut,
      title: 'Impose grid e2e',
    });
    assert.equal(grid.verification.ok, true, JSON.stringify(grid.verification));
    assert.equal(grid.print.preflight.ok, true, JSON.stringify(grid.print.preflight.findings));
    assert.equal(grid.print.imposition.mode, 'grid');
    assert.equal(grid.print.imposition.sourcePages, 4);
    assert.equal(grid.print.imposition.sheets, 1);
    assert.equal(grid.print.imposition.slotsPerSheet, 4);
    assert.equal(grid.print.imposition.gutterIn, 0.125);
    assert.equal(grid.verification.pages, 1);
    assert.equal(grid.verification.sourcePages, 4);
    assert.equal(grid.verification.imposition.sheets, 1);

    const gridDoc = await PDFDocument.load(fs.readFileSync(gridOut));
    assert.equal(gridDoc.getPageCount(), 1);
    const expectedGridW = 2 * grid.print.imposition.pageWidthPt + 9;
    const expectedGridH = 2 * grid.print.imposition.pageHeightPt + 9;
    const gridTrim = boxNumbers(gridDoc, gridDoc.getPages()[0], 'TrimBox');
    assertClose(gridTrim[2] - gridTrim[0], expectedGridW, 0.1, 'grid trim width');
    assertClose(gridTrim[3] - gridTrim[1], expectedGridH, 0.1, 'grid trim height');
    assert.ok(boxNumbers(gridDoc, gridDoc.getPages()[0], 'BleedBox'));
    assert.ok(boxNumbers(gridDoc, gridDoc.getPages()[0], 'MediaBox'));
    const gridPagesText = (await extractPages(gridOut)).join(' ').replace(/\s+/g, '');
    for (const marker of ['PAGE1', 'PAGE2', 'PAGE3', 'PAGE4']) {
      assert.ok(gridPagesText.includes(marker), `grid sheet should carry ${marker}: ${gridPagesText}`);
    }

    const gridReceipt = buildReceipt(grid, { input: 'pages.html' });
    assert.equal(gridReceipt.status, 'passed');
    assert.equal(gridReceipt.output.pages, 1);
    assert.equal(gridReceipt.standards.print.imposition.mode, 'grid');
    assert.equal(gridReceipt.standards.print.imposition.sheets, 1);
    assert.equal(gridReceipt.standards.print.imposition.placements.length, 4);
    assert.ok(gridReceipt.checks.some((c) => c.id === 'imposition' && c.ok === true));
    assert.match(gridReceipt.checks.find((c) => c.id === 'imposition').detail, /2x2 grid/);

    const bookOut = path.join(dir, 'booklet.pdf');
    const book = await convert(src, {
      flow: true,
      profile: 'print',
      impose: 'booklet',
      gutter: 0.125,
      out: bookOut,
      title: 'Impose booklet e2e',
    });
    assert.equal(book.verification.ok, true, JSON.stringify(book.verification));
    assert.equal(book.print.preflight.ok, true, JSON.stringify(book.print.preflight.findings));
    assert.equal(book.print.imposition.mode, 'booklet');
    assert.equal(book.print.imposition.foldedSheets, 1);
    assert.equal(book.print.imposition.sheets, 2);
    assert.equal(book.print.imposition.blankSlots, 0);
    assert.equal(book.verification.pages, 2);
    assert.equal(book.verification.sourcePages, 4);

    const bookDoc = await PDFDocument.load(fs.readFileSync(bookOut));
    assert.equal(bookDoc.getPageCount(), 2);
    const bookTexts = (await extractPages(bookOut)).map((t) => t.replace(/\s+/g, ''));
    assert.ok(bookTexts[0].includes('PAGE4') && bookTexts[0].includes('PAGE1'), bookTexts[0]);
    assert.ok(!bookTexts[0].includes('PAGE2') && !bookTexts[0].includes('PAGE3'), bookTexts[0]);
    assert.ok(bookTexts[1].includes('PAGE2') && bookTexts[1].includes('PAGE3'), bookTexts[1]);
    assert.ok(!bookTexts[1].includes('PAGE1') && !bookTexts[1].includes('PAGE4'), bookTexts[1]);
    const bookTrim = boxNumbers(bookDoc, bookDoc.getPages()[0], 'TrimBox');
    assertClose(bookTrim[2] - bookTrim[0], 2 * book.print.imposition.pageWidthPt + 9, 0.1, 'booklet trim width');
    assertClose(bookTrim[3] - bookTrim[1], book.print.imposition.pageHeightPt, 0.1, 'booklet trim height');

    const bookReceipt = buildReceipt(book, { input: 'pages.html' });
    assert.equal(bookReceipt.output.pages, 2);
    assert.equal(bookReceipt.standards.print.imposition.mode, 'booklet');
    assert.equal(bookReceipt.standards.print.imposition.foldedSheets, 1);
    assert.ok(bookReceipt.checks.some((c) => c.id === 'imposition' && /saddle-stitch booklet/.test(c.detail)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
