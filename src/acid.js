/**
 * acid.js — the Paged Media Acid Test runner and scorecard.
 *
 * `colophon acid` runs the public, versioned corpus (src/acid-corpus.js)
 * through one warm browser per run, grouped by layout engine (`section`,
 * `flow`) and profile (`web`, `document`, `accessible`, `archive`, `archive4`,
 * `accessible2`, `print`, `einvoice`). Every run carries a pinned environment
 * snapshot and a pass/fail/skip status with an exact reason.
 *
 * Honesty rules:
 *   - A conversion that throws or fails verification is an unexpected failure.
 *   - A check marked `known` (documented Chromium/Colophon gap) fails visibly
 *     with `knownGap: true`, but does not make the default exit code non-zero.
 *   - Validator-gated profiles skip when no usable validator is available; the
 *     skip reason says why (archive4/accessible2 need veraPDF; einvoice needs
 *     veraPDF and Mustangproject).
 *   - No measurement is invented: pages, bytes, image objects, blocked
 *     requests and text markers are read from the produced PDF/result.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { PDFDocument } from 'pdf-lib';
import { convert } from './pipeline.js';
import { launchOptions, findChromium } from './browser.js';
import { extractPages, probeRegex } from './verify.js';
import { auditPdfBytes } from './bytes.js';
import { enginePin } from './doctor.js';
import { probeValidator, probeFacturxValidator } from './validator.js';
import { VERSION } from './brand.js';
import {
  ACID_CATEGORY_NAMES,
  ACID_CORPUS_VERSION,
  ACID_SCHEMA,
  acidCorpusManifest,
  buildAcidCorpus,
  materializeAcidHtml,
} from './acid-corpus.js';

export const ACID_SCORECARD_SCHEMA = 'colophon-acid-scorecard';
export const ACID_SCORECARD_VERSION = '1.0';
export const ACID_ENGINES = ['section', 'flow'];
export const ACID_PROFILES = ['web', 'document', 'accessible', 'archive', 'archive4', 'accessible2', 'print', 'einvoice'];
export const ACID_PLANNED_PROFILES = [];
export const ACID_VALIDATOR_PROFILES = ['archive4', 'accessible2', 'einvoice'];

const PLANNED_PROFILE_REASONS = {};

function toList(value) {
  if (value == null) return null;
  if (Array.isArray(value)) return value.flatMap((v) => toList(v) || []).filter(Boolean);
  return String(value)
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

/**
 * Probe validator availability without validating an artifact.
 * @param {object} [options] { validatorPath?, validatorTimeoutMs? }
 * @returns {{name: string, command: string|null, available: boolean, version: string|null,
 *   rawVersion: string|null, error: string|null}}
 */
export function probeAcidValidator(options = {}) {
  const probed = probeValidator(options);
  return {
    name: probed.name,
    command: probed.command ? path.basename(probed.command) : null,
    available: probed.available,
    version: probed.version,
    rawVersion: probed.rawVersion,
    error: probed.error,
  };
}

/** Probe the Mustangproject Factur-X validator for the einvoice profile. */
export function probeAcidFacturxValidator(options = {}) {
  const probed = probeFacturxValidator(options);
  return {
    name: probed.name,
    command: probed.command ? path.basename(probed.command) : null,
    available: probed.available,
    version: probed.version,
    rawVersion: probed.rawVersion,
    error: probed.error,
  };
}

/**
 * Gather the pinned-environment snapshot carried by a scorecard. Does not
 * include wall-clock timestamps or absolute local paths.
 * @param {object} [options] { browser?, validatorPath?, executablePath? }
 * @returns {Promise<object>}
 */
export async function collectAcidEnvironment(options = {}) {
  let chromiumPath = null;
  let chromiumError = null;
  try {
    chromiumPath = findChromium(options.executablePath ? { executablePath: options.executablePath } : {});
  } catch (e) {
    chromiumError = e && e.message ? e.message : String(e);
  }
  if (!chromiumPath && !chromiumError) {
    chromiumError = 'Chromium not found (run npx playwright install chromium or set COLOPHON_CHROMIUM)';
  }
  const engine = enginePin();
  let chromiumAvailable = !!chromiumPath || !!options.browser;
  let chromiumVersion = null;
  if (options.browser && typeof options.browser.version === 'function') {
    try {
      chromiumVersion = (await options.browser.version()) || null;
      if (chromiumVersion) {
        chromiumAvailable = true;
        chromiumError = null;
      }
    } catch {
      /* version unavailable; leave null */
    }
  }
  const validator = probeAcidValidator({ validatorPath: options.validatorPath });
  const facturxValidator = probeAcidFacturxValidator({
    facturxValidatorPath: options.facturxValidatorPath,
  });
  return {
    colophon: VERSION,
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    os: `${os.platform()} ${os.release()} ${os.arch()}`,
    playwright: {
      pinned: engine.pinned,
      installed: engine.installed,
      exact: engine.exact,
    },
    chromium: {
      available: chromiumAvailable,
      version: chromiumVersion,
      executable: chromiumPath ? path.basename(chromiumPath) : null,
      error: chromiumAvailable ? null : chromiumError,
    },
    validator,
    facturxValidator,
  };
}

