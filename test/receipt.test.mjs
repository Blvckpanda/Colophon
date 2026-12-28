/**
 * receipt.test.mjs — deterministic render receipts, proof sheets and page
 * budgets. Pure Node/pdf-lib: no Chromium, no network.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { buildReceipt, writeReceipt, buildProofSheetPdf, sha256Hex } from '../src/receipt.js';
import { applyPageBudget, extractPages } from '../src/verify.js';
import { applyProfile } from '../src/profiles.js';
import { VERSION, PRODUCT_NAME } from '../src/brand.js';

async function fakePdf(dir) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('receipt fixture', { x: 40, y: 780, size: 12, font });
  const bytes = await doc.save();
  const master = path.join(dir, 'doc.pdf');
  fs.writeFileSync(master, bytes);
  return { master, bytes };
}

function fakeResult(master, overrides = {}) {
  return {
    master,
    email: null,
    contentHash: '0123456789abcdef',
    profile: 'web',
    layout: 'section',
    detection: { sections: [{ id: 'a' }] },
    pages: [{ index: 1, fillRatio: 0.9 }],
    quality: {
      pages: 1,
      targetFill: 0.7,
      meanFill: 0.9,
      minFill: 0.9,
      underfilledPages: [],
      strandedHeadings: [],
      splitKeepTogether: [],
      shrunkPages: [],
    },
    audit: { brokenImages: [], sourceBrokenImages: [], blockedRequests: [] },
    blockedRequests: 0,
    verification: {
      ok: true,
      outputs: [
        { file: master, pages: 1, expected: 1, pagesOk: true, probeOk: null, sizeBytes: fs.statSync(master).size },
      ],
    },
    ...overrides,
  };
}

test('sha256Hex: hashes bytes and strings as lowercase hex', () => {
  assert.equal(sha256Hex('abc'), crypto.createHash('sha256').update('abc').digest('hex'));
  assert.equal(sha256Hex(Buffer.from('abc')), sha256Hex('abc'));
});

test('buildReceipt: stable identity, hashes, checks and fixed epoch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-receipt-'));
  try {
    const { master, bytes } = await fakePdf(dir);
    const result = fakeResult(master, {
      profile: 'archive',
      layout: 'flow',
      pdfa: { applied: true, part: '2', conformance: 'B', profile: 'sRGB' },
      verification: {
        mode: 'flow',
        ok: true,
        pages: 1,
        pagesOk: true,
        blankPages: [],
        clippedPages: [],
        overflowPx: 0,
        probeOk: null,
        keepTogether: { measured: false, blocks: null },
        sizeBytes: bytes.length,
      },
    });
    const r = buildReceipt(result, { input: 'doc.html' });
    assert.equal(r.schemaVersion, '1.0');
    assert.match(r.receiptId, /^rcpt_[0-9a-f]{24}$/);
    assert.equal(r.status, 'passed');
    assert.equal(r.product.name, PRODUCT_NAME);
    assert.equal(r.product.version, VERSION);
    assert.equal(r.output.sha256, sha256Hex(bytes));
    assert.equal(r.output.bytes, bytes.length);
    assert.equal(r.output.pages, 1);
    assert.equal(r.input.label, 'doc.html');
    assert.equal(r.input.contentHash, '0123456789abcdef');
    assert.equal(r.profile, 'archive');
    assert.equal(r.standards.pdfa.part, '2');
    assert.equal(r.renderedAt, '2000-01-01T00:00:00.000Z');
    assert.equal(r.deterministic.epoch, '2000-01-01T00:00:00.000Z');
    assert.ok(r.checks.some((c) => c.id === 'verification' && c.ok === true));
    assert.ok(r.checks.some((c) => c.id === 'pdfa' && c.ok === true));
    assert.deepEqual(r.warnings, []);

    // Same result + same label -> identical receipt id and JSON.
    assert.deepEqual(buildReceipt(result, { input: 'doc.html' }), r);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildReceipt: a failed check fails the receipt and is named', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-receipt-fail-'));
  try {
    const { master } = await fakePdf(dir);
    const verification = applyPageBudget({
      mode: 'flow',
      ok: true,
      pages: 3,
      pagesOk: true,
      blankPages: [],
      clippedPages: [],
      overflowPx: 0,
    }, 2);
    assert.equal(verification.ok, false);
    assert.deepEqual(verification.pageBudget, { max: 2, pages: 3, ok: false });

    const r = buildReceipt(fakeResult(master, {
      layout: 'flow',
      verification,
      blockedRequests: 2,
    }), { input: 'statement.html' });
    assert.equal(r.status, 'failed');
    assert.equal(r.pageBudget.ok, false);
    assert.ok(r.checks.some((c) => c.id === 'page-budget' && c.ok === false));
    const selfCheck = r.checks.find((c) => c.id === 'verification');
    assert.match(selfCheck.detail, /page budget exceeded/);
    assert.doesNotMatch(selfCheck.detail, /all checks passed/);
    assert.ok(r.warnings.some((w) => w.code === 'blocked-request' && w.count === 2));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('applyPageBudget: section mode checks the largest output; no budget is a no-op', () => {
  const section = {
    ok: true,
    outputs: [
      { file: 'a.pdf', pages: 2, expected: 2, pagesOk: true },
      { file: 'a-email.pdf', pages: 2, expected: 2, pagesOk: true },
    ],
  };
  assert.equal(applyPageBudget(section, undefined), section);
  assert.deepEqual(applyPageBudget(section, 2).pageBudget, { max: 2, pages: 2, ok: true });
  assert.equal(applyPageBudget(section, 2).ok, true);
  assert.deepEqual(applyPageBudget(section, 1).pageBudget, { max: 1, pages: 2, ok: false });
  assert.equal(applyPageBudget(section, 1).ok, false);
});

test('writeReceipt: writes JSON, creates parent directories, round-trips', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-receipt-write-'));
  try {
    const { master } = await fakePdf(dir);
    const out = path.join(dir, 'nested', 'doc.receipt.json');
    const { path: written, receipt } = writeReceipt(fakeResult(master), { input: 'doc.html' }, out);
    assert.equal(written, path.resolve(out));
    assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), receipt);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('proof sheet: one deterministic A4 PDF carrying Colophon metadata', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-proof-'));
  try {
    const { master } = await fakePdf(dir);
    const receipt = buildReceipt(fakeResult(master, { profile: 'document' }), { input: 'doc.html' });
    const a = await buildProofSheetPdf(receipt);
    const b = await buildProofSheetPdf(receipt);
    assert.equal(Buffer.compare(Buffer.from(a), Buffer.from(b)), 0, 'same receipt -> byte-identical proof sheet');

    const doc = await PDFDocument.load(a, { updateMetadata: false });
    assert.equal(doc.getPageCount(), 1);
    const { width, height } = doc.getPage(0).getSize();
    assert.ok(Math.abs(width - 595.28) < 0.01 && Math.abs(height - 841.89) < 0.01);
    assert.equal(doc.getTitle(), 'Colophon proof sheet');
    assert.ok(doc.getProducer().startsWith('colophon '));
    assert.equal(doc.getCreationDate().toISOString(), '2000-01-01T00:00:00.000Z');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('proof sheet: a wrapped long label is not falsely marked truncated', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-proof-wrap-'));
  try {
    const { master } = await fakePdf(dir);
    const label = 'a'.repeat(82) + '.html';
    const receipt = buildReceipt(fakeResult(master), { input: label });
    const bytes = await buildProofSheetPdf(receipt);
    const proof = path.join(dir, 'proof.pdf');
    fs.writeFileSync(proof, bytes);
    const text = (await extractPages(proof)).join(' ');
    assert.equal(text.includes('...'), false, 'complete wrapped label must not gain an ellipsis');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('proof sheet: handles a failed receipt and non-ASCII input labels safely', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-proof-fail-'));
  try {
    const { master } = await fakePdf(dir);
    const receipt = buildReceipt(fakeResult(master, {
      verification: { mode: 'flow', ok: false, pages: 0, blankPages: [1], clippedPages: [], overflowPx: 2 },
      a11y: {
        lang: null,
        missingAltCount: 2,
        missingAlt: [{ src: 'a.png' }, { src: 'b.png' }],
        unlabeledCount: 0,
        contrastFails: [],
        headings: [],
        genericLinks: [],
        headerlessTables: [],
      },
    }), { input: 'こんにちは — résumé.html' });
    const bytes = await buildProofSheetPdf(receipt);
    const doc = await PDFDocument.load(bytes);
    assert.equal(doc.getPageCount(), 1);
    assert.ok(bytes.length > 1000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('profiles + receipt: the profile is recorded on the receipt', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-profile-receipt-'));
  try {
    const { master } = await fakePdf(dir);
    const opts = applyProfile('accessible', {});
    const receipt = buildReceipt(fakeResult(master, {
      profile: opts.profile,
      layout: 'flow',
      tagged: { applied: true, lang: 'en' },
      verification: { mode: 'flow', ok: true, pages: 1, blankPages: [], clippedPages: [], overflowPx: 0 },
    }), { input: 'doc.html' });
    assert.equal(receipt.profile, 'accessible');
    assert.ok(receipt.checks.some((c) => c.id === 'tagged' && c.ok === true));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
