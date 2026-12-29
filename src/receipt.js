/**
 * receipt.js — the verifiable output record (`--receipt`) and the one-page
 * human-readable proof sheet (`--proof`).
 *
 * A PDF alone answers "what did I get?" A receipt answers the questions a
 * release gate, an auditor, or a frustrated developer actually asks:
 *
 *   - which input and options produced this artifact?
 *   - which checks ran, and which failed?
 *   - what are the exact bytes of the output?
 *   - which layout engine and package version rendered it?
 *   - what was left unverified or warned about?
 *
 * The receipt is deterministic by default: its timestamp is Colophon's fixed
 * metadata epoch, never wall-clock time, so the same run produces the same
 * JSON and the same proof sheet. A caller that needs a wall-clock record can
 * pass `meta.renderedAt` explicitly and accept that the receipt is no longer
 * byte-reproducible.
 *
 * The proof sheet is a separate PDF, never appended to the artifact: it must
 * not disturb page budgets, printed output, conformance claims, or the
 * document's own design. It is a colophon in the publishing sense — the note
 * that records how the work was made.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import {
  PRODUCT_NAME,
  PACKAGE_NAME,
  VERSION,
  RECEIPT_SCHEMA_VERSION,
} from './brand.js';
import { FIXED_DATE, PRODUCER } from './finalize.js';
import { a11yFindings } from './a11y.js';

const require = createRequire(import.meta.url);

/** Fixed A4 page for a proof sheet (PDF points). */
export const PROOF_PAGE_SIZE = [595.28, 841.89];

/**
 * @param {string|Uint8Array} value
 * @returns {string} lowercase hex sha-256
 */
export function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function playwrightVersion() {
  try {
    return require('playwright/package.json').version;
  } catch {
    return null;
  }
}

function pageCountOf(result) {
  const imposed = result && result.print && result.print.imposition;
  if (imposed && Number.isFinite(imposed.sheets)) return imposed.sheets;
  const v = result && result.verification;
  if (v && v.mode === 'flow' && Number.isFinite(v.pages)) return v.pages;
  if (v && Array.isArray(v.outputs) && v.outputs.length) {
    const pages = v.outputs.map((o) => Number(o.pages) || 0);
    return Math.max(...pages);
  }
  if (Array.isArray(result && result.pages)) return result.pages.length;
  return 0;
}

function describeVerification(v, standardsValidation) {
  if (!v) return 'verification skipped';
  if (v.mode === 'flow') {
    const issues = [];
    if (v.blankPages && v.blankPages.length) issues.push(`blank page(s): ${v.blankPages.join(', ')}`);
    if (v.clippedPages && v.clippedPages.length) issues.push(`clipped page(s): ${v.clippedPages.join(', ')}`);
    if (v.overflowPx > 0) issues.push(`overflow ${v.overflowPx}px`);
    if (v.probeOk === false) issues.push('probe missing');
    if (v.pageBudget && v.pageBudget.ok === false) {
      issues.push(`page budget exceeded (${v.pageBudget.pages} > ${v.pageBudget.max})`);
    }
    if (standardsValidation && standardsValidation.ok === false) {
      issues.push(`standards validation failed${standardsValidation.error ? `: ${standardsValidation.error}` : ''}`);
    }
    const pageText =
      v.imposition && Number.isFinite(Number(v.imposition.sheets))
        ? `${v.sourcePages ?? v.imposition.sourcePages} source page(s) -> ${v.imposition.sheets} press sheet(s)`
        : `${v.pages} page(s)`;
    return `${pageText}, ${v.ok ? 'all checks passed' : issues.length ? issues.join('; ') : 'failed'}`;
  }
  const outputs = v.outputs || [];
  if (!outputs.length) return v.ok ? 'passed' : 'failed';
  const pages = outputs.map((o) => `${o.pages}/${o.expected}`).join(', ');
  const issues = [];
  if (outputs.some((o) => !o.pagesOk)) issues.push('page count mismatch');
  if (outputs.some((o) => o.probeOk === false)) issues.push('probe missing');
  if (v.pageBudget && v.pageBudget.ok === false) {
    issues.push(`page budget exceeded (${v.pageBudget.pages} > ${v.pageBudget.max})`);
  }
  if (standardsValidation && standardsValidation.ok === false) {
    issues.push(`standards validation failed${standardsValidation.error ? `: ${standardsValidation.error}` : ''}`);
  }
  return `${pages} page(s), ${v.ok ? 'all checks passed' : issues.length ? issues.join('; ') : 'failed'}`;
}