/** A compact human-readable pin line for scorecards and logs. */
export function acidEnvironmentPin(environment = {}) {
  const pw = environment.playwright || {};
  const cr = environment.chromium || {};
  const va = environment.validator || {};
  const fx = environment.facturxValidator || {};
  const playwright = pw.installed || pw.pinned || 'unknown';
  return [
    `colophon@${environment.colophon || 'unknown'}`,
    `playwright@${playwright}${pw.exact ? '' : ' (inexact pin)'}`,
    `chromium@${cr.version || (cr.available ? 'version-unknown' : 'unavailable')}`,
    `node@${environment.node || 'unknown'}`,
    `platform:${environment.platform || 'unknown'}`,
    `validator:${va.available ? `${va.name || 'validator'}@${va.version || 'unknown'}` : 'unavailable'}`,
    `facturx:${fx.available ? `${fx.name || 'validator'}@${fx.version || 'unknown'}` : 'unavailable'}`,
  ].join(' ');
}

/**
 * Evaluate one case's checks against an observation of the produced PDF.
 * Pure: tests can exercise every check type without Chromium. Each check may
 * carry `known: "<documented gap>"`; known failures are reported honestly but
 * distinguished from unexpected ones.
 * @param {Array<object>} checks
 * @param {object} observation { text, pages, bytes, landscape, images, blocked,
 *   blockedDetails, toc, standards }
 * @returns {{ok: boolean, checks: object[], failed: object[],
 *   failedKnown: number, failedUnexpected: number, knownGapOnly: boolean}}
 */
export function evaluateAcidChecks(checks = [], observation = {}) {
  const results = [];
  for (const check of checks || []) {
    const type = check && check.type;
    const known = !!(check && check.known);
    let ok = false;
    let detail = '';
    switch (type) {
      case 'text': {
        const needle = String(check.value ?? '');
        ok = typeof observation.text === 'string' && probeRegex(needle).test(observation.text);
        detail = ok
          ? `found text "${needle}"`
          : `text not found in extracted PDF text: "${needle}"`;
        break;
      }
      case 'pattern': {
        let re = null;
        try {
          re = new RegExp(String(check.value ?? ''), check.flags || 'u');
        } catch (e) {
          detail = `invalid pattern: ${e && e.message ? e.message : e}`;
          break;
        }
        ok = typeof observation.text === 'string' && re.test(observation.text);
        detail = ok ? `matched pattern /${check.value}/` : `pattern not found in extracted PDF text: /${check.value}/`;
        break;
      }
      case 'minPages': {
        const want = Number(check.value);
        ok = Number.isFinite(observation.pages) && observation.pages >= want;
        detail = ok
          ? `${observation.pages} page(s) >= ${want}`
          : `expected at least ${want} page(s), got ${observation.pages ?? 'unknown'}`;
        break;
      }
      case 'maxPages': {
        const want = Number(check.value);
        ok = Number.isFinite(observation.pages) && observation.pages <= want;
        detail = ok
          ? `${observation.pages} page(s) <= ${want}`
          : `expected at most ${want} page(s), got ${observation.pages ?? 'unknown'}`;
        break;
      }
      case 'minBytes': {
        const want = Number(check.value);
        ok = Number.isFinite(observation.bytes) && observation.bytes >= want;
        detail = ok
          ? `${observation.bytes} byte(s) >= ${want}`
          : `expected at least ${want} bytes, got ${observation.bytes ?? 0}`;
        break;
      }
      case 'landscape': {
        const want = check.value !== false;
        ok = observation.landscape === want;
        detail = ok
          ? `first page is ${want ? 'landscape' : 'portrait'}`
          : `expected first page ${want ? 'landscape' : 'portrait'}, got ${observation.landscape === true ? 'landscape' : observation.landscape === false ? 'portrait' : 'unknown'}`;
        break;
      }
      case 'imagesMin': {
        const want = Number(check.value);
        const got = Number(observation.images) || 0;
        ok = got >= want;
        detail = ok
          ? `${got} image XObject(s) >= ${want}`
          : `expected at least ${want} image XObject(s), found ${got}`;
        break;
      }
      case 'blockedMin': {
        const want = Number(check.value);
        const got = Number(observation.blocked) || 0;
        ok = got >= want;
        detail = ok
          ? `${got} blocked request(s) >= ${want}`
          : `expected at least ${want} blocked request(s), got ${got}`;
        break;
      }
      case 'blockedReasons': {
        const details = Array.isArray(observation.blockedDetails) ? observation.blockedDetails : [];
        const httpBlocked = details.filter((b) => !b || !b.url || /^https?:/i.test(String(b.url)));
        const pattern = String(check.pattern || check.value || '');
        let re = null;
        try {
          re = new RegExp(pattern, 'i');
        } catch (e) {
          detail = `invalid blocked-reason pattern: ${e && e.message ? e.message : e}`;
          break;
        }
        ok = httpBlocked.length > 0 && httpBlocked.every((b) => re.test(String((b && b.reason) || '')));
        detail = ok
          ? `all ${httpBlocked.length} blocked HTTP(S) request(s) match /${pattern}/`
          : httpBlocked.length
            ? `blocked reasons: ${[...new Set(httpBlocked.map((b) => (b && b.reason) || 'unknown'))].join(', ')}`
            : 'no blocked HTTP(S) request details recorded';
        break;
      }
      case 'tocStable': {
        const toc = observation.toc;
        ok = !!(toc && toc.stable === true && Number(toc.entries) > 0);
        detail = ok
          ? `TOC converged in ${toc.iterations} pass(es) with ${toc.entries} entries`
          : `TOC did not converge or is missing: ${JSON.stringify(toc)}`;
        break;
      }
      case 'standard': {
        const key = String(check.value || '');
        const standards = observation.standards || {};
        const applied = !!(standards[key] && standards[key].applied === true);
        ok = applied;
        detail = ok ? `${key} standards tail recorded as applied` : `${key} standards tail not recorded as applied`;
        break;
      }
      default: {
        ok = false;
        detail = `unknown check type: ${type}`;
      }
    }
    results.push({
      type,
      ...(check && check.value !== undefined ? { value: check.value } : {}),
      ...(check && check.description ? { description: check.description } : {}),
      ...(known ? { known: check.known } : {}),
      ok,
      detail,
    });
  }
  const failed = results.filter((r) => !r.ok);
  const failedKnown = failed.filter((r) => r.known).length;
  const failedUnexpected = failed.filter((r) => !r.known).length;
  return {
    ok: failed.length === 0,
    checks: results,
    failed,
    failedKnown,
    failedUnexpected,
    knownGapOnly: failed.length > 0 && failedUnexpected === 0,
  };
}

