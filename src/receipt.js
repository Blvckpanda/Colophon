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
import { describeAssets } from './completeness.js';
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
    if (v.assets && !v.assets.ok) issues.push(...describeAssets(v.assets));
    if (v.content && v.content.ok === false) {
      const pct = (v.content.ratio * 100).toFixed(1);
      const sample = v.content.missingWords && v.content.missingWords.length
        ? `; missing: ${v.content.missingWords.slice(0, 6).join(', ')}`
        : '';
      issues.push(`missing text (${pct}% kept${sample})`);
    }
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
  if (v.assets && !v.assets.ok) issues.push(...describeAssets(v.assets));
  if (v.content && v.content.ok === false) {
    const pct = (v.content.ratio * 100).toFixed(1);
    const sample = v.content.missingWords && v.content.missingWords.length
      ? `; missing: ${v.content.missingWords.slice(0, 6).join(', ')}`
      : '';
    issues.push(`missing text (${pct}% kept${sample})`);
  }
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
  const content = verification && verification.content ? verification.content : null;
  if (content) {
    const pct = (content.ratio * 100).toFixed(1);
    const reqPct = Math.round(content.threshold * 1000) / 10;
    const missing = Array.isArray(content.missingWords) && content.missingWords.length
      ? ` — missing: ${content.missingWords.slice(0, 8).join(', ')}`
      : '';
    checks.push({
      id: 'content-completeness',
      ok: content.ok === true,
      detail: `${pct}% of ${content.sourceChars} char(s) kept (min ${reqPct}%)${content.ok ? '' : missing}`,
    });
  }
  const assets = verification && verification.assets ? verification.assets : null;
  if (assets) {
    checks.push({ id: 'assets', ok: assets.ok === true, detail: describeAssets(assets).join('; ') });
  }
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
  if (typeof result.pageHeader === 'string' && result.pageHeader.trim()) {
    checks.push({
      id: 'page-header',
      ok: true,
      detail: `running header "${result.pageHeader}"${result.pageHeaderSkipFirst ? ', first page skipped' : ''}`,
    });
  }
  if (typeof result.pageFooter === 'string' && result.pageFooter.trim()) {
    checks.push({
      id: 'page-footer',
      ok: true,
      detail: `running footer "${result.pageFooter}"`,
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
    pageHeader: typeof result.pageHeader === 'string' ? result.pageHeader : null,
    pageHeaderSkipFirst: result.pageHeaderSkipFirst === true,
    pageFooter: typeof result.pageFooter === 'string' ? result.pageFooter : null,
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

function showValue(value) {
  return value === undefined ? 'undefined' : JSON.stringify(value);
}

/**
 * Verify a receipt object against the PDF bytes it describes. Pure (no
 * filesystem or network): callers read the JSON and PDF bytes themselves.
 * Recomputes the PDF SHA-256 and byte count, the receipt id, and checks the
 * schema version, status, standards claim fields, and standards validation
 * record for consistency.
 *
 * @param {object} receipt parsed receipt JSON
 * @param {Buffer|Uint8Array|string} pdfBytes PDF bytes the receipt describes
 * @returns {{
 *   ok: boolean,
 *   receiptId: string | null,
 *   expectedReceiptId: string | null,
 *   pdfSha256: string | null,
 *   status: string | null,
 *   checks: Array<{id: string, ok: boolean, detail: string}>,
 *   errors: string[]
 * }}
 */
export function verifyReceipt(receipt, pdfBytes) {
  const checks = [];
  const errors = [];
  const add = (id, ok, detail) => {
    const pass = ok === true;
    checks.push({ id, ok: pass, detail });
    if (!pass) errors.push(detail);
  };
  const isObject = (value) => value != null && typeof value === 'object' && !Array.isArray(value);
  const hasPdf = typeof pdfBytes === 'string' || pdfBytes instanceof Uint8Array;
  const actualSha = hasPdf ? sha256Hex(pdfBytes) : null;
  const actualBytes = hasPdf
    ? typeof pdfBytes === 'string'
      ? Buffer.byteLength(pdfBytes)
      : pdfBytes.byteLength
    : null;

  if (!isObject(receipt)) {
    add('receipt', false, 'receipt must be a JSON object');
    add('pdf-sha256', false, hasPdf ? 'cannot check PDF SHA-256: receipt is not an object' : 'PDF bytes are required (Buffer or Uint8Array)');
    add('pdf-bytes', false, hasPdf ? 'cannot check PDF byte count: receipt is not an object' : 'PDF bytes are required (Buffer or Uint8Array)');
    add('schema', false, 'cannot check schemaVersion: receipt is not an object');
    add('status', false, 'cannot check status: receipt is not an object');
    add('receipt-id', false, 'cannot check receiptId: receipt is not an object');
    add('standards', false, 'cannot check standards: receipt is not an object');
    add('standards-validation', false, 'cannot check standardsValidation: receipt is not an object');
    return {
      ok: false,
      receiptId: null,
      expectedReceiptId: null,
      pdfSha256: actualSha,
      status: null,
      checks,
      errors,
    };
  }

  // 1. Receipt shape.
  const shapeProblems = [];
  if (typeof receipt.schemaVersion !== 'string') shapeProblems.push('receipt.schemaVersion must be a string');
  if (typeof receipt.receiptId !== 'string') shapeProblems.push('receipt.receiptId must be a string');
  if (typeof receipt.status !== 'string') shapeProblems.push('receipt.status must be a string');
  if (!isObject(receipt.output)) {
    shapeProblems.push('receipt.output must be an object');
  } else {
    if (typeof receipt.output.sha256 !== 'string') shapeProblems.push('receipt.output.sha256 must be a string');
    if (typeof receipt.output.bytes !== 'number' || !Number.isFinite(receipt.output.bytes) || receipt.output.bytes < 0) {
      shapeProblems.push('receipt.output.bytes must be a non-negative number');
    }
    if (typeof receipt.output.pages !== 'number' || !Number.isFinite(receipt.output.pages) || receipt.output.pages < 0) {
      shapeProblems.push('receipt.output.pages must be a non-negative number');
    }
  }
  if (!isObject(receipt.input)) {
    shapeProblems.push('receipt.input must be an object');
  } else if (receipt.input.contentHash != null && typeof receipt.input.contentHash !== 'string') {
    shapeProblems.push('receipt.input.contentHash must be a string or null');
  }
  if (receipt.layout != null && receipt.layout !== 'section' && receipt.layout !== 'flow') {
    shapeProblems.push("receipt.layout must be 'section', 'flow' or null");
  }
  if (!isObject(receipt.standards)) shapeProblems.push('receipt.standards must be an object');
  add('receipt', shapeProblems.length === 0, shapeProblems.length ? shapeProblems.join('; ') : 'receipt shape is valid');

  // 2. Supported schema version.
  add(
    'schema',
    receipt.schemaVersion === RECEIPT_SCHEMA_VERSION,
    receipt.schemaVersion === RECEIPT_SCHEMA_VERSION
      ? `schemaVersion ${RECEIPT_SCHEMA_VERSION} is supported`
      : `unsupported schemaVersion ${showValue(receipt.schemaVersion)} (expected "${RECEIPT_SCHEMA_VERSION}")`
  );

  // 3. Status enum and consistency with verification, checks and the gate.
  const validStatuses = ['passed', 'failed', 'unverified'];
  const statusProblems = [];
  if (!validStatuses.includes(receipt.status)) {
    statusProblems.push(`receipt.status ${showValue(receipt.status)} must be one of ${validStatuses.join(', ')}`);
  } else {
    if ('verification' in receipt) {
      if (receipt.verification == null) {
        if (receipt.status !== 'unverified') {
          statusProblems.push(`receipt.status is "${receipt.status}" but verification is absent (expected "unverified")`);
        }
      } else if (!isObject(receipt.verification)) {
        statusProblems.push('receipt.verification must be an object or null');
      } else {
        const expectedStatus = receipt.verification.ok === true ? 'passed' : 'failed';
        if (receipt.status !== expectedStatus) {
          statusProblems.push(`receipt.status is "${receipt.status}" but verification.ok implies "${expectedStatus}"`);
        }
      }
    }
    if (receipt.status === 'passed' && Array.isArray(receipt.checks)) {
      const failed = receipt.checks
        .filter((check) => check && check.ok === false)
        .map((check) => (check && typeof check.id === 'string' ? check.id : 'check'));
      if (failed.length) {
        statusProblems.push(`receipt.status is "passed" but check(s) failed: ${failed.join(', ')}`);
      }
    }
    if (receipt.status === 'passed' && isObject(receipt.standardsValidation) && receipt.standardsValidation.ok === false) {
      statusProblems.push('receipt.status is "passed" but standardsValidation.ok is false');
    }
  }
  add(
    'status',
    statusProblems.length === 0,
    statusProblems.length ? statusProblems.join('; ') : `status "${receipt.status}" is consistent with the receipt`
  );

  // 4. PDF integrity: SHA-256 and byte count.
  const recordedSha = isObject(receipt.output) ? receipt.output.sha256 : null;
  if (!hasPdf) {
    add('pdf-sha256', false, 'PDF bytes are required (Buffer or Uint8Array)');
  } else if (typeof recordedSha !== 'string') {
    add('pdf-sha256', false, 'receipt.output.sha256 is missing or not a string');
  } else if (recordedSha !== actualSha) {
    add('pdf-sha256', false, `PDF SHA-256 mismatch: receipt records ${recordedSha}, PDF is ${actualSha}`);
  } else {
    add('pdf-sha256', true, `PDF SHA-256 matches output.sha256 (${actualSha})`);
  }

  const recordedBytes = isObject(receipt.output) ? receipt.output.bytes : null;
  if (!hasPdf) {
    add('pdf-bytes', false, 'PDF bytes are required (Buffer or Uint8Array)');
  } else if (typeof recordedBytes !== 'number' || !Number.isFinite(recordedBytes)) {
    add('pdf-bytes', false, 'receipt.output.bytes is missing or not a number');
  } else if (recordedBytes !== actualBytes) {
    add('pdf-bytes', false, `PDF byte count mismatch: receipt records ${recordedBytes}, PDF is ${actualBytes} bytes`);
  } else {
    add('pdf-bytes', true, `PDF byte count matches output.bytes (${actualBytes})`);
  }

  // 5. Receipt id: recompute the formula buildReceipt() uses.
  let expectedReceiptId = null;
  const idProblems = [];
  const idFieldsPresent =
    typeof receipt.schemaVersion === 'string' &&
    isObject(receipt.input) &&
    isObject(receipt.output) &&
    typeof receipt.output.sha256 === 'string' &&
    typeof receipt.output.pages === 'number' &&
    Number.isFinite(receipt.output.pages) &&
    typeof receipt.status === 'string' &&
    (receipt.layout == null || typeof receipt.layout === 'string');
  if (!idFieldsPresent) {
    idProblems.push('cannot recompute receiptId: missing schemaVersion, input, output.sha256/pages, layout or status');
  } else {
    expectedReceiptId = 'rcpt_' + sha256Hex(JSON.stringify({
      schemaVersion: receipt.schemaVersion,
      contentHash: receipt.input.contentHash ?? null,
      outputHash: receipt.output.sha256,
      pages: receipt.output.pages,
      layout: receipt.layout ?? null,
      status: receipt.status,
    })).slice(0, 24);
    if (typeof receipt.receiptId !== 'string' || !/^rcpt_[0-9a-f]{24}$/.test(receipt.receiptId)) {
      idProblems.push(`receipt.receiptId ${showValue(receipt.receiptId)} is missing or malformed`);
    } else if (receipt.receiptId !== expectedReceiptId) {
      idProblems.push(`receiptId mismatch: receipt records ${receipt.receiptId}, recomputed ${expectedReceiptId}`);
    }
  }
  add(
    'receipt-id',
    idProblems.length === 0,
    idProblems.length ? idProblems.join('; ') : `receiptId ${expectedReceiptId} matches the receipt fields`
  );

  // 6. Standards claim fields.
  const standardsProblems = [];
  const standards = isObject(receipt.standards) ? receipt.standards : null;
  if (!standards) {
    standardsProblems.push('receipt.standards must be an object');
  } else {
    const claimKeys = ['tagged', 'pdfa', 'pdfa4', 'tagged2', 'print', 'einvoice'];
    for (const key of claimKeys) {
      const claim = standards[key];
      if (claim == null) continue;
      if (!isObject(claim)) {
        standardsProblems.push(`standards.${key} must be an object or null`);
        continue;
      }
      if (claim.applied !== true) standardsProblems.push(`standards.${key}.applied must be true`);
      if (key === 'tagged' || key === 'tagged2') {
        if (claim.lang != null && typeof claim.lang !== 'string') {
          standardsProblems.push(`standards.${key}.lang must be a string or null`);
        }
      } else if (key === 'pdfa') {
        for (const field of ['part', 'conformance', 'profile']) {
          if (claim[field] != null && typeof claim[field] !== 'string') {
            standardsProblems.push(`standards.pdfa.${field} must be a string or null`);
          }
        }
        if (claim.part != null && claim.part !== '2') {
          standardsProblems.push(`standards.pdfa.part must be "2" (got ${showValue(claim.part)})`);
        }
        if (claim.conformance != null && claim.conformance !== 'B') {
          standardsProblems.push(`standards.pdfa.conformance must be "B" (got ${showValue(claim.conformance)})`);
        }
      } else if (key === 'pdfa4') {
        const claims = ['PDF/A-4', 'PDF/A-4f', 'PDF/A-4e'];
        const flavours = ['4', '4e', '4f'];
        if (claim.profile != null && typeof claim.profile !== 'string') {
          standardsProblems.push('standards.pdfa4.profile must be a string or null');
        }
        if (claim.claim != null && !claims.includes(claim.claim)) {
          standardsProblems.push(`standards.pdfa4.claim ${showValue(claim.claim)} must be one of ${claims.join(', ')}`);
        }
        if (claim.flavour != null && !flavours.includes(claim.flavour)) {
          standardsProblems.push(`standards.pdfa4.flavour ${showValue(claim.flavour)} must be one of ${flavours.join(', ')}`);
        }
        if (claim.part != null && claim.part !== '4') {
          standardsProblems.push(`standards.pdfa4.part must be "4" (got ${showValue(claim.part)})`);
        }
        if (claim.rev != null && claim.rev !== '2020') {
          standardsProblems.push(`standards.pdfa4.rev must be "2020" (got ${showValue(claim.rev)})`);
        }
        if (claim.conformance != null && claim.conformance !== 'E' && claim.conformance !== 'F') {
          standardsProblems.push(`standards.pdfa4.conformance must be "E", "F" or null (got ${showValue(claim.conformance)})`);
        }
        const byClaim = claim.claim === 'PDF/A-4f' ? '4f' : claim.claim === 'PDF/A-4e' ? '4e' : claim.claim === 'PDF/A-4' ? '4' : null;
        const byFlavour = flavours.includes(claim.flavour) ? claim.flavour : null;
        const kind = byClaim || byFlavour || (claim.conformance === 'F' ? '4f' : claim.conformance === 'E' ? '4e' : null);
        if (!kind) {
          standardsProblems.push('standards.pdfa4 must identify PDF/A-4, PDF/A-4f or PDF/A-4e');
        } else {
          if (claim.flavour != null && claim.flavour !== kind) {
            standardsProblems.push(`standards.pdfa4.flavour ${showValue(claim.flavour)} does not match ${kind}`);
          }
          const expectedConformance = kind === '4f' ? 'F' : kind === '4e' ? 'E' : null;
          if (expectedConformance != null) {
            if (claim.conformance !== expectedConformance) {
              standardsProblems.push(
                `standards.pdfa4.conformance ${showValue(claim.conformance)} does not match ${kind} (expected "${expectedConformance}")`
              );
            }
          } else if (claim.conformance != null) {
            standardsProblems.push(`standards.pdfa4.conformance must be null for base PDF/A-4 (got ${showValue(claim.conformance)})`);
          }
        }
      } else if (key === 'print') {
        for (const field of ['standard', 'pdfx', 'outputIntent']) {
          if (claim[field] != null && typeof claim[field] !== 'string') {
            standardsProblems.push(`standards.print.${field} must be a string or null`);
          }
        }
        if (claim.standard != null && claim.standard !== 'PDF/X-4' && claim.standard !== 'PDF/X-6') {
          standardsProblems.push(`standards.print.standard must be "PDF/X-4" or "PDF/X-6" (got ${showValue(claim.standard)})`);
        }
        if (claim.pdfx != null && !['X-4', 'X-6'].includes(claim.pdfx)) {
          standardsProblems.push(`standards.print.pdfx ${showValue(claim.pdfx)} must be "X-4" or "X-6"`);
        }
        if (claim.standard != null && claim.pdfx != null) {
          const expected = claim.pdfx === 'X-6' ? 'PDF/X-6' : 'PDF/X-4';
          if (claim.standard !== expected) {
            standardsProblems.push(`standards.print.standard ${showValue(claim.standard)} does not match ${claim.pdfx} (expected "${expected}")`);
          }
        }
        if (claim.spotColors != null && !Array.isArray(claim.spotColors)) {
          standardsProblems.push('standards.print.spotColors must be an array');
        }
      } else if (key === 'einvoice') {
        for (const field of ['profile', 'flavour', 'part', 'conformance', 'xmlFileName', 'xmlVersion', 'xmlConformance', 'xmlGuideline', 'afRelationship', 'outputIntent']) {
          if (claim[field] != null && typeof claim[field] !== 'string') {
            standardsProblems.push(`standards.einvoice.${field} must be a string or null`);
          }
        }
        if (claim.part != null && claim.part !== '3') {
          standardsProblems.push(`standards.einvoice.part must be "3" (got ${showValue(claim.part)})`);
        }
        if (claim.conformance != null && claim.conformance !== 'B') {
          standardsProblems.push(`standards.einvoice.conformance must be "B" (got ${showValue(claim.conformance)})`);
        }
        if (claim.afRelationship != null && claim.afRelationship !== 'Alternative') {
          standardsProblems.push(`standards.einvoice.afRelationship must be "Alternative" (got ${showValue(claim.afRelationship)})`);
        }
      }
    }
  }
  add(
    'standards',
    standardsProblems.length === 0,
    standardsProblems.length ? standardsProblems.join('; ') : 'standards claim fields are valid'
  );

  // 7. Standards validation record and its claim consistency.
  const validationProblems = [];
  const validation = receipt.standardsValidation ?? null;
  if (validation == null) {
    if (
      receipt.status === 'passed' &&
      standards &&
      (isObject(standards.pdfa4) || isObject(standards.tagged2) || isObject(standards.einvoice))
    ) {
      validationProblems.push(
        'receipt.status is "passed" for a validator-gated standard but standardsValidation is missing'
      );
    }
  } else {
    if (!isObject(validation)) {
      validationProblems.push('receipt.standardsValidation must be an object or null');
    } else {
      if (typeof validation.ok !== 'boolean') validationProblems.push('standardsValidation.ok must be a boolean');
      let claimEntries = null;
      if (validation.claims != null) {
        if (!Array.isArray(validation.claims)) {
          validationProblems.push('standardsValidation.claims must be an array');
        } else {
          claimEntries = validation.claims;
          for (let i = 0; i < claimEntries.length; i++) {
            const entry = claimEntries[i];
            if (!isObject(entry)) {
              validationProblems.push(`standardsValidation.claims[${i}] must be an object`);
              continue;
            }
            if (typeof entry.claim !== 'string' || !entry.claim) {
              validationProblems.push(`standardsValidation.claims[${i}].claim must be a non-empty string`);
            }
            if (typeof entry.flavour !== 'string' || !entry.flavour) {
              validationProblems.push(`standardsValidation.claims[${i}].flavour must be a non-empty string`);
            }
            if (typeof entry.ok !== 'boolean') {
              validationProblems.push(`standardsValidation.claims[${i}].ok must be a boolean`);
            }
          }
          if (validation.ok === true && claimEntries.some((entry) => !isObject(entry) || entry.ok !== true)) {
            validationProblems.push('standardsValidation.ok is true but one or more claims are not ok');
          }
        }
      }
      if (standards && claimEntries) {
        const expected = [];
        if (isObject(standards.pdfa4)) {
          const p4 = standards.pdfa4;
          const kind = p4.claim === 'PDF/A-4f'
            ? '4f'
            : p4.claim === 'PDF/A-4e'
              ? '4e'
              : p4.claim === 'PDF/A-4'
                ? '4'
                : ['4', '4e', '4f'].includes(p4.flavour)
                  ? p4.flavour
                  : null;
          if (kind) {
            expected.push({
              claim: kind === '4f' ? 'PDF/A-4f' : kind === '4e' ? 'PDF/A-4e' : 'PDF/A-4',
              flavour: kind,
            });
          }
        }
        if (isObject(standards.tagged2)) expected.push({ claim: 'PDF/UA-2', flavour: 'ua2' });
        if (isObject(standards.einvoice)) expected.push({ claim: 'PDF/A-3b', flavour: '3b' });
        if (isObject(standards.print) && typeof standards.print.standard === 'string' && typeof standards.print.pdfx === 'string') {
          expected.push({ claim: standards.print.standard, flavour: standards.print.pdfx });
        }
        for (const exp of expected) {
          if (!claimEntries.some((entry) => isObject(entry) && entry.claim === exp.claim && entry.flavour === exp.flavour)) {
            validationProblems.push(`standardsValidation.claims is missing ${exp.claim} (${exp.flavour}) for receipt.standards`);
          }
        }
        for (const entry of claimEntries) {
          if (!isObject(entry) || typeof entry.claim !== 'string') continue;
          if (entry.claim.startsWith('PDF/A-4')) {
            if (!isObject(standards.pdfa4)) {
              validationProblems.push(`standardsValidation claims ${entry.claim} but receipt.standards.pdfa4 is missing`);
            }
          } else if (entry.claim === 'PDF/UA-2') {
            if (!isObject(standards.tagged2)) {
              validationProblems.push('standardsValidation claims PDF/UA-2 but receipt.standards.tagged2 is missing');
            }
          } else if (entry.claim === 'PDF/A-3b') {
            if (!isObject(standards.einvoice)) {
              validationProblems.push('standardsValidation claims PDF/A-3b but receipt.standards.einvoice is missing');
            }
          } else if (entry.claim.startsWith('PDF/X')) {
            if (!isObject(standards.print)) {
              validationProblems.push(`standardsValidation claims ${entry.claim} but receipt.standards.print is missing`);
            }
          }
        }
      }
    }
  }
  add(
    'standards-validation',
    validationProblems.length === 0,
    validationProblems.length
      ? validationProblems.join('; ')
      : validation
        ? 'standards validation record is consistent'
        : 'no standards validation record to check'
  );

  return {
    ok: checks.every((check) => check.ok),
    receiptId: typeof receipt.receiptId === 'string' ? receipt.receiptId : null,
    expectedReceiptId,
    pdfSha256: actualSha,
    status: validStatuses.includes(receipt.status) ? receipt.status : null,
    checks,
    errors,
  };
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
  if (receipt.pageHeader != null) {
    page.drawText('RUNNING HEADER', { x: M, y, size: 6.6, font: bold, color: MUTED });
    const headerText = safeText(receipt.pageHeader) + (receipt.pageHeaderSkipFirst ? ' (first page skipped)' : '');
    const headerLines = wrapText(headerText, helv, 8.2, contentW - 104, 2);
    const shownHeader = headerLines.length ? headerLines : ['-'];
    for (let i = 0; i < shownHeader.length; i++) {
      page.drawText(shownHeader[i], { x: M + 104, y: y - i * 10, size: 8.2, font: helv, color: INK });
    }
    y -= shownHeader.length * 10 + 5;
  }
  if (receipt.pageFooter != null) {
    page.drawText('RUNNING FOOTER', { x: M, y, size: 6.6, font: bold, color: MUTED });
    const footerText = safeText(receipt.pageFooter);
    const footerLines = wrapText(footerText, helv, 8.2, contentW - 104, 2);
    const shownFooter = footerLines.length ? footerLines : ['-'];
    for (let i = 0; i < shownFooter.length; i++) {
      page.drawText(shownFooter[i], { x: M + 104, y: y - i * 10, size: 8.2, font: helv, color: INK });
    }
    y -= shownFooter.length * 10 + 5;
  }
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
    'content-completeness': 'Content completeness',
    assets: 'Linked files and fonts',
    'page-budget': 'Page budget',
    'fit-plan': 'Fit plan',
    'page-header': 'Running header',
    'page-footer': 'Running footer',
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