/** Human label for a PDF/A-4 tail: 4, 4f or 4e. */
function pdfa4Kind(info) {
  if (!info) return '4';
  if (info.flavour === '4e' || info.conformance === 'E') return '4e';
  if (info.flavour === '4f' || info.conformance === 'F') return '4f';
  return String(info.part || '4');
}

function describeStandardsValidation(sv) {
  const validator = sv.validator || {};
  const who = validator.version
    ? `${validator.name || 'validator'} ${validator.version}`
    : validator.name || 'validator';
  const claims = Array.isArray(sv.claims) ? sv.claims : [];
  const additional = Array.isArray(sv.additionalValidators) ? sv.additionalValidators : [];
  const describeAdditional = () =>
    additional
      .map((av) => {
        const v = (av && av.validator) || {};
        const name = `${v.name || 'validator'} ${v.version || '?'}`;
        const claim = (av && av.claim) || 'additional claim';
        return `${name}: ${claim} ${av && av.ok === true ? 'valid' : av && av.error ? `failed (${av.error})` : 'failed'}`;
      })
      .join('; ');
  if (sv.ok === true) {
    const passed = claims
      .map((c) => `${c.claim} ${sv.preflightOnly === true ? 'preflight passed' : 'compliant'}`)
      .join(', ') || 'compliant';
    const extra = describeAdditional();
    return `${who}: ${passed}${extra ? `; ${extra}` : ''}`;
  }
  const errors = [];
  if (sv.error) errors.push(sv.error);
  if (sv.preflight && sv.preflight.ok === false) {
    const first = (sv.preflight.findings || []).find((f) => f.severity === 'error');
    if (first) errors.push(first.description);
  }
  const failedRules = claims
    .filter((c) => c.ok !== true)
    .map((c) => `${c.claim}: ${c.error || 'failed'}`)
    .join('; ');
  if (failedRules) errors.push(failedRules);
  const extra = describeAdditional();
  if (extra) errors.push(extra);
  return `${who}: ${errors.length ? errors.join('; ') : 'failed'}`;
}

function countBrokenImages(audit) {
  if (!audit) return 0;
  const seen = new Set();
  for (const list of [audit.brokenImages, audit.sourceBrokenImages]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const key = typeof item === 'string' ? item : item && (item.src || item.url || JSON.stringify(item));
      if (key) seen.add(key);
    }
  }
  return seen.size;
}

/** Section verification lists absolute output paths; receipts record basenames
 * so the same render is reproducible from a different output directory. */
function normalizeVerification(verification) {
  if (!verification) return null;
  if (!Array.isArray(verification.outputs)) return verification;
  return {
    ...verification,
    outputs: verification.outputs.map((o) => ({
      ...o,
      file: typeof o.file === 'string' ? path.basename(o.file) : o.file,
    })),
  };
}

/** Stable bundle provenance for receipts (same shape for capture and replay). */
function receiptBundleInfo(bundle) {
  if (!bundle) return null;
  const m = bundle.matches || {};
  return {
    format: bundle.format || null,
    formatVersion: bundle.formatVersion ?? null,
    bundleHash: bundle.bundleHash || null,
    sourceHtmlSha256: bundle.sourceHtmlSha256 || null,
    expectedPdfSha256: bundle.expected?.pdfSha256 || null,
    engineMatch: bundle.engineMatch !== false,
    ok: bundle.ok === true,
    matches: bundle.matches
      ? { pdf: m.pdf === true, bytes: m.bytes === true, pages: m.pages === true, receipt: m.receipt === true }
      : null,
  };
}

/**
 * Build the machine-readable render receipt from a convert() result.
 * Pure except for reading the finished PDF bytes.
 *
 * @param {object} result convert() result (must include `master`)
 * @param {object} [meta] { input?: string, renderedAt?: string }
 * @returns {object} deterministic JSON-serializable receipt
 */