function runIdFor(job) {
  return `${job.caseDef.id}:${job.engine}:${job.profile}`;
}

function runBase(job) {
  return {
    runId: runIdFor(job),
    id: job.caseDef.id,
    category: job.caseDef.category,
    title: job.caseDef.title,
    hazards: job.caseDef.hazards,
    engine: job.engine,
    profile: job.profile,
    planned: !!job.caseDef.planned,
  };
}

function skipRecord(job, reason) {
  return {
    ...runBase(job),
    status: 'skip',
    reason,
    knownGap: false,
    checks: [],
    pages: null,
    bytes: null,
    durationMs: 0,
  };
}

function failRecord(job, reason, durationMs) {
  return {
    ...runBase(job),
    status: 'fail',
    reason,
    knownGap: false,
    checks: [],
    pages: null,
    bytes: null,
    durationMs,
  };
}

function describeVerificationFailure(result) {
  const v = result.verification || {};
  const parts = [];
  if (result.standardsValidation && result.standardsValidation.ok === false) {
    parts.push(`standards validation failed: ${result.standardsValidation.error || 'see receipt'}`);
  }
  if (Array.isArray(v.blankPages) && v.blankPages.length) parts.push(`blank page(s): ${v.blankPages.join(', ')}`);
  if (Array.isArray(v.clippedPages) && v.clippedPages.length) parts.push(`clipped page(s): ${v.clippedPages.join(', ')}`);
  if (v.overflowPx > 0) parts.push(`content ${v.overflowPx}px wider than the column`);
  if (v.probeOk === false) parts.push('probe text not found on the last page');
  if (v.pageBudget && v.pageBudget.ok === false) {
    parts.push(`page budget exceeded: ${v.pageBudget.pages} page(s), ${v.pageBudget.max} allowed`);
  }
  if (Array.isArray(v.outputs)) {
    for (const o of v.outputs) {
      if (o.pagesOk === false) parts.push(`page count mismatch: ${o.pages}/${o.expected}`);
      if (o.probeOk === false) parts.push('probe failed on output');
    }
  }
  if (Array.isArray(v.overflowPages) && v.overflowPages.length) {
    parts.push(`overflow page(s): ${v.overflowPages.join(', ')}`);
  }
  return (parts.length ? parts.slice(0, 12).join('; ') : 'verification failed').slice(0, 1200);
}

