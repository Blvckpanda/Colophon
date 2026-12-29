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
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { buildReceipt, writeReceipt, verifyReceipt, buildProofSheetPdf, sha256Hex } from '../src/receipt.js';
import { applyPageBudget, extractPages } from '../src/verify.js';
import { applyProfile } from '../src/profiles.js';
import { VERSION, PRODUCT_NAME } from '../src/brand.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'bin', 'colophon.js');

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

test('receipt and proof sheet record the resolved running header', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-receipt-header-'));
  try {
    const { master } = await fakePdf(dir);
    const result = fakeResult(master, {
      layout: 'flow',
      profile: 'document',
      pageHeader: 'RUNNING HEAD {page} / {pages} Annual Report',
      pageHeaderSkipFirst: true,
      verification: {
        mode: 'flow',
        ok: true,
        pages: 1,
        pagesOk: true,
        blankPages: [],
        clippedPages: [],
        overflowPx: 0,
      },
    });
    const receipt = buildReceipt(result, { input: 'doc.html' });
    assert.equal(receipt.pageHeader, 'RUNNING HEAD {page} / {pages} Annual Report');
    assert.equal(receipt.pageHeaderSkipFirst, true);
    assert.ok(receipt.checks.some((c) => c.id === 'page-header' && c.ok === true));
    const bytes = await buildProofSheetPdf(receipt);
    const proof = path.join(dir, 'proof.pdf');
    fs.writeFileSync(proof, bytes);
    const text = (await extractPages(proof)).join(' ').replace(/\s+/g, ' ');
    assert.match(text, /RUNNING\s+HEAD/i);
    assert.match(text, /Annual\s+Report/i);
    assert.match(text, /first\s+page\s+skipped/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('receipt and proof sheet record the resolved running footer', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-receipt-footer-'));
  try {
    const { master } = await fakePdf(dir);
    const result = fakeResult(master, {
      layout: 'flow',
      profile: 'document',
      pageFooter: 'RUNNING FOOT {page} / {pages} Annual Report',
      verification: {
        mode: 'flow',
        ok: true,
        pages: 1,
        pagesOk: true,
        blankPages: [],
        clippedPages: [],
        overflowPx: 0,
      },
    });
    const receipt = buildReceipt(result, { input: 'doc.html' });
    assert.equal(receipt.pageFooter, 'RUNNING FOOT {page} / {pages} Annual Report');
    assert.ok(receipt.checks.some((c) => c.id === 'page-footer' && c.ok === true));
    const bytes = await buildProofSheetPdf(receipt);
    const proof = path.join(dir, 'proof.pdf');
    fs.writeFileSync(proof, bytes);
    const text = (await extractPages(proof)).join(' ').replace(/\s+/g, ' ');
    assert.match(text, /RUNNING\s+FOOTER/i);
    assert.match(text, /Annual\s+Report/i);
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

test('verifyReceipt: matching receipt and PDF pass all checks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-verify-receipt-'));
  try {
    const { master, bytes } = await fakePdf(dir);
    const result = fakeResult(master, {
      profile: 'archive4e',
      layout: 'flow',
      pdfa4: {
        applied: true,
        claim: 'PDF/A-4e',
        profile: 'sRGB',
        part: '4',
        rev: '2020',
        conformance: 'E',
        flavour: '4e',
      },
      standardsValidation: {
        gate: 'fail-closed',
        ok: true,
        validatorOk: true,
        validator: { name: 'veraPDF', version: '1.30.4', rawVersion: 'veraPDF 1.30.4' },
        claims: [
          {
            claim: 'PDF/A-4e',
            flavour: '4e',
            ok: true,
            compliant: true,
            profileName: null,
            statement: 'PDF file is compliant.',
            counts: { passedRules: 1, failedRules: 0, passedChecks: 1, failedChecks: 0 },
            findings: [],
            exitCode: 0,
            error: null,
          },
        ],
        findings: [],
        error: null,
        preflight: { ok: true, findings: [] },
        structure: null,
      },
      verification: { mode: 'flow', ok: true, pages: 1, pagesOk: true, blankPages: [], clippedPages: [], overflowPx: 0 },
    });
    const receipt = buildReceipt(result, { input: 'doc.html' });
    const report = verifyReceipt(receipt, bytes);
    assert.equal(report.ok, true, JSON.stringify(report.errors));
    assert.equal(report.receiptId, receipt.receiptId);
    assert.equal(report.expectedReceiptId, receipt.receiptId);
    assert.equal(report.pdfSha256, receipt.output.sha256);
    assert.equal(report.status, 'passed');
    assert.deepEqual(report.errors, []);
    assert.ok(report.checks.every((check) => check.ok === true));
    assert.ok(report.checks.some((check) => check.id === 'pdf-sha256' && check.ok));
    assert.ok(report.checks.some((check) => check.id === 'receipt-id' && check.ok));
    assert.ok(report.checks.some((check) => check.id === 'standards' && check.ok));
    assert.ok(report.checks.some((check) => check.id === 'standards-validation' && check.ok));

    const unverified = buildReceipt(fakeResult(master, { verification: null }), { input: 'doc.html' });
    const unverifiedReport = verifyReceipt(unverified, bytes);
    assert.equal(unverifiedReport.ok, true, JSON.stringify(unverifiedReport.errors));
    assert.equal(unverifiedReport.status, 'unverified');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verifyReceipt: tampered PDF, receipt fields and standards claims fail clearly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-verify-receipt-bad-'));
  try {
    const { master, bytes } = await fakePdf(dir);
    const result = fakeResult(master, {
      profile: 'archive4e',
      layout: 'flow',
      pdfa4: {
        applied: true,
        claim: 'PDF/A-4e',
        profile: 'sRGB',
        part: '4',
        rev: '2020',
        conformance: 'E',
        flavour: '4e',
      },
      standardsValidation: {
        gate: 'fail-closed',
        ok: true,
        validatorOk: true,
        validator: { name: 'veraPDF', version: '1.30.4', rawVersion: 'veraPDF 1.30.4' },
        claims: [{ claim: 'PDF/A-4e', flavour: '4e', ok: true, compliant: true, findings: [] }],
        findings: [],
        error: null,
        preflight: { ok: true, findings: [] },
        structure: null,
      },
      verification: { mode: 'flow', ok: true, pages: 1, pagesOk: true, blankPages: [], clippedPages: [], overflowPx: 0 },
    });
    const receipt = buildReceipt(result, { input: 'doc.html' });
    const clone = () => JSON.parse(JSON.stringify(receipt));

    const tamperedBytes = Buffer.from(bytes);
    tamperedBytes[tamperedBytes.length - 1] ^= 0xff;
    const wrongBytes = verifyReceipt(receipt, tamperedBytes);
    assert.equal(wrongBytes.ok, false);
    assert.match(wrongBytes.errors.join('; '), /SHA-256 mismatch/);
    assert.ok(wrongBytes.checks.some((check) => check.id === 'pdf-sha256' && check.ok === false));
    assert.ok(wrongBytes.checks.some((check) => check.id === 'pdf-bytes' && check.ok === true));

    const extended = Buffer.concat([bytes, Buffer.from('\n% extra\n', 'latin1')]);
    const wrongLength = verifyReceipt(receipt, extended);
    assert.equal(wrongLength.ok, false);
    assert.match(wrongLength.errors.join('; '), /byte count mismatch/);

    const badStatus = clone();
    badStatus.status = 'bogus';
    const statusReport = verifyReceipt(badStatus, bytes);
    assert.equal(statusReport.ok, false);
    assert.match(statusReport.errors.join('; '), /status/);

    const badSchema = clone();
    badSchema.schemaVersion = '9.9';
    const schemaReport = verifyReceipt(badSchema, bytes);
    assert.equal(schemaReport.ok, false);
    assert.match(schemaReport.errors.join('; '), /schemaVersion/);

    const badId = clone();
    badId.receiptId = 'rcpt_' + '0'.repeat(24);
    const idReport = verifyReceipt(badId, bytes);
    assert.equal(idReport.ok, false);
    assert.match(idReport.errors.join('; '), /receiptId mismatch/);

    const badClaim = clone();
    badClaim.standards.pdfa4.conformance = 'F';
    const claimReport = verifyReceipt(badClaim, bytes);
    assert.equal(claimReport.ok, false);
    assert.match(claimReport.errors.join('; '), /standards\.pdfa4\.conformance/);

    const badValidationClaim = clone();
    badValidationClaim.standardsValidation.claims[0].claim = 'PDF/A-4f';
    const validationReport = verifyReceipt(badValidationClaim, bytes);
    assert.equal(validationReport.ok, false);
    assert.match(validationReport.errors.join('; '), /missing PDF\/A-4e/);

    const badCheck = clone();
    badCheck.checks.push({ id: 'post-check', ok: false, detail: 'failed after build' });
    const checkReport = verifyReceipt(badCheck, bytes);
    assert.equal(checkReport.ok, false);
    assert.match(checkReport.errors.join('; '), /check\(s\) failed/);

    const strippedGate = clone();
    strippedGate.standardsValidation = null;
    const strippedReport = verifyReceipt(strippedGate, bytes);
    assert.equal(strippedReport.ok, false);
    assert.match(strippedReport.errors.join('; '), /standardsValidation is missing/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verifyReceipt: malformed receipts return a structured failure, not a throw', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-verify-receipt-malformed-'));
  try {
    const { bytes } = await fakePdf(dir);
    const notObject = verifyReceipt(null, bytes);
    assert.equal(notObject.ok, false);
    assert.equal(notObject.status, null);
    assert.match(notObject.errors.join('; '), /receipt must be a JSON object/);
    assert.equal(notObject.pdfSha256, sha256Hex(bytes));

    const empty = verifyReceipt({}, bytes);
    assert.equal(empty.ok, false);
    assert.ok(empty.errors.length > 0);
    assert.ok(empty.checks.some((check) => check.id === 'schema' && check.ok === false));
    assert.ok(empty.checks.some((check) => check.id === 'receipt-id' && check.ok === false));

    const noPdf = verifyReceipt({}, null);
    assert.equal(noPdf.ok, false);
    assert.match(noPdf.errors.join('; '), /PDF bytes are required/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI verify-receipt: matching, tampered, malformed and missing files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-cli-verify-receipt-'));
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8' });
  try {
    const { master, bytes } = await fakePdf(dir);
    const baseResult = fakeResult(master, {
      layout: 'flow',
      verification: { mode: 'flow', ok: true, pages: 1, pagesOk: true, blankPages: [], clippedPages: [], overflowPx: 0 },
    });
    const receipt = buildReceipt(baseResult, { input: 'doc.html' });
    const receiptPath = path.join(dir, 'doc.receipt.json');
    writeReceipt(baseResult, { input: 'doc.html' }, receiptPath);

    const ok = run(['verify-receipt', receiptPath, '--pdf', master]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stderr, /colophon verify-receipt: verified doc\.receipt\.json against doc\.pdf/);
    assert.match(ok.stderr, new RegExp(`receiptId ${receipt.receiptId}`));
    assert.match(ok.stderr, /status passed/);

    const tamperedPath = path.join(dir, 'tampered.pdf');
    const tampered = Buffer.from(bytes);
    tampered[tampered.length - 1] ^= 0xff;
    fs.writeFileSync(tamperedPath, tampered);
    const tamperedRun = run(['verify-receipt', receiptPath, '--pdf', tamperedPath]);
    assert.equal(tamperedRun.status, 1);
    assert.match(tamperedRun.stderr, /PDF SHA-256 mismatch/);
    assert.match(tamperedRun.stderr, /receipt verification failed/);

    const malformedPath = path.join(dir, 'malformed.receipt.json');
    fs.writeFileSync(malformedPath, '{not valid json');
    const malformedRun = run(['verify-receipt', malformedPath, '--pdf', master]);
    assert.equal(malformedRun.status, 1);
    assert.match(malformedRun.stderr, /invalid receipt JSON/);

    const shapePath = path.join(dir, 'shape.receipt.json');
    fs.writeFileSync(shapePath, '{}');
    const shapeRun = run(['verify-receipt', shapePath, '--pdf', master]);
    assert.equal(shapeRun.status, 1);
    assert.match(shapeRun.stderr, /unsupported schemaVersion|receipt shape/);

    const missingReceipt = run(['verify-receipt', path.join(dir, 'missing.json'), '--pdf', master]);
    assert.equal(missingReceipt.status, 2);
    assert.match(missingReceipt.stderr, /receipt file not found/);

    const missingPdf = run(['verify-receipt', receiptPath, '--pdf', path.join(dir, 'missing.pdf')]);
    assert.equal(missingPdf.status, 2);
    assert.match(missingPdf.stderr, /PDF file not found/);

    const noPdfFlag = run(['verify-receipt', receiptPath]);
    assert.equal(noPdfFlag.status, 2);
    assert.match(noPdfFlag.stderr, /requires --pdf/);

    const noArg = run(['verify-receipt']);
    assert.equal(noArg.status, 2);
    assert.match(noArg.stderr, /needs one receipt JSON file/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