export function buildReceipt(result, meta = {}) {
  if (!result || !result.master) {
    throw new Error('buildReceipt: a convert() result with a master PDF is required');
  }
  const pdfBytes = fs.readFileSync(result.master);
  const outputHash = sha256Hex(pdfBytes);
  const verification = result.verification || null;
  const receiptVerification = normalizeVerification(verification);
  const pages = pageCountOf(result);
  const contentHash = result.contentHash ?? null;
  const profile = result.profile || 'web';
  const layout = result.layout || null;

  const checks = [];
  checks.push({
    id: 'verification',
    ok: verification ? verification.ok === true : null,
    detail: describeVerification(verification, result.standardsValidation || null),
  });
  const budget = (verification && verification.pageBudget) || result.pageBudget || null;
  if (budget) {
    checks.push({
      id: 'page-budget',
      ok: budget.ok === true,
      detail: `${budget.pages} page(s), budget ${budget.max}`,
    });
  }
  const fitPlan = result.fitPlan ?? null;
  if (fitPlan && fitPlan.chosen) {
    const chosen = fitPlan.chosen;
    checks.push({
      id: 'fit-plan',
      ok: chosen.fits === true,
      detail: `strategy ${chosen.strategy}, scale ${chosen.scale}, ${chosen.pages} page(s), budget ${fitPlan.budget}`,
    });
  }
  if (result.tagged && result.tagged.applied) {
    checks.push({
      id: 'tagged',
      ok: true,
      detail: `tagged output${result.tagged.lang ? `, lang ${result.tagged.lang}` : ', no lang'}`,
    });
  }
  if (result.pdfa && result.pdfa.applied) {
    checks.push({
      id: 'pdfa',
      ok: true,
      detail: `PDF/A-${result.pdfa.part || '2'}${result.pdfa.conformance || 'B'} identified, ${result.pdfa.profile || 'sRGB'} intent`,
    });
  }
  if (result.pdfa4 && result.pdfa4.applied) {
    const label = pdfa4Kind(result.pdfa4);
    checks.push({
      id: 'pdfa4',
      ok: true,
      detail: `PDF/A-${label} identified, ${result.pdfa4.profile || 'sRGB'} intent, rev ${result.pdfa4.rev || '2020'}`,
    });
  }
  if (result.tagged2 && result.tagged2.applied) {
    checks.push({
      id: 'tagged2',
      ok: true,
      detail: `PDF/UA-2 tagged output${result.tagged2.lang ? `, lang ${result.tagged2.lang}` : ', no lang'}`,
    });
  }
  if (result.print && result.print.applied) {
    const pf = result.print.preflight || null;
    checks.push({
      id: 'print',
      ok: pf ? pf.ok !== false : true,
      detail: `${result.print.standard || `PDF/X-${result.print.pdfx || '4'}`}, ${result.print.bleedIn ?? 0}in bleed, ${
        result.print.cropMarks ? 'crop marks' : 'no crop marks'
      }, ${result.print.iccProfile?.name || 'sRGB'} intent${
        result.print.spotColors?.length ? `, ${result.print.spotColors.length} spot color(s)` : ''
      }`,
    });
    if (result.print.imposition) {
      const imp = result.print.imposition;
      const shape =
        imp.mode === 'booklet'
          ? `saddle-stitch booklet: ${imp.sourcePages} page(s) -> ${imp.sheets} press sheet(s) (${imp.foldedSheets} folded sheet(s))`
          : `${imp.columns}x${imp.rows} grid: ${imp.sourcePages} page(s) -> ${imp.sheets} press sheet(s), ${imp.blankSlots} blank slot(s)`;
      checks.push({
        id: 'imposition',
        ok: pf ? pf.ok !== false : true,
        detail: `${shape}, ${imp.gutterIn}in gutter`,
      });
    }
  }
  if (result.einvoice && result.einvoice.applied) {
    const pf = result.einvoice.preflight || null;
    checks.push({
      id: 'einvoice',
      ok: pf ? pf.ok !== false : true,
      detail: `Factur-X ${result.einvoice.xmlConformance || ''} (${result.einvoice.flavour || 'PDF/A-3b'}), embedded ${
        result.einvoice.xmlFileName || 'factur-x.xml'
      }, ${result.einvoice.afRelationship || 'Alternative'} relationship`.replace(/\s+/g, ' '),
    });
  }
  const preflightSummary = result.preflight
    ? result.preflight
    : result.print && result.print.preflight
      ? result.print.preflight
      : result.einvoice && result.einvoice.preflight
        ? result.einvoice.preflight
        : null;
  if (preflightSummary) {
    const findings = Array.isArray(preflightSummary.findings) ? preflightSummary.findings : [];
    const errors = findings.filter((f) => f.severity === 'error');
    const warns = findings.filter((f) => f.severity === 'warning');
    checks.push({
      id: 'preflight',
      ok: preflightSummary.ok === true,
      detail:
        preflightSummary.ok === true
          ? `preflight passed${warns.length ? ` (${warns.length} warning(s))` : ''}`
          : `${errors.length} error(s)${warns.length ? `, ${warns.length} warning(s)` : ''}${
              errors[0] ? `: ${errors[0].description}` : ''
            }`,
    });
  }
  const standardsValidation = result.standardsValidation ?? null;
  if (standardsValidation) {
    checks.push({
      id: 'standards-validation',
      ok: standardsValidation.ok === true,
      detail: describeStandardsValidation(standardsValidation),
    });
  }

  const warnings = [];
  if (result.blockedRequests > 0) {
    warnings.push({
      code: 'blocked-request',
      count: result.blockedRequests,
      message: `${result.blockedRequests} network request(s) refused by the security gate`,
    });
  }
  const broken = countBrokenImages(result.audit);
  if (broken > 0) {
    warnings.push({
      code: 'broken-asset',
      count: broken,
      message: `${broken} image(s) did not load`,
    });
  }
  if (result.toc && result.toc.stable === false) {
    warnings.push({
      code: 'toc-unstable',
      message: 'Contents page numbers did not fully converge',
    });
  }
  if (result.a11y) {
    const findings = a11yFindings(result.a11y);
    if (findings.length) {
      const warn = findings.filter((f) => f.severity === 'warning').length;
      warnings.push({
        code: 'a11y-source',
        count: findings.length,
        message: `${warn} accessibility warning(s) and ${findings.length - warn} note(s) in the source`,
      });
    }
  }
  const q = result.quality;
  if (q) {
    if (Array.isArray(q.underfilledPages) && q.underfilledPages.length) {
      warnings.push({
        code: 'page-underfilled',
        count: q.underfilledPages.length,
        message: `${q.underfilledPages.length} page(s) below the fill target on page(s) ${q.underfilledPages.join(', ')}`,
      });
    }
    if (Array.isArray(q.strandedHeadings) && q.strandedHeadings.length) {
      warnings.push({
        code: 'stranded-heading',
        count: q.strandedHeadings.length,
        message: `${q.strandedHeadings.length} page(s) end on a heading`,
      });
    }
    if (Array.isArray(q.splitKeepTogether) && q.splitKeepTogether.length) {
      warnings.push({
        code: 'split-keep-together',
        count: q.splitKeepTogether.length,
        message: `${q.splitKeepTogether.length} keep-together block(s) split across pages`,
      });
    }
  }
  // Preflight warnings are part of the receipt's warnings list: RGB content
  // left in a print PDF, transparency, unused spot colors and similar.
  if (preflightSummary && Array.isArray(preflightSummary.findings)) {
    for (const f of preflightSummary.findings) {
      if (f && f.severity === 'warning') {
        warnings.push({
          code: f.code || 'preflight-warning',
          count: 1,
          message: f.description || 'preflight warning',
        });
      }
    }
  }

  const status = verification ? (verification.ok === true ? 'passed' : 'failed') : 'unverified';
  const body = {
    schemaVersion: RECEIPT_SCHEMA_VERSION,
    product: {
      name: PRODUCT_NAME,
      product: 'colophon',
      package: PACKAGE_NAME,
      version: VERSION,
    },
    engine: {
      name: 'playwright-chromium',
      playwright: playwrightVersion(),
      chromium: 'managed by playwright',
    },
    status,
    profile,
    layout,
    input: {
      label: meta.input ?? null,
      contentHash,
    },
    output: {
      file: path.basename(result.master),
      sha256: outputHash,
      bytes: pdfBytes.length,
      pages,
    },
    standards: {
      tagged: result.tagged && result.tagged.applied
        ? { applied: true, lang: result.tagged.lang ?? null }
        : null,
      pdfa: result.pdfa && result.pdfa.applied
        ? {
            applied: true,
            part: result.pdfa.part || null,
            conformance: result.pdfa.conformance || null,
            profile: result.pdfa.profile || null,
          }
        : null,
      pdfa4: result.pdfa4 && result.pdfa4.applied
        ? {
            applied: true,
            claim: `PDF/A-${pdfa4Kind(result.pdfa4)}`,
            part: result.pdfa4.part || null,
            rev: result.pdfa4.rev || null,
            conformance: result.pdfa4.conformance || null,
            profile: result.pdfa4.profile || null,
            flavour: result.pdfa4.flavour || null,
          }
        : null,
      tagged2: result.tagged2 && result.tagged2.applied
        ? { applied: true, lang: result.tagged2.lang ?? null }
        : null,
      print: result.print && result.print.applied
        ? {
            applied: true,
            standard: result.print.standard ?? null,
            pdfx: result.print.pdfx ?? null,
            bleedIn: result.print.bleedIn ?? null,
            cropMarks: result.print.cropMarks === true,
            iccProfile: result.print.iccProfile
              ? {
                  name: result.print.iccProfile.name ?? null,
                  channels: result.print.iccProfile.channels ?? null,
                  colorSpace: result.print.iccProfile.colorSpace ?? null,
                }
              : null,
            outputIntent: result.print.outputIntent ?? null,
            spotColors: Array.isArray(result.print.spotColors) ? result.print.spotColors : [],
            pages: result.print.pages ?? null,
            imposition: result.print.imposition ?? null,
          }
        : null,
      einvoice: result.einvoice && result.einvoice.applied
        ? {
            applied: true,
            profile: result.einvoice.profile ?? null,
            flavour: result.einvoice.flavour ?? null,
            part: result.einvoice.part ?? null,
            conformance: result.einvoice.conformance ?? null,
            xmlFileName: result.einvoice.xmlFileName ?? null,
            xmlVersion: result.einvoice.xmlVersion ?? null,
            xmlConformance: result.einvoice.xmlConformance ?? null,
            xmlGuideline: result.einvoice.xmlGuideline ?? null,
            xmlBytes: result.einvoice.xmlBytes ?? null,
            afRelationship: result.einvoice.afRelationship ?? null,
            outputIntent: result.einvoice.outputIntent ?? null,
          }
        : null,
    },
    quality: q
      ? {
          pages: q.pages,
          targetFill: q.targetFill,
          meanFill: q.meanFill,
          minFill: q.minFill,
          underfilledPages: q.underfilledPages?.length ?? 0,
          strandedHeadings: q.strandedHeadings?.length ?? 0,
          splitKeepTogether: q.splitKeepTogether?.length ?? 0,
          shrunkPages: q.shrunkPages?.length ?? 0,
        }
      : null,
    pageBudget: budget,
    fitPlan,
    standardsValidation,
    preflight: preflightSummary,
    bundle: receiptBundleInfo(result.bundle),
    checks,
    warnings,
    verification: receiptVerification,
    deterministic: {
      epoch: FIXED_DATE.toISOString(),
      contentHash,
    },
    renderedAt: meta.renderedAt || FIXED_DATE.toISOString(),
  };
  const receiptId = 'rcpt_' + sha256Hex(JSON.stringify({
    schemaVersion: body.schemaVersion,
    contentHash,
    outputHash,
    pages,
    layout,
    status,
  })).slice(0, 24);
  return { schemaVersion: body.schemaVersion, receiptId, ...body };
}