async function buildRunRecord(job, result, durationMs) {
  const c = job.caseDef;
  const base = runBase(job);
  const verificationOk = !result.verification || result.verification.ok !== false;
  let pdfBytes = null;
  let pages = null;
  let landscape = null;
  let images = 0;
  try {
    pdfBytes = fs.readFileSync(result.master);
    const doc = await PDFDocument.load(pdfBytes);
    pages = doc.getPageCount();
    if (pages > 0) {
      const first = doc.getPage(0);
      landscape = first.getWidth() > first.getHeight();
    }
    const audit = auditPdfBytes(pdfBytes);
    images = audit.byKind?.image?.objects || 0;
  } catch {
    /* unreadable output is reported below */
  }
  const bytes = pdfBytes ? pdfBytes.length : null;
  if (!verificationOk) {
    return {
      ...base,
      status: 'fail',
      reason: describeVerificationFailure(result),
      knownGap: false,
      checks: [],
      pages,
      bytes,
      durationMs,
    };
  }
  if (pages == null) {
    return {
      ...base,
      status: 'fail',
      reason: 'produced PDF could not be read for scoring',
      knownGap: false,
      checks: [],
      pages: null,
      bytes,
      durationMs,
    };
  }
  const needsText = (c.checks || []).some((ch) => ch.type === 'text' || ch.type === 'pattern');
  let extracted = '';
  if (needsText) {
    try {
      extracted = (await extractPages(result.master)).join('\n');
    } catch (e) {
      return {
        ...base,
        status: 'fail',
        reason: `text extraction failed: ${e && e.message ? e.message : e}`,
        knownGap: false,
        checks: [],
        pages,
        bytes,
        durationMs,
      };
    }
  }
  const blockedDetails = Array.isArray(result.audit?.blockedRequests) ? result.audit.blockedRequests : [];
  const blocked = typeof result.blockedRequests === 'number' ? result.blockedRequests : blockedDetails.length;
  const observation = {
    text: extracted,
    pages,
    bytes: bytes ?? 0,
    landscape,
    images,
    blocked,
    blockedDetails,
    toc: result.toc || null,
    standards: {
      tagged: result.tagged,
      pdfa: result.pdfa,
      pdfa4: result.pdfa4,
      tagged2: result.tagged2,
      print: result.print,
      einvoice: result.einvoice,
    },
  };
  const evaluation = evaluateAcidChecks(c.checks || [], observation);
  let reason = null;
  let knownGap = false;
  if (!evaluation.ok) {
    knownGap = evaluation.knownGapOnly;
    const items = evaluation.failed.map((f) => {
      const value = f.value !== undefined ? `(${String(f.value)})` : '';
      const gap = f.known ? ` [known gap: ${f.known}]` : '';
      return `${f.type}${value}: ${f.detail}${gap}`;
    });
    reason = items.join('; ').slice(0, 1400);
  }
  return {
    ...base,
    status: evaluation.ok ? 'pass' : 'fail',
    reason,
    knownGap,
    checks: evaluation.checks,
    pages,
    bytes,
    durationMs,
  };
}

/**
 * Build the scorecard report from run records and environment/corpus metadata.
 * Pure (no I/O).
 * @param {{runs?: object[], environment?: object, corpus?: object, fatal?: string|null}} input
 * @returns {object}
 */
export function buildAcidScorecard({ runs = [], environment = {}, corpus = {}, fatal = null } = {}) {
  const orderedRuns = [...runs];
  const scorecards = [];
  const keys = [];
  for (const engine of ACID_ENGINES) {
    for (const profile of ACID_PROFILES) {
      if (orderedRuns.some((r) => r.engine === engine && r.profile === profile)) {
        keys.push({ engine, profile });
      }
    }
  }
  for (const entry of keys) {
    const list = orderedRuns.filter((r) => r.engine === entry.engine && r.profile === entry.profile);
    const pass = list.filter((r) => r.status === 'pass').length;
    const fail = list.filter((r) => r.status === 'fail').length;
    const skip = list.filter((r) => r.status === 'skip').length;
    const knownGapFailures = list.filter((r) => r.status === 'fail' && r.knownGap).length;
    const unexpectedFailures = fail - knownGapFailures;
    const status = fail > 0
      ? (unexpectedFailures > 0 ? 'fail' : 'known-gaps')
      : (pass > 0 ? 'pass' : 'skip');
    scorecards.push({
      engine: entry.engine,
      profile: entry.profile,
      status,
      total: list.length,
      pass,
      fail,
      skip,
      knownGapFailures,
      unexpectedFailures,
      cases: list.map((r) => ({
        runId: r.runId,
        id: r.id,
        status: r.status,
        knownGap: !!r.knownGap,
        reason: r.reason || null,
      })),
    });
  }
  const pass = orderedRuns.filter((r) => r.status === 'pass').length;
  const fail = orderedRuns.filter((r) => r.status === 'fail').length;
  const skip = orderedRuns.filter((r) => r.status === 'skip').length;
  const knownGapFailures = orderedRuns.filter((r) => r.status === 'fail' && r.knownGap).length;
  const unexpectedFailures = fail - knownGapFailures;
  const byCategory = {};
  for (const category of ACID_CATEGORY_NAMES) {
    const list = orderedRuns.filter((r) => r.category === category);
    byCategory[category] = {
      cases: list.length,
      pass: list.filter((r) => r.status === 'pass').length,
      fail: list.filter((r) => r.status === 'fail').length,
      skip: list.filter((r) => r.status === 'skip').length,
      knownGapFailures: list.filter((r) => r.status === 'fail' && r.knownGap).length,
      unexpectedFailures: list.filter((r) => r.status === 'fail' && !r.knownGap).length,
    };
  }
  const status = fatal || unexpectedFailures > 0
    ? 'fail'
    : fail > 0
      ? 'known-gaps'
      : pass > 0
        ? 'pass'
        : 'skip';
  return {
    schema: ACID_SCORECARD_SCHEMA,
    schemaVersion: ACID_SCORECARD_VERSION,
    corpus: {
      schema: corpus.schema || ACID_SCHEMA,
      version: corpus.version || ACID_CORPUS_VERSION,
      hash: corpus.hash || null,
      cases: corpus.cases ?? null,
    },
    environment,
    environmentPin: acidEnvironmentPin(environment),
    status,
    fatal: fatal || null,
    summary: {
      cases: orderedRuns.length,
      pass,
      fail,
      skip,
      knownGapFailures,
      unexpectedFailures,
      status,
      byCategory,
    },
    scorecards,
    runs: orderedRuns,
  };
}

