/**
 * fit.test.mjs — bounded page-budget fitting plans (`--max-pages` / maxPages).
 *
 * Pure tests pin the plan arithmetic, floor, validation, overflow reasons,
 * receipt/proof recording, and report serialization. Browser-backed tests pin
 * the user-visible strategies: reflow, the readable shrink ladder, an alternate
 * template/slot, the impossible-budget failure, and the email reflow skip.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import {
  FIT_FLOOR,
  FIT_LADDER,
  FIT_STRATEGIES,
  DEFAULT_FIT_SLOT,
  MAX_FIT_ATTEMPTS,
  prepareFit,
  buildCandidates,
  pickBestAttempt,
  overflowReasons,
  buildFitRecord,
} from '../src/fit.js';
import { convert } from '../src/pipeline.js';
import { findChromium } from '../src/browser.js';
import { buildReceipt, buildProofSheetPdf } from '../src/receipt.js';
import { extractPages, applyPageBudget } from '../src/verify.js';
import { buildJsonReport } from '../src/report.js';

test('fit constants: fixed readable ladder, floor 0.9, bounded attempts', () => {
  assert.equal(FIT_FLOOR, 0.9);
  assert.equal(FIT_LADDER[0], 1);
  for (let i = 1; i < FIT_LADDER.length; i++) {
    assert.ok(FIT_LADDER[i] < FIT_LADDER[i - 1], 'ladder is strictly descending');
    assert.ok(FIT_LADDER[i] >= FIT_FLOOR, 'no rung is below the floor');
  }
  assert.equal(FIT_LADDER[FIT_LADDER.length - 1], FIT_FLOOR);
  assert.deepEqual([...FIT_STRATEGIES], ['none', 'shrink', 'reflow', 'alternate-template']);
  assert.equal(MAX_FIT_ATTEMPTS, FIT_LADDER.length + 1);
});

test('prepareFit: validates the alternate template and its single slot', () => {
  assert.deepEqual(prepareFit(undefined, 2), { alternateTemplate: null, slot: DEFAULT_FIT_SLOT, template: null });
  assert.throws(() => prepareFit({ alternateTemplate: '<html></html>' }, null), /require maxPages/);
  assert.throws(() => prepareFit('template'), /fit must be an object/);
  assert.throws(() => prepareFit({ alternateTemplate: '<html></html>' }, 2), /exactly once/);
  assert.throws(
    () => prepareFit({ alternateTemplate: `a${DEFAULT_FIT_SLOT}b${DEFAULT_FIT_SLOT}` }, 2),
    /exactly once/
  );
  assert.throws(() => prepareFit({ alternateTemplate: '   ' }, 2), /non-empty HTML string/);
  assert.throws(() => prepareFit({ alternateTemplate: '<html></html>', slot: '' }, 2), /non-empty slot marker/);

  const ok = prepareFit({ alternateTemplate: `<html><body>${DEFAULT_FIT_SLOT}</body></html>` }, 2);
  assert.equal(ok.template, '<html><body><main></main></body></html>');
  const custom = prepareFit({ alternateTemplate: '<html><body>[[content]]</body></html>', slot: '[[content]]' }, 1);
  assert.equal(custom.template, '<html><body><main></main></body></html>');
});

test('buildCandidates: explicit order, bounded length, nothing below the floor', () => {
  const flow = buildCandidates({ initialLayout: 'flow' });
  assert.equal(flow.length, FIT_LADDER.length);
  assert.equal(flow[0].strategy, 'none');
  assert.equal(flow[0].scale, 1);
  assert.deepEqual(flow.slice(1).map((c) => c.scale), FIT_LADDER.slice(1));
  assert.ok(flow.slice(1).every((c) => c.strategy === 'shrink'));

  const reflow = buildCandidates({ initialLayout: 'section' });
  assert.equal(reflow.length, FIT_LADDER.length);
  assert.ok(reflow.every((c) => c.strategy === 'reflow' && c.layout === 'flow'));
  assert.deepEqual(reflow.map((c) => c.scale), FIT_LADDER);

  const withAlt = buildCandidates({ initialLayout: 'flow', hasAlternate: true });
  assert.equal(withAlt[withAlt.length - 1].strategy, 'alternate-template');
  assert.equal(withAlt[withAlt.length - 1].template, 'alternate');
  assert.equal(withAlt[withAlt.length - 1].scale, 1);
  assert.ok(withAlt.length <= MAX_FIT_ATTEMPTS);
  for (const c of [...flow, ...reflow, ...withAlt]) {
    assert.ok(c.scale >= FIT_FLOOR && c.scale <= 1);
  }
});

test('pickBestAttempt: fewest pages wins, ties keep plan order', () => {
  assert.equal(pickBestAttempt([]), -1);
  assert.equal(pickBestAttempt([{ pages: 3 }, { pages: 2 }, { pages: 2 }]), 1);
  assert.equal(pickBestAttempt([{ pages: 2 }, { pages: 3 }]), 0);
});

test('overflowReasons: section and flow reasons name the section and the budget', () => {
  const sections = [
    { id: 'one', title: 'One' },
    { id: 'two', title: 'Two' },
    { id: 'three', title: 'Three' },
  ];
  const section = overflowReasons({ layout: 'section', sections, maxPages: 2, tocPages: 1 });
  assert.equal(section.length, 2);
  assert.deepEqual(section.map((r) => r.sectionId), ['two', 'three']);
  assert.equal(section[0].page, 3);
  assert.equal(section[0].reason, 'one-page-per-section');
  assert.match(section[0].detail, /2-page budget/);
  assert.equal(section[0].floorReached, false);

  const analysis = { pages: [{}, {}, {}, {}] };
  const flow = overflowReasons({
    layout: 'flow',
    sections,
    maxPages: 2,
    floorReached: true,
    analysis,
    mapped: [1, 2, null],
  });
  assert.equal(flow.length, 2);
  assert.equal(flow[0].sectionId, 'two');
  assert.equal(flow[0].reason, 'spans-past-budget');
  assert.equal(flow[0].page, 2);
  assert.equal(flow[0].endPage, 4);
  assert.equal(flow[1].sectionId, 'three');
  assert.equal(flow[1].reason, 'spans-past-budget');
  assert.match(flow[1].detail, /readable shrink floor reached/);
  assert.match(flow[1].detail, /heading not located/);
  assert.ok(flow.every((r) => r.floorReached === true));

  const after = overflowReasons({
    layout: 'flow',
    sections,
    maxPages: 2,
    floorReached: false,
    analysis: { pages: [{}, {}, {}, {}, {}] },
    mapped: [1, 3, 4],
  });
  assert.equal(after.length, 2);
  assert.equal(after[0].sectionId, 'two');
  assert.equal(after[0].reason, 'starts-after-budget');
  assert.equal(after[0].page, 3);
});

test('buildFitRecord: records chosen strategy, attempts, skipped, and floor state', () => {
  const attempts = [
    { strategy: 'reflow', scale: 1, layout: 'flow', pages: 3, fits: false },
    { strategy: 'reflow', scale: 0.98, layout: 'flow', pages: 2, fits: true },
  ];
  const plan = buildFitRecord({
    budget: 2,
    initialLayout: 'section',
    attempts,
    chosen: attempts[1],
    skipped: [{ strategy: 'alternate-template', reason: 'not supplied' }],
    overflow: [],
  });
  assert.equal(plan.budget, 2);
  assert.equal(plan.initialLayout, 'section');
  assert.equal(plan.floor, FIT_FLOOR);
  assert.deepEqual(plan.ladder, [...FIT_LADDER]);
  assert.equal(plan.stopped, 'fits');
  assert.equal(plan.floorReached, false);
  assert.deepEqual(plan.chosen, {
    strategy: 'reflow',
    scale: 0.98,
    layout: 'flow',
    pages: 2,
    fits: true,
  });
  assert.equal(plan.attempts.length, 2);
  assert.equal(plan.skipped[0].strategy, 'alternate-template');

  const exhausted = buildFitRecord({
    budget: 1,
    initialLayout: 'flow',
    attempts: [
      { strategy: 'none', scale: 1, layout: 'flow', pages: 3, fits: false },
      { strategy: 'shrink', scale: 0.9, layout: 'flow', pages: 2, fits: false },
    ],
    chosen: { strategy: 'shrink', scale: 0.9, layout: 'flow', pages: 2, fits: false },
    overflow: [{ sectionId: 'a', reason: 'spans-past-budget', floorReached: true }],
  });
  assert.equal(exhausted.stopped, 'exhausted');
  assert.equal(exhausted.floorReached, true);
  assert.equal(exhausted.chosen.fits, false);
});

test('report: fitPlan serializes under the stable report shape', () => {
  const fitPlan = {
    budget: 2,
    initialLayout: 'flow',
    floor: 0.9,
    ladder: [...FIT_LADDER],
    maxAttempts: MAX_FIT_ATTEMPTS,
    stopped: 'fits',
    floorReached: false,
    chosen: { strategy: 'shrink', scale: 0.96, layout: 'flow', pages: 2, fits: true },
    attempts: [],
    skipped: [],
    overflow: [],
  };
  assert.deepEqual(buildJsonReport({ fitPlan }, { input: 'x.html' }).fitPlan, fitPlan);
  assert.equal(buildJsonReport({}, { input: 'x.html' }).fitPlan, null);
});

test('receipt and proof sheet record the chosen fit strategy and scale', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-fit-receipt-'));
  try {
    const doc = await PDFDocument.create();
    const page = doc.addPage([595.28, 841.89]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    page.drawText('fit fixture', { x: 40, y: 780, size: 12, font });
    const master = path.join(dir, 'doc.pdf');
    const bytes = await doc.save();
    fs.writeFileSync(master, bytes);

    const fitPlan = buildFitRecord({
      budget: 2,
      initialLayout: 'section',
      attempts: [
        { strategy: 'reflow', scale: 1, layout: 'flow', pages: 3, fits: false },
        { strategy: 'reflow', scale: 0.96, layout: 'flow', pages: 2, fits: true },
      ],
      chosen: { strategy: 'reflow', scale: 0.96, layout: 'flow', pages: 2, fits: true },
      overflow: [],
    });
    const verification = applyPageBudget({
      mode: 'flow',
      ok: true,
      pages: 2,
      pagesOk: true,
      blankPages: [],
      clippedPages: [],
      overflowPx: 0,
    }, 2);
    const result = {
      master,
      email: null,
      contentHash: '0123456789abcdef',
      profile: 'web',
      layout: 'flow',
      detection: { sections: [{ id: 'a' }] },
      pages: [{ index: 1, fillRatio: 0.9 }, { index: 2, fillRatio: 0.9 }],
      quality: {
        pages: 2,
        targetFill: 0.7,
        meanFill: 0.9,
        minFill: 0.8,
        underfilledPages: [],
        strandedHeadings: [],
        splitKeepTogether: [],
        shrunkPages: [],
      },
      audit: { brokenImages: [], sourceBrokenImages: [], blockedRequests: [] },
      blockedRequests: 0,
      fitPlan,
      verification,
    };
    const receipt = buildReceipt(result, { input: 'doc.html' });
    assert.deepEqual(receipt.fitPlan, fitPlan);
    const fitCheck = receipt.checks.find((c) => c.id === 'fit-plan');
    assert.ok(fitCheck, 'fit-plan check present');
    assert.equal(fitCheck.ok, true);
    assert.match(fitCheck.detail, /strategy reflow, scale 0\.96, 2 page\(s\), budget 2/);

    const a = await buildProofSheetPdf(receipt);
    const b = await buildProofSheetPdf(receipt);
    assert.equal(Buffer.compare(Buffer.from(a), Buffer.from(b)), 0, 'proof sheet stays deterministic');
    const proofPath = path.join(dir, 'proof.pdf');
    fs.writeFileSync(proofPath, a);
    const text = (await extractPages(proofPath)).join(' ').replace(/\s+/g, ' ');
    assert.ok(/fit\s*plan/i.test(text), 'proof sheet names the fit plan check');
    assert.ok(/re\s*flow/i.test(text), 'proof sheet records the strategy');
    assert.ok(/0\.9\s*6/.test(text), 'proof sheet records the scale');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('convert: malformed fit options fail before launching a browser', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-fit-validation-'));
  try {
    const input = path.join(dir, 'doc.html');
    fs.writeFileSync(input, '<main><section><p>x</p></section></main>');
    const out = path.join(dir, 'out.pdf');
    await assert.rejects(
      () => convert(input, { out, fit: { alternateTemplate: '<html>no slot</html>' } }),
      /fit options require maxPages/
    );
    await assert.rejects(
      () => convert(input, { out, maxPages: 1, fit: { alternateTemplate: '<html>no slot</html>' } }),
      /exactly once/
    );
    await assert.rejects(
      () => convert(input, { out, maxPages: 1, fit: { alternateTemplate: '' } }),
      /non-empty HTML string/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ----------------------------------------------------- browser-backed */