/**
 * Write a receipt JSON file. Parent directories are created so `--receipt
 * reports/out.json` works like `-o dist/`.
 * @param {object} result convert() result
 * @param {object} [meta] { input?, renderedAt? }
 * @param {string} outPath
 * @returns {{path: string, receipt: object}}
 */
export function writeReceipt(result, meta = {}, outPath) {
  const receipt = buildReceipt(result, meta);
  const file = path.resolve(outPath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(receipt, null, 2) + '\n');
  return { path: file, receipt };
}

/* ------------------------------------------------------------------ proof */

function safeText(value) {
  return String(value == null ? '' : value)
    .replace(/\r?\n/g, ' ')
    .replace(/[^\x20-\x7E]/g, '?')
    .replace(/\s+/g, ' ')
    .trim();
}

function wrapText(text, font, size, maxWidth, maxLines = Infinity) {
  const clean = safeText(text);
  if (!clean) return [];
  const words = clean.split(' ');
  const all = [];
  let line = '';
  const push = (s) => {
    if (s) all.push(s);
  };
  for (let word of words) {
    while (font.widthOfTextAtSize(word, size) > maxWidth) {
      // Break a single overlong token (URL, long identifier) by characters.
      let cut = word.length;
      while (cut > 1 && font.widthOfTextAtSize(word.slice(0, cut), size) > maxWidth) cut--;
      if (line) {
        push(line);
        line = '';
      }
      push(word.slice(0, cut));
      word = word.slice(cut);
      if (!word) break;
    }
    if (!word) continue;
    const candidate = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      line = candidate;
    } else {
      push(line);
      line = word;
    }
  }
  push(line);
  if (!Number.isFinite(maxLines) || all.length <= maxLines) return all;
  // Truncation is known from the actual line count, never inferred by
  // comparing joined strings: a path that wrapped mid-token is not truncation.
  const lines = all.slice(0, maxLines);
  const last = lines[lines.length - 1] || '';
  let cut = last;
  while (cut.length > 1 && font.widthOfTextAtSize(cut + '...', size) > maxWidth) cut = cut.slice(0, -1);
  lines[lines.length - 1] = cut + '...';
  return lines;
}