function mdCell(value) {
  return String(value == null ? '' : value)
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function short(value, max = 320) {
  const s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

/**
 * Full Markdown scorecard suitable for publishing (CI artifact, docs appendix,
 * job summary). Pure.
 * @param {object} report
 * @returns {string}
 */
export function formatAcidScorecard(report) {
  if (!report || typeof report !== 'object') return '';
  const env = report.environment || {};
  const pw = env.playwright || {};
  const cr = env.chromium || {};
  const va = env.validator || {};
  const fx = env.facturxValidator || {};
  const summary = report.summary || {};
  const lines = [];
  lines.push('# Paged Media Acid Test scorecard');
  lines.push('');
  lines.push('Generated by `colophon acid` — do not edit by hand.');
  lines.push('');
  lines.push(`- **Corpus:** version ${report.corpus?.version ?? 'unknown'}, hash \`${report.corpus?.hash ?? 'unknown'}\`, ${report.corpus?.cases ?? '?'} case definition(s)`);
  lines.push(`- **Run:** ${report.status ?? 'unknown'} · ${summary.cases ?? 0} run(s): ${summary.pass ?? 0} pass, ${summary.fail ?? 0} fail (${summary.knownGapFailures ?? 0} known gap, ${summary.unexpectedFailures ?? 0} unexpected), ${summary.skip ?? 0} skip`);
  if (report.fatal) lines.push(`- **Fatal:** ${mdCell(report.fatal)}`);
  lines.push('');
  lines.push('## Pinned environment');
  lines.push('');
  lines.push('| Component | Value |');
  lines.push('|---|---|');
  lines.push(`| Colophon | ${mdCell(env.colophon ?? 'unknown')} |`);
  lines.push(`| Node | ${mdCell(env.node ?? 'unknown')} |`);
  lines.push(`| Platform | ${mdCell(env.platform ?? 'unknown')} |`);
  lines.push(`| OS | ${mdCell(env.os ?? 'unknown')} |`);
  lines.push(`| Playwright pin / installed | ${mdCell(pw.pinned ?? 'missing')} / ${mdCell(pw.installed ?? 'missing')} (${pw.exact ? 'exact' : 'NOT exact'}) |`);
  lines.push(`| Chromium | ${mdCell(cr.version ?? (cr.available ? 'found, version not queried' : 'unavailable'))}${cr.executable ? ` (\`${mdCell(cr.executable)}\`)` : ''} |`);
  lines.push(`| Validator | ${va.available ? `${mdCell(va.name ?? 'validator')} ${mdCell(va.version ?? 'unknown')}` : `unavailable${va.error ? ` — ${mdCell(va.error)}` : ''}`} |`);
  lines.push(`| Factur-X validator | ${fx.available ? `${mdCell(fx.name ?? 'validator')} ${mdCell(fx.version ?? 'unknown')}` : `unavailable${fx.error ? ` — ${mdCell(fx.error)}` : ''}`} |`);
  lines.push(`| Pin | ${mdCell(report.environmentPin ?? '')} |`);
  lines.push('');
  lines.push('## Scorecards by engine and profile');
  lines.push('');
  lines.push('| Engine | Profile | Status | Cases | Pass | Fail | Skip | Known-gap fails | Unexpected fails |');
  lines.push('|---|---|---|---|---|---|---|---|---|');
  for (const sc of report.scorecards || []) {
    lines.push(
      `| ${mdCell(sc.engine)} | ${mdCell(sc.profile)} | ${mdCell(sc.status)} | ${sc.total} | ${sc.pass} | ${sc.fail} | ${sc.skip} | ${sc.knownGapFailures} | ${sc.unexpectedFailures} |`
    );
  }
  lines.push('');
  lines.push('## By category');
  lines.push('');
  lines.push('| Category | Cases | Pass | Fail | Skip | Known-gap fails | Unexpected fails |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const [name, c] of Object.entries(summary.byCategory || {})) {
    lines.push(`| ${mdCell(name)} | ${c.cases} | ${c.pass} | ${c.fail} | ${c.skip} | ${c.knownGapFailures} | ${c.unexpectedFailures} |`);
  }
  lines.push('');
  const failures = (report.runs || []).filter((r) => r.status === 'fail');
  lines.push('## Failures (honest, with reasons)');
  lines.push('');
  if (!failures.length) {
    lines.push('No failures in this run.');
  } else {
    for (const r of failures) {
      const tag = r.knownGap ? 'known gap' : 'unexpected';
      lines.push(`- **${mdCell(r.id)}** (${mdCell(r.engine)}/${mdCell(r.profile)}, ${tag}) — ${mdCell(short(r.reason, 700))}`);
    }
  }
  lines.push('');
  const skips = (report.runs || []).filter((r) => r.status === 'skip');
  lines.push('## Skips (why nothing was measured)');
  lines.push('');
  if (!skips.length) {
    lines.push('No skipped runs.');
  } else {
    for (const r of skips) {
      lines.push(`- **${mdCell(r.id)}** (${mdCell(r.engine)}/${mdCell(r.profile)}) — ${mdCell(short(r.reason, 500))}`);
    }
  }
  lines.push('');
  lines.push('## Runs');
  lines.push('');
  lines.push('| Status | Case | Engine | Profile | Category | Pages | Bytes | ms | Reason |');
  lines.push('|---|---|---|---|---|---|---|---|---|');
  for (const r of report.runs || []) {
    lines.push(
      `| ${mdCell(r.status)}${r.knownGap ? ' (known gap)' : ''} | ${mdCell(r.id)} | ${mdCell(r.engine)} | ${mdCell(r.profile)} | ${mdCell(r.category)} | ${r.pages ?? '—'} | ${r.bytes ?? '—'} | ${r.durationMs ?? '—'} | ${mdCell(short(r.reason, 240) || '—')} |`
    );
  }
  lines.push('');
  lines.push('## How to read this scorecard');
  lines.push('');
  lines.push('- **Pass** means conversion verified and every check held.');
  lines.push('- **Fail** is shown even for documented gaps; `known gap` failures name the gap in the reason and do not fail the default `colophon acid` exit code. `--strict` makes them fail too.');
  lines.push('- **Skip** means the case was not measured: a missing external prerequisite (veraPDF for `archive4`/`accessible2`/`einvoice`, Mustangproject for `einvoice`, or Chromium).');
  lines.push('- **Pinned environment** is part of the result: a scorecard without its engine pin, Chromium version, platform and validator is not comparable.');
  lines.push('- Checks read the produced PDF (text layer, page count/geometry, image objects) and conversion audit/result fields; they are not a third-party conformance certificate.');
  return lines.join('\n') + '\n';
}

/**
 * Compact console summary for the CLI (stdout/stderr without --json).
 * @param {object} report
 * @returns {string}
 */
export function formatAcidReport(report) {
  if (!report || typeof report !== 'object') return '';
  const s = report.summary || {};
  const lines = [];
  lines.push(
    `acid: ${report.status} · corpus ${report.corpus?.version ?? '?'} (${report.corpus?.hash ?? '?'}) · ` +
      `${s.cases ?? 0} run(s): ${s.pass ?? 0} pass, ${s.fail ?? 0} fail (${s.knownGapFailures ?? 0} known gap, ${s.unexpectedFailures ?? 0} unexpected), ${s.skip ?? 0} skip`
  );
  lines.push(`acid: pin ${report.environmentPin}`);
  if (report.fatal) lines.push(`acid: FATAL ${report.fatal}`);
  for (const sc of report.scorecards || []) {
    lines.push(
      `acid: [${sc.status}] ${sc.engine}/${sc.profile} — ${sc.pass} pass, ${sc.fail} fail (${sc.knownGapFailures} known gap), ${sc.skip} skip`
    );
  }
  const failures = (report.runs || []).filter((r) => r.status === 'fail');
  for (const r of failures) {
    lines.push(`acid: [FAIL${r.knownGap ? ' known-gap' : ''}] ${r.id} (${r.engine}/${r.profile}): ${short(r.reason, 400)}`);
  }
  const skips = (report.runs || []).filter((r) => r.status === 'skip');
  for (const r of skips) {
    lines.push(`acid: [skip] ${r.id} (${r.engine}/${r.profile}): ${short(r.reason, 300)}`);
  }
  return lines.join('\n');
}

/**
 * Write `scorecard.json` and `SCORECARD.md` into `dir`, and/or a Markdown
 * scorecard to `markdown`. Pure I/O helpers around the formatters.
 * @param {object} report
 * @param {{dir?: string, markdown?: string}} [opts]
 * @returns {{json: string|null, markdown: string|null, files: string[]}}
 */
export function writeAcidScorecard(report, opts = {}) {
  const files = [];
  let jsonPath = null;
  let markdownPath = null;
  const md = formatAcidScorecard(report);
  if (opts.dir) {
    const dir = path.resolve(opts.dir);
    fs.mkdirSync(dir, { recursive: true });
    jsonPath = path.join(dir, 'scorecard.json');
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2) + '\n');
    files.push(jsonPath);
    const mdFile = path.join(dir, 'SCORECARD.md');
    fs.writeFileSync(mdFile, md);
    files.push(mdFile);
    markdownPath = mdFile;
  }
  if (opts.markdown) {
    const target = path.resolve(opts.markdown);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, md);
    files.push(target);
    markdownPath = target;
  }
  return { json: jsonPath, markdown: markdownPath, files };
}

/**
 * Exit code policy for `colophon acid`: default fails only on unexpected
 * failures (or a fatal prerequisite error); `--strict` also fails on known-gap
 * failures. Skips are reported but do not fail either mode.
 */
export function acidExitCode(report, opts = {}) {
  if (!report || report.fatal) return 1;
  const summary = report.summary || {};
  if ((summary.unexpectedFailures || 0) > 0) return 1;
  if (opts.strict && (summary.fail || 0) > 0) return 1;
  return 0;
}

/**
 * Run the Paged Media Acid Test corpus. One warm browser is launched for the
 * selected runnable cases (or `options.browser` is reused), every case HTML is
 * generated deterministically, and each case is scored from its actual PDF and
 * conversion result.
 * @param {object} [options]
 * @param {string[]|string} [options.caseIds] exact case id filter
 * @param {string[]|string} [options.categories] category filter
 * @param {string[]|string} [options.engines] engine filter
 * @param {string[]|string} [options.profiles] profile filter
 * @param {number} [options.limit] first N selected runs
 * @param {string} [options.validatorPath] veraPDF-compatible CLI
 * @param {string} [options.facturxValidatorPath] Mustangproject-compatible CLI
 * @param {string} [options.pdfxValidatorPath] optional external PDF/X validator
 * @param {string} [options.keepDir] keep produced PDFs in this directory
 * @param {string} [options.executablePath] Chromium executable
 * @param {import('playwright').Browser} [options.browser] caller-owned browser
 * @param {(progress: object) => void} [options.onProgress]
 * @returns {Promise<object>} scorecard report
 */
export async function runAcid(options = {}) {
  const allCases = buildAcidCorpus();
  const byId = new Map(allCases.map((c) => [c.id, c]));
  const caseIds = toList(options.caseIds);
  const categories = toList(options.categories);
  const engines = toList(options.engines);
  const profiles = toList(options.profiles);
  if (caseIds) {
    const unknown = caseIds.filter((id) => !byId.has(id));
    if (unknown.length) throw new Error(`unknown acid case(s): ${unknown.join(', ')}`);
  }
  if (categories) {
    const unknown = categories.filter((c) => !ACID_CATEGORY_NAMES.includes(c));
    if (unknown.length) throw new Error(`unknown acid category(ies): ${unknown.join(', ')} (known: ${ACID_CATEGORY_NAMES.join(', ')})`);
  }
  if (engines) {
    const unknown = engines.filter((e) => !ACID_ENGINES.includes(e));
    if (unknown.length) throw new Error(`unknown acid engine(s): ${unknown.join(', ')} (known: ${ACID_ENGINES.join(', ')})`);
  }
  if (profiles) {
    const unknown = profiles.filter((p) => !ACID_PROFILES.includes(p));
    if (unknown.length) throw new Error(`unknown acid profile(s): ${unknown.join(', ')} (known: ${ACID_PROFILES.join(', ')})`);
  }
  let limit = null;
  if (options.limit != null) {
    limit = Number(options.limit);
    if (!Number.isInteger(limit) || limit < 1) throw new Error('acid limit must be a positive integer');
  }

  const jobs = [];
  for (const c of allCases) {
    if (caseIds && !caseIds.includes(c.id)) continue;
    if (categories && !categories.includes(c.category)) continue;
    for (const engine of c.engines) {
      if (engines && !engines.includes(engine)) continue;
      if (profiles && !profiles.includes(c.profile)) continue;
      jobs.push({ caseDef: c, engine, profile: c.profile });
    }
  }
  if (!jobs.length) throw new Error('no acid cases match the selected filters');
  const selectedJobs = limit ? jobs.slice(0, limit) : jobs;

  const environment = await collectAcidEnvironment({
    browser: options.browser,
    validatorPath: options.validatorPath,
    facturxValidatorPath: options.facturxValidatorPath,
    executablePath: options.executablePath,
  });
  const corpusMeta = {
    schema: ACID_SCHEMA,
    version: ACID_CORPUS_VERSION,
    hash: acidCorpusManifest(allCases).hash,
    cases: allCases.length,
  };
  const runByJob = new Map();
  let runnable = [];
  for (const job of selectedJobs) {
    const c = job.caseDef;
    if (c.planned || ACID_PLANNED_PROFILES.includes(job.profile)) {
      runByJob.set(runIdFor(job), skipRecord(job, c.plannedReason || `profile "${job.profile}" is planned and not implemented yet`));
      continue;
    }
    if (job.profile === 'einvoice') {
      const missing = [];
      if (!environment.validator.available) {
        missing.push(
          `veraPDF: ${environment.validator.error || 'veraPDF-compatible CLI not available'} (use --validator, COLOPHON_VERAPDF, or install verapdf on PATH)`
        );
      }
      if (!environment.facturxValidator.available) {
        missing.push(
          `Mustangproject: ${environment.facturxValidator.error || 'Factur-X validator not available'} (use --facturx-validator, COLOPHON_MUSTANG, or install mustang on PATH)`
        );
      }
      if (missing.length) {
        runByJob.set(
          runIdFor(job),
          skipRecord(job, `validators required for profile "einvoice": ${missing.join('; ')}`)
        );
        continue;
      }
    } else if (ACID_VALIDATOR_PROFILES.includes(job.profile) && !environment.validator.available) {
      runByJob.set(
        runIdFor(job),
        skipRecord(
          job,
          `validator required for profile "${job.profile}": ${environment.validator.error || 'veraPDF-compatible CLI not available'} (use --validator, COLOPHON_VERAPDF, or install verapdf on PATH)`
        )
      );
      continue;
    }
    runnable.push(job);
  }

  let fatal = null;
  if (runnable.length && !environment.chromium.available) {
    fatal = environment.chromium.error || 'Chromium unavailable';
    for (const job of runnable) {
      runByJob.set(runIdFor(job), skipRecord(job, `Chromium unavailable: ${fatal}`));
    }
    runnable = [];
  }

  let browser = options.browser || null;
  let ownsBrowser = false;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-acid-'));
  const inputsDir = path.join(tmpDir, 'inputs');
  const pdfDir = options.keepDir ? path.resolve(options.keepDir) : path.join(tmpDir, 'pdfs');
  fs.mkdirSync(inputsDir, { recursive: true });
  fs.mkdirSync(pdfDir, { recursive: true });
  try {
    if (runnable.length && !browser) {
      try {
        browser = await chromium.launch(launchOptions({ executablePath: options.executablePath }));
        ownsBrowser = true;
      } catch (e) {
        fatal = `Chromium launch failed: ${e && e.message ? e.message : String(e)}`;
        for (const job of runnable) {
          runByJob.set(runIdFor(job), skipRecord(job, `Chromium unavailable: ${fatal}`));
        }
        runnable = [];
      }
    }
    if (browser && typeof browser.version === 'function') {
      try {
        const v = await browser.version();
        if (v) {
          environment.chromium.version = v;
          environment.chromium.available = true;
          environment.chromium.error = null;
        }
      } catch {
        /* keep unknown version */
      }
    }
    const htmlCache = new Map();
    const totalRunnable = runnable.length;
    for (let i = 0; i < runnable.length; i++) {
      const job = runnable[i];
      const c = job.caseDef;
      const started = Date.now();
      const outPath = path.join(pdfDir, `${c.id}-${job.engine}-${job.profile}.pdf`);
      let record;
      try {
        let html = htmlCache.get(c.id);
        if (!html) {
          html = materializeAcidHtml(c);
          htmlCache.set(c.id, html);
        }
        const inputPath = path.join(inputsDir, `${c.id}.html`);
        if (!fs.existsSync(inputPath)) fs.writeFileSync(inputPath, html);
        const convertOpts = {
          offline: true,
          layout: job.engine === 'flow' ? 'flow' : 'deck',
          ...c.options,
          out: outPath,
          browser,
          verify: true,
          flow: job.engine === 'flow',
        };
        if (c.profile && c.profile !== 'web') convertOpts.profile = c.profile;
        if (options.validatorPath) convertOpts.validatorPath = options.validatorPath;
        if (options.facturxValidatorPath) convertOpts.facturxValidatorPath = options.facturxValidatorPath;
        if (options.pdfxValidatorPath) convertOpts.pdfxValidatorPath = options.pdfxValidatorPath;
        const result = await convert(inputPath, convertOpts);
        record = await buildRunRecord(job, result, Date.now() - started);
      } catch (e) {
        record = failRecord(
          job,
          `conversion threw: ${e && e.message ? e.message : String(e)}`.slice(0, 1400),
          Date.now() - started
        );
      }
      runByJob.set(runIdFor(job), record);
      if (typeof options.onProgress === 'function') {
        try {
          options.onProgress({
            index: i + 1,
            total: totalRunnable,
            runId: record.runId,
            caseId: record.id,
            engine: record.engine,
            profile: record.profile,
            status: record.status,
            reason: record.reason,
            knownGap: record.knownGap,
            pages: record.pages,
            bytes: record.bytes,
            durationMs: record.durationMs,
          });
        } catch {
          /* progress callback errors must not break the run */
        }
      }
    }
  } finally {
    if (ownsBrowser && browser) {
      try {
        await browser.close();
      } catch {
        /* best effort */
      }
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }

  const runs = selectedJobs.map((job) => runByJob.get(runIdFor(job))).filter(Boolean);
  return buildAcidScorecard({ runs, environment, corpus: corpusMeta, fatal });
}