const skip = findChromium() ? false : 'Chromium not available';

function shortSections(n = 4) {
  const sections = Array.from({ length: n }, (_, i) =>
    `<section class="page-section"><h1>Section ${i + 1}</h1>` +
    Array.from({ length: 3 }, (_, j) => `<p>Paragraph ${j + 1} of section ${i + 1}.</p>`).join('') +
    '</section>'
  ).join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Fit fixture</title>` +
    `<style>.page-section{padding:8px}</style></head><body><main>${sections}</main></body></html>`;
}

test('fit: an over-budget section document reflows to flow and reports reflow', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-fit-reflow-'));
  try {
    const src = path.join(dir, 'doc.html');
    fs.writeFileSync(src, shortSections(3));
    const r = await convert(src, { out: path.join(dir, 'doc.pdf'), maxPages: 2 });
    assert.equal(r.layout, 'flow');
    assert.equal(r.fitPlan.initialLayout, 'section');
    assert.equal(r.fitPlan.stopped, 'fits');
    assert.equal(r.fitPlan.chosen.strategy, 'reflow');
    assert.equal(r.fitPlan.chosen.scale, 1);
    assert.equal(r.fitPlan.chosen.layout, 'flow');
    assert.ok(r.fitPlan.chosen.pages <= 2);
    assert.equal(r.fitPlan.chosen.fits, true);
    assert.equal(r.fitPlan.attempts.length, 1);
    assert.equal(r.fitPlan.attempts[0].strategy, 'reflow');
    assert.deepEqual(r.fitPlan.overflow, []);
    assert.equal(r.verification.ok, true);
    assert.equal(r.verification.pageBudget.ok, true);
    assert.equal(r.verification.pageBudget.max, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fit: flow mode shrinks down the bounded ladder and never below the floor', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-fit-shrink-'));
  try {
    const src = path.join(dir, 'doc.html');
    const blocks = Array.from({ length: 11 }, (_, i) =>
      `<figure style="height:100px;margin:0;padding:0">Block ${i + 1}</figure>`
    ).join('');
    fs.writeFileSync(src, `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Shrink fixture</title></head><body><main>${blocks}</main></body></html>`);
    const r = await convert(src, { out: path.join(dir, 'doc.pdf'), flow: true, maxPages: 1 });
    assert.equal(r.layout, 'flow');
    assert.equal(r.fitPlan.initialLayout, 'flow');
    assert.equal(r.fitPlan.chosen.strategy, 'shrink');
    assert.ok(r.fitPlan.chosen.scale < 1 && r.fitPlan.chosen.scale >= FIT_FLOOR);
    assert.equal(r.fitPlan.chosen.fits, true);
    assert.equal(r.fitPlan.chosen.pages, 1);
    assert.ok(r.fitPlan.attempts.length > 1, 'baseline was tried before shrinking');
    assert.equal(r.fitPlan.attempts[0].strategy, 'none');
    assert.ok(r.fitPlan.attempts.every((a) => a.scale >= FIT_FLOOR));
    assert.equal(r.verification.ok, true);
    assert.equal(r.verification.pageBudget.ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fit: an impossible budget exhausts the plan and lists per-section overflow reasons', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-fit-exhausted-'));
  try {
    const src = path.join(dir, 'doc.html');
    const paragraphs = Array.from({ length: 140 }, (_, i) => `<p>Line ${i + 1} of overflowing content.</p>`).join('');
    fs.writeFileSync(src, `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Long fixture</title></head><body><main><section class="page-section"><h1>Long</h1>${paragraphs}</section></main></body></html>`);
    const r = await convert(src, { out: path.join(dir, 'doc.pdf'), flow: true, maxPages: 1 });
    assert.equal(r.layout, 'flow');
    assert.equal(r.fitPlan.stopped, 'exhausted');
    assert.equal(r.fitPlan.chosen.fits, false);
    assert.equal(r.fitPlan.floorReached, true);
    assert.equal(r.fitPlan.attempts.length, FIT_LADDER.length);
    assert.deepEqual(r.fitPlan.attempts.map((a) => a.scale), [...FIT_LADDER]);
    assert.ok(r.fitPlan.attempts.every((a) => a.scale >= FIT_FLOOR));
    assert.equal(r.verification.pageBudget.ok, false);
    assert.equal(r.verification.ok, false);
    assert.ok(r.fitPlan.overflow.length >= 1, 'overflow reasons are listed');
    for (const reason of r.fitPlan.overflow) {
      assert.equal(typeof reason.reason, 'string');
      assert.equal(typeof reason.detail, 'string');
      assert.equal(typeof reason.page, 'number');
      assert.equal(typeof reason.pages, 'number');
    }
    assert.ok(r.fitPlan.overflow.some((reason) => /floor/.test(reason.detail)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fit: a supplied alternate template with a slot is the last-resort candidate', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-fit-alt-template-'));
  try {
    const src = path.join(dir, 'doc.html');
    const section = (n) =>
      `<section class="page-section"><h1>Section ${n}</h1>` +
      Array.from({ length: 40 }, (_, i) => `<p>Filler paragraph ${i + 1} in section ${n}.</p>`).join('') +
      '</section>';
    fs.writeFileSync(src, `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Alternate</title></head><body><main>${section(1)}${section(2)}</main></body></html>`);
    const alternateTemplate =
      '<!DOCTYPE html><html><head><meta charset="utf-8"><style>' +
      'html,body{margin:0;padding:0}main{max-width:900px;margin:0 auto;font-size:4px;line-height:1.1}' +
      'p{margin:0}h1{font-size:6px;margin:0}' +
      `</style></head><body>${DEFAULT_FIT_SLOT}</body></html>`;
    const r = await convert(src, {
      out: path.join(dir, 'doc.pdf'),
      maxPages: 1,
      fit: { alternateTemplate },
    });
    assert.equal(r.layout, 'flow');
    assert.equal(r.fitPlan.stopped, 'fits');
    assert.equal(r.fitPlan.chosen.strategy, 'alternate-template');
    assert.equal(r.fitPlan.chosen.scale, 1);
    assert.equal(r.fitPlan.chosen.pages, 1);
    assert.equal(r.fitPlan.attempts.length, MAX_FIT_ATTEMPTS);
    assert.equal(r.fitPlan.attempts[r.fitPlan.attempts.length - 1].strategy, 'alternate-template');
    assert.ok(r.fitPlan.attempts.slice(0, -1).every((a) => a.strategy === 'reflow' && a.fits === false));
    assert.equal(r.verification.ok, true);
    const pages = await extractPages(r.master);
    assert.equal(pages.length, 1);
    assert.match(pages[0], /Filler\s+paragraph\s+40/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fit: email variant skips reflow and reports why, failing the budget honestly', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-fit-email-'));
  try {
    const src = path.join(dir, 'doc.html');
    fs.writeFileSync(src, shortSections(4));
    const r = await convert(src, { out: path.join(dir, 'doc.pdf'), email: true, maxPages: 2 });
    assert.equal(r.layout, 'section');
    assert.equal(r.fitPlan.initialLayout, 'section');
    assert.equal(r.fitPlan.chosen.strategy, 'none');
    assert.equal(r.fitPlan.chosen.fits, false);
    assert.equal(r.fitPlan.stopped, 'exhausted');
    assert.ok(r.fitPlan.skipped.some((s) => s.strategy === 'reflow' && /email variant/.test(s.reason)));
    assert.equal(r.fitPlan.overflow.length, 2);
    assert.ok(r.fitPlan.overflow.every((o) => o.reason === 'one-page-per-section'));
    assert.equal(r.verification.pageBudget.ok, false);
    assert.equal(r.verification.ok, false);
    assert.ok(r.email, 'email variant still produced');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