function formatBytes(n) {
  if (!Number.isFinite(n)) return '-';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

const INK = rgb(0.07, 0.08, 0.09);
const MUTED = rgb(0.36, 0.38, 0.40);
const RULE = rgb(0.78, 0.79, 0.80);
const PAPER = rgb(0.975, 0.97, 0.955);
const SIGNAL = rgb(0.08, 0.38, 0.28);
const ALERT = rgb(0.66, 0.21, 0.13);
const NEUTRAL = rgb(0.35, 0.36, 0.38);

function drawTracked(page, font, text, x, y, size, color, spacing = 1.6) {
  let cursor = x;
  for (const ch of text) {
    page.drawText(ch, { x: cursor, y, size, font, color });
    cursor += font.widthOfTextAtSize(ch, size) + spacing;
  }
}

/**
 * Build the one-page proof sheet PDF as bytes.
 * Deterministic: fixed page, fixed layout, fixed metadata timestamps, fixed
 * fonts, no random IDs or wall-clock values.
 * @param {object} receipt buildReceipt() output
 * @returns {Promise<Uint8Array>}
 */
export async function buildProofSheetPdf(receipt) {
  const doc = await PDFDocument.create();
  const page = doc.addPage(PROOF_PAGE_SIZE.slice());
  const { width: W, height: H } = page.getSize();
  const M = 48;
  const right = W - M;
  const contentW = W - M * 2;

  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.Courier);

  page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: PAPER });

  let y = H - M;
  drawTracked(page, bold, 'COLOPHON', M, y, 8.5, INK, 2.1);
  const proofLabel = `PROOF SHEET / ${receipt.schemaVersion || RECEIPT_SCHEMA_VERSION}`;
  page.drawText(proofLabel, {
    x: right - helv.widthOfTextAtSize(proofLabel, 7.5),
    y,
    size: 7.5,
    font: helv,
    color: MUTED,
  });
  y -= 13;
  page.drawLine({ start: { x: M, y }, end: { x: right, y }, thickness: 0.8, color: INK });

  y -= 36;
  page.drawText('Proof of render', { x: M, y, size: 29, font: bold, color: INK });
  y -= 20;

  const title = safeText(receipt.input?.label || receipt.output?.file || 'Untitled document');
  const titleLines = wrapText(title, helv, 11, contentW, 2);
  for (const line of titleLines) {
    page.drawText(line, { x: M, y, size: 11, font: helv, color: INK });
    y -= 14.5;
  }
  y -= 5;

  const status = receipt.status === 'passed' ? 'VERIFIED' : receipt.status === 'failed' ? 'FAILED' : 'UNVERIFIED';
  const statusColor = receipt.status === 'passed' ? SIGNAL : receipt.status === 'failed' ? ALERT : NEUTRAL;
  const badgeW = bold.widthOfTextAtSize(status, 8.5) + 22;
  page.drawRectangle({ x: M, y: y - 19, width: badgeW, height: 20, color: statusColor });
  page.drawText(status, { x: M + 11, y: y - 12.6, size: 8.5, font: bold, color: rgb(1, 1, 1) });
  y -= 32;

  const stats = [
    ['PAGES', String(receipt.output?.pages ?? '-')],
    ['LAYOUT', String(receipt.layout || '-')],
    ['SIZE', formatBytes(receipt.output?.bytes)],
    ['PROFILE', String(receipt.profile || 'web')],
  ];
  const colW = contentW / stats.length;
  for (let i = 0; i < stats.length; i++) {
    const x = M + i * colW;
    page.drawText(stats[i][0], { x, y, size: 6.8, font: bold, color: MUTED });
    page.drawText(safeText(stats[i][1]), { x, y: y - 22, size: 18, font: bold, color: INK });
  }
  y -= 46;
  page.drawLine({ start: { x: M, y }, end: { x: right, y }, thickness: 0.5, color: RULE });

  const sectionLabel = (label) => {
    y -= 16;
    page.drawText(label, { x: M, y, size: 7.2, font: bold, color: MUTED });
    const w = bold.widthOfTextAtSize(label, 7.2);
    page.drawLine({
      start: { x: M + w + 9, y: y + 2.4 },
      end: { x: right, y: y + 2.4 },
      thickness: 0.4,
      color: RULE,
    });
    y -= 13;
  };

  sectionLabel('ARTIFACT');
  const fileLine = safeText(receipt.output?.file || '');
  page.drawText(wrapText(fileLine, helv, 8.8, contentW, 1)[0] || '-', {
    x: M, y, size: 8.8, font: helv, color: INK,
  });
  y -= 13;
  const hashBlock = (label, value) => {
    const v = safeText(value || 'not recorded');
    page.drawText(label, { x: M, y, size: 6.6, font: bold, color: MUTED });
    const x = M + 104;
    const chunks = [];
    for (let i = 0; i < v.length; i += 40) chunks.push(v.slice(i, i + 40));
    for (let i = 0; i < Math.min(chunks.length, 2); i++) {
      page.drawText(chunks[i], { x, y: y - i * 10, size: 7.6, font: mono, color: INK });
    }
    y -= Math.max(1, Math.min(chunks.length, 2)) * 10 + 5;
  };
  hashBlock('OUTPUT SHA-256', receipt.output?.sha256);
  hashBlock('CONTENT HASH', receipt.input?.contentHash);

  sectionLabel('CHECKS');
  const labelFor = {
    verification: 'Self-verification',
    'page-budget': 'Page budget',
    'fit-plan': 'Fit plan',
    tagged: 'Tagged output',
    pdfa: 'Archive output',
    pdfa4: 'PDF/A-4 output',
    tagged2: 'PDF/UA-2 output',
    print: 'Print output (PDF/X)',
    imposition: 'Imposition',
    einvoice: 'E-invoice (Factur-X)',
    preflight: 'Preflight',
    'standards-validation': 'Standards validation',
  };
  const checks = Array.isArray(receipt.checks) ? receipt.checks : [];
  const pdfa4ProofLabel = receipt.standards && receipt.standards.pdfa4
    ? `PDF/A-${pdfa4Kind(receipt.standards.pdfa4)} output`
    : labelFor.pdfa4;
  for (const check of checks.slice(0, 8)) {
    const ok = check.ok === true;
    const unknown = check.ok == null;
    const color = unknown ? NEUTRAL : ok ? SIGNAL : ALERT;
    page.drawRectangle({ x: M, y: y - 0.5, width: 5.2, height: 5.2, color });
    const name = check.id === 'pdfa4'
      ? pdfa4ProofLabel
      : labelFor[check.id] || safeText(check.id);
    const detail = safeText(check.detail || '');
    const nameW = bold.widthOfTextAtSize(name, 8.8);
    page.drawText(name, { x: M + 12, y, size: 8.8, font: bold, color: INK });
    const gap = detail ? 7 : 0;
    const room = contentW - 12 - nameW - gap;
    const detailLines = detail ? wrapText(detail, helv, 8.2, room, 1) : [];
    if (detailLines.length === 1) {
      page.drawText(detailLines[0], { x: M + 12 + nameW + gap, y, size: 8.2, font: helv, color: MUTED });
    }
    y -= 14.5;
  }
  if (checks.length > 8) {
    page.drawText(`+ ${checks.length - 8} more check(s) in the receipt`, {
      x: M + 12, y, size: 7.8, font: helv, color: MUTED,
    });
    y -= 13;
  }

  sectionLabel('WARNINGS');
  const warnings = Array.isArray(receipt.warnings) ? receipt.warnings : [];
  if (!warnings.length) {
    page.drawText('No warnings recorded.', { x: M, y, size: 8.5, font: helv, color: MUTED });
    y -= 13;
  } else {
    const shown = warnings.slice(0, 3);
    for (const warning of shown) {
      const lines = wrapText(warning.message || warning.code || 'warning', helv, 8.4, contentW, 1);
      page.drawText(lines[0] || '', { x: M, y, size: 8.4, font: helv, color: INK });
      y -= 12.5;
    }
    if (warnings.length > shown.length) {
      page.drawText(`+ ${warnings.length - shown.length} more warning(s) in the receipt`, {
        x: M, y, size: 7.8, font: helv, color: MUTED,
      });
      y -= 12.5;
    }
  }

  sectionLabel('SCOPE');
  const scope = 'Self-verified by Colophon. These are Colophon\'s own checks; this sheet is not a third-party PDF/UA or PDF/A validation certificate. Recompute the PDF\'s SHA-256 and compare it with the artifact hash to confirm the file this receipt describes.';
  const scopeLines = wrapText(scope, helv, 7.8, contentW, 4);
  for (const line of scopeLines) {
    page.drawText(line, { x: M, y, size: 7.8, font: helv, color: MUTED });
    y -= 11;
  }

  const footerY = 58;
  page.drawLine({ start: { x: M, y: footerY + 16 }, end: { x: right, y: footerY + 16 }, thickness: 0.5, color: RULE });
  const footLeft = `Generated deterministically by ${PRODUCT_NAME} ${VERSION}`;
  page.drawText(footLeft, { x: M, y: footerY, size: 7.2, font: helv, color: MUTED });
  const footRight = receipt.receiptId || '';
  page.drawText(footRight, {
    x: right - helv.widthOfTextAtSize(footRight, 7.2),
    y: footerY,
    size: 7.2,
    font: helv,
    color: MUTED,
  });

  doc.setTitle('Colophon proof sheet');
  doc.setAuthor(PRODUCT_NAME);
  doc.setCreator(PRODUCT_NAME);
  doc.setProducer(PRODUCER);
  doc.setCreationDate(FIXED_DATE);
  doc.setModificationDate(FIXED_DATE);
  return doc.save({ useObjectStreams: false, updateMetadata: false });
}

/**
 * Write the proof sheet PDF beside an output. Does not modify the artifact.
 * @param {object} result convert() result
 * @param {object} [meta] { input?, renderedAt? }
 * @param {string} outPath
 * @param {object} [receipt] pass an already-built receipt to avoid rereading
 * @returns {Promise<{path: string, receipt: object, bytes: number}>}
 */
export async function writeProofSheet(result, meta = {}, outPath, receipt = null) {
  const built = receipt || buildReceipt(result, meta);
  const bytes = await buildProofSheetPdf(built);
  const file = path.resolve(outPath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  return { path: file, receipt: built, bytes: bytes.length };
}
