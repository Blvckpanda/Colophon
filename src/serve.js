/**
 * serve.js — `colophon serve`: the HTTP API, and the first slice of a paid tier.
 *
 * This is a SPIKE with production-shaped seams, and it is written to be honest
 * about which parts are which:
 *
 *   real      per-tenant API keys (timing-safe compare; hashed at rest and
 *             persisted with `--state-dir`), per-tenant job isolation, a
 *             bounded queue with a worker pool, TTL retention, request size
 *             caps, the same secure-by-default conversion path the CLI
 *             uses, and per-tenant metering (counted either way, persisted
 *             with `--state-dir`).
 *   NOT real  a database-backed key store (the state dir is still a
 *             directory of JSON files), an external broker (durability
 *             comes from the state dir's journal; a crash can still lose
 *             work visible only in memory of a killed process between
 *             transitions — the boundary the docs name), object storage
 *             for results (a payload dir, scoped by the operator's state
 *             dir), plans and invoices, rate limits beyond the
 *             per-tenant ceiling and the fair-share order of FIFO.
 *
 * Two decisions worth stating because they are the difference between an API
 * and an SSRF proxy:
 *
 *   1. **A remote caller may submit `html` or `url`. Never a path.** The CLI
 *      converts local files because a human chose them; an API that accepted
 *      paths would let any key read the server's filesystem.
 *   2. **Network policy is the SERVER's, not the client's.** `offline` and
 *      `allowNet` are not accepted in a job request: if a tenant could set
 *      them, a tenant could point the converter at the host's internal
 *      network. The server sets the policy; the client sets design options
 *      only (geometry, margins, background, probe, outline).
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { convert, resolveGeometry } from './pipeline.js';
import { env } from './brand.js';
import { buildReceipt, buildProofSheetPdf, sha256Hex } from './receipt.js';
import { formatQualityLine } from './metrics.js';
import { applyProfile, PROFILE_NAMES } from './profiles.js';
import { normalizePdf2Options } from './pdf2.js';
import { normalizePrintOptions } from './print.js';
import { normalizeEinvoiceOptions } from './einvoice.js';
import { buildCrossIndustryInvoiceXml } from './invoice.js';
import {
  openServeState,
  hashKey,
  emptyMeterRow,
  meterJobUpdate,
  STATE_VERSION,
} from './serve-state.js';

/** Default listen port for `colophon serve`. */
export const SERVE_DEFAULT_PORT = 8080;
/** Largest accepted JSON body (bytes) — an HTML document, not an archive. */
export const MAX_BODY_BYTES = 2 * 1024 * 1024;
/** Jobs a tenant may have unfinished at once, queued or running. */
export const MAX_JOBS_PER_TENANT = 16;
/** How long a finished job and its PDF stay available (ms). */
export const DEFAULT_TTL_MS = 15 * 60 * 1000;
/** Most concurrent SSE event streams one tenant may hold open. */
export const MAX_EVENT_STREAMS_PER_TENANT = 4;

/** Design options a client may set. Anything else is dropped, never honored. */
export const ALLOWED_JOB_OPTIONS = [
  'selector',
  'format',
  'orientation',
  'margins',
  'contentWidth',
  'background',
  'probe',
  'outline',
  'title',
  'author',
  'subject',
  'teaser',
  'waitFor',
  'waitTimeout',
  'targetFill',
  'flow',
  'pageNumbers',
  'layout',
  'fill',
  'toc',
  'pageFooter',
  'pageHeader',
  'pageHeaderSkipFirst',
  'preset',
  'maxPages',
  'profile',
  'pdfa4',
  'pdfa4Conformance',
  'tagged2',
  'attachments',
  'einvoiceXml',
  'invoiceData',
  'einvoiceConformance',
];

/**
 * Validator paths are runtime commands the SERVER owns. A client that names
 * one is rejected (400), not silently ignored, so a tenant cannot choose a
 * binary for the host to execute.
 */
export const CLIENT_FORBIDDEN_JOB_OPTIONS = Object.freeze([
  'validatorPath',
  'facturxValidatorPath',
  'pdfxValidatorPath',
  'mustangPath',
]);

/** Validator path keys a server may configure, with their environment fallback names. */
const SERVER_VALIDATOR_KEYS = [
  ['validatorPath', 'VERAPDF'],
  ['facturxValidatorPath', 'MUSTANG'],
  ['pdfxValidatorPath', 'PDFX_VALIDATOR'],
];

/**
 * Parse `COLOPHON_KEYS` ("key:tenant,key2:tenant2") into a key→tenant map.
 * The legacy TYMPAN_KEYS name is read during the migration window.
 * Pure. A blank spec yields an empty map: no keys, no access.
 * @param {string} spec
 * @returns {Map<string, string>}
 */
export function parseApiKeys(spec) {
  const map = new Map();
  for (const pair of String(spec || '').split(',')) {
    const trimmed = pair.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf(':');
    if (idx <= 0) continue; // a key with no tenant is a misconfiguration, not a key
    map.set(trimmed.slice(0, idx).trim(), trimmed.slice(idx + 1).trim());
  }
  return map;
}

/**
 * Authorize a request from its headers.
 * The comparison is timing-safe and runs over every key, so a wrong key takes
 * the same time regardless of how much of a real key it happens to match.
 * Pure (no I/O), so the whole contract is unit-tested.
 *
 * `hashedKeys` (sha256 hex → tenant) is the persisted store's contribution:
 * records loaded from the state dir never carry plaintext, so their compare
 * happens over equal-length hex digests. A presented key is hashed once and
 * compared against each record — the same constant-time discipline as the
 * plaintext set.
 * @param {Record<string, string|undefined>} headers
 * @param {Map<string, string>} keys plaintext key → tenant (env-sourced)
 * @param {Map<string, string>} [hashedKeys] sha256 hex → tenant (store-sourced)
 * @returns {{ok: true, tenant: string}|{ok: false, reason: string}}
 */
export function authorize(headers, keys, hashedKeys) {
  const h = headers || {};
  const auth = h.authorization || h.Authorization || '';
  const bearer = /^Bearer\s+(.+)$/i.exec(String(auth));
  const presented = (bearer ? bearer[1] : h['x-api-key'] || h['X-Api-Key'] || '').trim();
  if (!presented) return { ok: false, reason: 'missing API key (Authorization: Bearer <key> or x-api-key)' };
  if ((!keys || keys.size === 0) && (!hashedKeys || hashedKeys.size === 0)) {
    return { ok: false, reason: 'this server has no API keys configured' };
  }
  const presentedBuf = Buffer.from(presented);
  const presentedHash = Buffer.from(hashKey(presented));
  let matched = null;
  if (keys) {
    for (const [key, tenant] of keys) {
      const known = Buffer.from(key);
      // Length is compared first (Buffer.compare would throw on a mismatch), but
      // the value comparison is constant-time with respect to the key bytes.
      if (known.length === presentedBuf.length && crypto.timingSafeEqual(known, presentedBuf)) matched = tenant;
    }
  }
  if (hashedKeys) {
    for (const [hash, tenant] of hashedKeys) {
      const known = Buffer.from(hash);
      if (known.length === presentedHash.length && crypto.timingSafeEqual(known, presentedHash)) matched = tenant;
    }
  }
  if (!matched) return { ok: false, reason: 'invalid API key' };
  return { ok: true, tenant: matched };
}

/**
 * Validate a job request body. Pure.
 * @param {unknown} body parsed JSON
 * @returns {{ok: true, input: {kind: 'html'|'url', value: string}, options: object}
 *   |{ok: false, status: number, error: string}}
 */
export function validateJobRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, status: 400, error: 'body must be a JSON object' };
  }
  // A path-shaped submission is refused by NAME before the generic
  // unknown-field check, so the caller gets the real reason: an API that reads
  // the server's filesystem for whoever holds a key is an SSRF primitive.
  if (body.path !== undefined || body.file !== undefined) {
    return { ok: false, status: 400, error: 'this API converts html or url, never a server file path' };
  }
  const topValidatorPaths = CLIENT_FORBIDDEN_JOB_OPTIONS.filter((k) =>
    Object.prototype.hasOwnProperty.call(body, k)
  );
  if (topValidatorPaths.length) {
    return {
      ok: false,
      status: 400,
      error: `validator paths are server-configured; remove ${topValidatorPaths.map((k) => `body.${k}`).join(', ')}`,
    };
  }
  const keys = Object.keys(body);
  const unknown = keys.filter((k) => k !== 'html' && k !== 'url' && k !== 'options');
  if (unknown.length) return { ok: false, status: 400, error: `unknown field(s): ${unknown.join(', ')}` };
  if (body.html !== undefined && body.url !== undefined) {
    return { ok: false, status: 400, error: 'send either html or url, not both' };
  }
  if (body.html !== undefined) {
    if (typeof body.html !== 'string' || !body.html.trim()) {
      return { ok: false, status: 400, error: 'html must be a non-empty string' };
    }
    const opts = validateOptions(body.options);
    if (!opts.ok) return { ok: false, status: 400, error: opts.error };
    return { ok: true, input: { kind: 'html', value: body.html }, options: opts.options };
  }
  if (body.url !== undefined) {
    if (typeof body.url !== 'string' || !/^https?:\/\//i.test(body.url)) {
      return { ok: false, status: 400, error: 'url must be an absolute http(s) URL' };
    }
    const opts = validateOptions(body.options);
    if (!opts.ok) return { ok: false, status: 400, error: opts.error };
    return { ok: true, input: { kind: 'url', value: body.url }, options: opts.options };
  }
  return { ok: false, status: 400, error: 'send html or url' };
}

/**
 * Client options only; the server owns network policy and validator commands.
 * Pure. Unknown keys are dropped; validator path keys and malformed contract
 * options are refused (400) rather than silently ignored.
 * @returns {{ok: true, options: object}|{ok: false, error: string}}
 */
function validateOptions(options) {
  if (options === undefined) return { ok: true, options: {} };
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    return { ok: true, options: {} };
  }
  for (const key of CLIENT_FORBIDDEN_JOB_OPTIONS) {
    if (Object.prototype.hasOwnProperty.call(options, key)) {
      return {
        ok: false,
        error: `validator paths are server-configured; remove options.${key}`,
      };
    }
  }
  const out = {};
  for (const [k, v] of Object.entries(options)) {
    if (!ALLOWED_JOB_OPTIONS.includes(k)) continue; // server-owned/unknown keys are dropped, never honored
    if (k === 'format' && v !== 'a4' && v !== 'letter') continue;
    if (k === 'orientation' && v !== 'portrait' && v !== 'landscape') continue;
    out[k] = v;
  }
  if (out.profile !== undefined) {
    if (typeof out.profile !== 'string' || !PROFILE_NAMES.includes(out.profile)) {
      return {
        ok: false,
        error: `profile must be one of ${PROFILE_NAMES.join(', ')} (got ${JSON.stringify(out.profile)})`,
      };
    }
  }
  if (out.einvoiceXml !== undefined) {
    if (typeof out.einvoiceXml !== 'string' || !out.einvoiceXml.trim()) {
      return { ok: false, error: 'einvoiceXml must be a non-empty string' };
    }
    if (out.invoiceData !== undefined) {
      return { ok: false, error: 'einvoiceXml and invoiceData cannot combine' };
    }
  }
  if (out.invoiceData !== undefined) {
    const v = out.invoiceData;
    if (v == null || (typeof v !== 'string' && (typeof v !== 'object' || Array.isArray(v)))) {
      return { ok: false, error: 'invoiceData must be a JSON object or a string source' };
    }
  }
  // Contract options are validated before queueing: apply the profile defaults
  // (they add claims such as pdfa4/tagged2) and run the same option validators
  // the converter uses, so bad claims/attachments/headers fail as 400s.
  try {
    const effective = applyProfile(out.profile, out);
    if (effective.pageFooter != null) {
      if (typeof effective.pageFooter !== 'string' || !effective.pageFooter.trim()) {
        return { ok: false, error: 'pageFooter must be a non-empty string' };
      }
      if (effective.flow !== true) {
        return { ok: false, error: 'pageFooter applies to flow layout only (pass flow: true or a flow profile)' };
      }
    }
    const headerSkipFirst = effective.pageHeaderSkipFirst ?? false;
    if (effective.pageHeader != null) {
      if (typeof effective.pageHeader !== 'string' || !effective.pageHeader.trim()) {
        return { ok: false, error: 'pageHeader must be a non-empty string' };
      }
      if (typeof headerSkipFirst !== 'boolean') {
        return { ok: false, error: 'pageHeaderSkipFirst must be a boolean' };
      }
      if (effective.flow !== true) {
        return { ok: false, error: 'pageHeader applies to flow layout only (pass flow: true or a flow profile)' };
      }
    } else if (headerSkipFirst === true) {
      return { ok: false, error: 'pageHeaderSkipFirst requires pageHeader' };
    } else if (effective.pageHeaderSkipFirst !== undefined && typeof effective.pageHeaderSkipFirst !== 'boolean') {
      return { ok: false, error: 'pageHeaderSkipFirst must be a boolean' };
    }
    normalizePdf2Options(effective);
    normalizePrintOptions(effective);
    if (effective.einvoice === true || effective.einvoiceXml != null || effective.invoiceData != null) {
      let einvoiceOptions = effective;
      if (effective.invoiceData != null) {
        const xml = buildCrossIndustryInvoiceXml(effective.invoiceData, {
          conformance: effective.einvoiceConformance ?? undefined,
        });
        einvoiceOptions = { ...effective, einvoice: true, einvoiceXml: xml };
      }
      normalizeEinvoiceOptions(einvoiceOptions);
    }
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
  return { ok: true, options: out };
}

/**
 * The public view of a job: no tenant, no filesystem paths, no internal fields.
 * Pure.
 */
export function publicJob(job, baseUrl = '') {
  const out = {
    id: job.id,
    status: job.status,
    createdAt: job.createdAt,
    input: job.input.kind,
    options: job.options,
  };
  if (job.startedAt) out.startedAt = job.startedAt;
  if (job.finishedAt) out.finishedAt = job.finishedAt;
  if (job.error) out.error = job.error;
  if (job.report) out.report = job.report;
  if (job.status === 'done') {
    out.pdfUrl = `${baseUrl}/v1/jobs/${job.id}/pdf`;
  }
  if (job.receiptPath) out.receiptUrl = `${baseUrl}/v1/jobs/${job.id}/receipt`;
  if (job.proofPath) out.proofUrl = `${baseUrl}/v1/jobs/${job.id}/proof`;
  if (job.progress && job.progress.length) out.progress = job.progress.slice(-5);
  return out;
}

/**
 * A bounded FIFO queue with a worker pool.
 *
 * Bounded on purpose: Chromium printing is CPU-bound, so an unbounded queue is
 * a way to make every tenant's jobs slow while the host melts. `enqueue`
 * returns false when the queue is full — counted as pending PLUS running, which
 * is what "the queue is full" means to the client that gets the 429 — and the
 * worker pool keeps at most `concurrency` jobs in flight.
 *
 * @param {object} opts { concurrency, run(job), maxQueued, onStatus(job) }
 *   `onStatus` fires after every status transition (running/done/failed) —
 *   the durable queue's journal point when serve has a state dir.
 */
export function createJobQueue({ concurrency = 2, run, maxQueued = 32, onStatus } = {}) {
  const pending = [];
  let active = 0;
  let stopped = false;
  const note = (job) => {
    if (onStatus) onStatus(job);
  };
  const waiters = [];
  const settle = () => {
    const waiting = waiters.splice(0);
    for (const resolve of waiting) resolve();
  };
  const pump = () => {
    if (stopped) return;
    while (active < concurrency && pending.length) {
      const job = pending.shift();
      active++;
      Promise.resolve()
        .then(() => {
          job.status = 'running';
          job.startedAt = new Date().toISOString();
          note(job);
          return run(job);
        })
        .then(
          (result) => {
            job.status = 'done';
            job.result = result;
            job.finishedAt = new Date().toISOString();
            note(job);
          },
          (error) => {
            job.status = 'failed';
            job.error = (error && error.message) || String(error);
            job.finishedAt = new Date().toISOString();
            note(job);
          }
        )
        .finally(() => {
          active--;
          pump();
          // Only when the queue is genuinely drained: settling on every
          // completion resolved `idle()` while other jobs were still running
          // (caught by the queue test, 2026-10-16).
          if (!active && !pending.length) settle();
        });
    }
    if (!active && !pending.length) settle();
  };
  return {
    enqueue(job) {
      if (active + pending.length >= maxQueued) return false;
      pending.push(job);
      pump();
      return true;
    },
    /**
     * Halt the pump: pending jobs stay pending (and, with a state dir, stay
     * journalled for the next start). In-flight conversions are not killed —
     * their journal row is already 'running', so a restart re-runs them.
     */
    stop() {
      stopped = true;
      settle();
    },
    /** Resolves when nothing is queued or running (tests and graceful stop). */
    idle() {
      return new Promise((resolve) => {
        waiters.push(resolve);
        pump();
      });
    },
    stats: () => ({ queued: pending.length, active }),
  };
}

/** Configure the validator commands a server owns (CLI/lib options, then env). */
function configuredServerValidators(options = {}) {
  const out = {};
  for (const [key, envName] of SERVER_VALIDATOR_KEYS) {
    const explicit = options[key] ?? (key === 'facturxValidatorPath' ? options.mustangPath : undefined);
    let value;
    if (explicit !== undefined) {
      if (typeof explicit !== 'string' || !explicit.trim()) {
        throw new Error(`${key} must be a non-empty string`);
      }
      value = explicit.trim();
    } else {
      const fromEnv = env(envName);
      value = typeof fromEnv === 'string' && fromEnv.trim() ? fromEnv.trim() : null;
    }
    if (value) out[key] = value;
  }
  if (options.validatorTimeoutMs != null) {
    const n = Number(options.validatorTimeoutMs);
    if (!Number.isFinite(n) || n <= 0) throw new Error('validatorTimeoutMs must be a positive number');
    out.validatorTimeoutMs = Math.floor(n);
  }
  return out;
}

/** Paths that must not leak into a public job report (replace with their basename). */
function validatorPathSecrets(config, workdir = null) {
  const seen = new Set();
  const secrets = [];
  const addSecret = (from, to) => {
    if (!from || seen.has(from)) return;
    seen.add(from);
    secrets.push({ from, to });
    const slashed = from.replace(/\\/g, '/');
    if (slashed !== from && !seen.has(slashed)) {
      seen.add(slashed);
      secrets.push({ from: slashed, to });
    }
    const backslashed = from.replace(/\//g, '\\');
    if (backslashed !== from && !seen.has(backslashed)) {
      seen.add(backslashed);
      secrets.push({ from: backslashed, to });
    }
  };
  for (const key of ['validatorPath', 'facturxValidatorPath', 'pdfxValidatorPath']) {
    const value = config[key];
    if (typeof value !== 'string') continue;
    if (/[\\/]/.test(value) || /\.[cm]?js$|\.jar$/i.test(value)) {
      const base = path.basename(value);
      addSecret(value, base);
      addSecret(path.resolve(value), base);
    }
  }
  if (typeof workdir === 'string' && workdir.trim()) {
    addSecret(workdir, '[workdir]');
    addSecret(path.resolve(workdir), '[workdir]');
  }
  return secrets.sort((a, b) => b.from.length - a.from.length);
}

function redactText(text, secrets) {
  let out = String(text);
  for (const secret of secrets) {
    if (out.includes(secret.from)) out = out.split(secret.from).join(secret.to);
  }
  return out;
}

function redactServerPaths(value, secrets, depth = 0) {
  if (!secrets.length || depth > 20) return value;
  if (typeof value === 'string') return redactText(value, secrets);
  if (Array.isArray(value)) return value.map((v) => redactServerPaths(v, secrets, depth + 1));
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return value;
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactServerPaths(v, secrets, depth + 1);
    return out;
  }
  return value;
}

function standardsSummaryOf(result) {
  const applied = (v) => !!(v && v.applied === true);
  return {
    tagged: applied(result.tagged) ? { applied: true, lang: result.tagged.lang ?? null } : null,
    pdfa: applied(result.pdfa)
      ? {
          applied: true,
          part: result.pdfa.part ?? null,
          conformance: result.pdfa.conformance ?? null,
          profile: result.pdfa.profile ?? null,
        }
      : null,
    pdfa4: applied(result.pdfa4)
      ? {
          applied: true,
          claim: result.pdfa4.claim ?? null,
          part: result.pdfa4.part ?? null,
          rev: result.pdfa4.rev ?? null,
          conformance: result.pdfa4.conformance ?? null,
          profile: result.pdfa4.profile ?? null,
          flavour: result.pdfa4.flavour ?? null,
        }
      : null,
    tagged2: applied(result.tagged2) ? { applied: true, lang: result.tagged2.lang ?? null } : null,
    print: applied(result.print)
      ? {
          applied: true,
          standard: result.print.standard ?? null,
          pdfx: result.print.pdfx ?? null,
          pages: result.print.pages ?? null,
          preflight: result.print.preflight
            ? { ok: result.print.preflight.ok === true, findings: result.print.preflight.findings ?? [] }
            : null,
          imposition: result.print.imposition ?? null,
        }
      : null,
    einvoice: applied(result.einvoice)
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
  };
}

/**
 * Build the public job report, including the applied standards tails and the
 * validator claim/verdict record (also on a failed gate, so the reason is
 * inspectable through GET /v1/jobs/:id).
 */
function buildServeJobReport(result, sizeBytes, fallbackProfile = null) {
  const standardsValidation = result.standardsValidation ?? null;
  const claims = standardsValidation && Array.isArray(standardsValidation.claims)
    ? standardsValidation.claims
    : [];
  const verdict = standardsValidation
    ? {
        gate: standardsValidation.gate ?? 'fail-closed',
        ok: standardsValidation.ok === true,
        validator: standardsValidation.validator ?? null,
        claims,
        findings: standardsValidation.findings ?? [],
        error: standardsValidation.error ?? null,
        preflight: standardsValidation.preflight ?? null,
        ...(standardsValidation.preflightOnly ? { preflightOnly: true } : {}),
        ...(standardsValidation.additionalValidators
          ? { additionalValidators: standardsValidation.additionalValidators }
          : {}),
      }
    : null;
  return {
    pages: result.quality?.pages ?? null,
    sizeBytes,
    qualityLine: result.quality ? formatQualityLine(result.quality) : null,
    quality: result.quality ?? null,
    verification: result.verification ? { ok: result.verification.ok } : null,
    profile: result.profile || fallbackProfile || 'web',
    standards: standardsSummaryOf(result),
    standardsValidation,
    claims,
    verdict,
    pdfa4: result.pdfa4 ?? null,
    tagged2: result.tagged2 ?? null,
  };
}

/**
 * Start the API server.
 * @param {object} options
 *   port?: number                 0 picks a free port
 *   keys?: Map<string,string>     key → tenant (default: parse COLOPHON_KEYS)
 *   concurrency?: number          jobs in flight (default COLOPHON_SERVE_CONCURRENCY or 2)
 *   ttlMs?: number                retention for finished jobs
 *   maxJobsPerTenant?: number
 *   maxEventStreamsPerTenant?: number  open SSE streams allowed per tenant (default 4)
 *   convertImpl?: Function        injected for tests (default: the real convert)
 *   workdir?: string              where result PDFs live
 *   stateDir?: string             opt-in durable state (keys, job journal, meter)
 *   offline?: boolean             server-owned network policy
 *   validatorPath?: string        server-configured veraPDF-compatible command
 *   facturxValidatorPath?: string server-configured Mustangproject command
 *   pdfxValidatorPath?: string    server-configured PDF/X validator command
 *   validatorTimeoutMs?: number   validator timeout for server-run gates
 * @returns {Promise<{url, port, close(), jobs: Map, stats(), queue(), meter()}>}
 */
export async function createServeServer(options = {}) {
  const state = options.stateDir ? openServeState(options.stateDir) : null;
  const keys = options.keys || parseApiKeys(env('KEYS'));
  // The persisted store contributes hashed records; env-configured keys are
  // also written to it (hashed, idempotently) so a configured key stays valid
  // across restarts, which is the point of a durable key store.
  const hashedKeys = new Map();
  if (state) {
    for (const rec of state.loadKeys()) hashedKeys.set(rec.hash, rec.tenant);
    for (const [secret, tenant] of keys) {
      const hash = hashKey(secret);
      const existing = state.loadKeys().find((r) => r.hash === hash);
      if (existing && existing.tenant !== tenant) {
        state.revokeKey(hash);
        state.addKey(hash, tenant);
      } else {
        state.addKey(hash, tenant);
      }
      hashedKeys.set(hash, tenant);
    }
  }
  const concurrency = Number(options.concurrency ?? env('SERVE_CONCURRENCY') ?? 2);
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const maxJobsPerTenant = options.maxJobsPerTenant ?? MAX_JOBS_PER_TENANT;
  const maxBody = options.maxBodyBytes ?? MAX_BODY_BYTES;
  const requestedEventStreams = Number(options.maxEventStreamsPerTenant ?? MAX_EVENT_STREAMS_PER_TENANT);
  const maxEventStreamsPerTenant =
    Number.isFinite(requestedEventStreams) && requestedEventStreams >= 1
      ? Math.floor(requestedEventStreams)
      : MAX_EVENT_STREAMS_PER_TENANT;
  const convertImpl = options.convertImpl || convert;
  const serverValidators = configuredServerValidators(options);
  // With a state dir the payloads ARE the durable store: submitted HTML and
  // result PDFs sit beside the journal and survive the process.
  const workdir =
    options.workdir ||
    (state ? path.join(state.dir, 'payloads') : fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-serve-')));
  const validatorSecrets = validatorPathSecrets(serverValidators, workdir);
  const ownsWorkdir = !options.workdir && !state;
  const jobs = new Map();
  const meter = state ? state.loadMeter() : { version: STATE_VERSION, tenants: {} };

  const meterRowFor = (tenant) => ({ ...emptyMeterRow(), ...(meter.tenants[tenant] || {}) });
  const meterPersist = () => {
    if (state) state.saveMeter(meter);
  };

  // SSE event streams: tenant-bounded, job-scoped, closed on job deletion,
  // TTL expiry, terminal status, and server shutdown. Event payloads use the
  // public job view and stored progress event names only (never server paths).
  const activeStreams = new Set();
  const streamsByJob = new Map();
  const streamCountByTenant = new Map();

  const writeSse = (res, event, data) => {
    if (res.writableEnded || res.destroyed) return false;
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      return true;
    } catch {
      return false;
    }
  };

  const removeStream = (entry) => {
    if (entry.closed) return;
    entry.closed = true;
    activeStreams.delete(entry);
    const set = streamsByJob.get(entry.jobId);
    if (set) {
      set.delete(entry);
      if (!set.size) streamsByJob.delete(entry.jobId);
    }
    const count = (streamCountByTenant.get(entry.tenant) || 1) - 1;
    if (count > 0) streamCountByTenant.set(entry.tenant, count);
    else streamCountByTenant.delete(entry.tenant);
  };

  const openJobEvents = (job, res) => {
    const terminal = job.status === 'done' || job.status === 'failed';
    const entry = {
      jobId: job.id,
      tenant: job.tenant,
      res,
      closed: false,
      write(event, data) {
        if (this.closed) return false;
        const ok = writeSse(res, event, data);
        if (!ok) removeStream(entry);
        return ok;
      },
      end() {
        if (!res.writableEnded && !res.destroyed) res.end();
        removeStream(entry);
      },
    };
    activeStreams.add(entry);
    streamCountByTenant.set(job.tenant, (streamCountByTenant.get(job.tenant) || 0) + 1);
    if (!terminal) {
      let set = streamsByJob.get(job.id);
      if (!set) {
        set = new Set();
        streamsByJob.set(job.id, set);
      }
      set.add(entry);
    }
    const cleanup = () => removeStream(entry);
    res.on('close', cleanup);
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.flushHeaders?.();
    entry.write('status', publicJob(job, ''));
    for (const progressEvent of job.progress.slice(-5)) {
      entry.write('progress', { id: job.id, event: progressEvent, status: job.status });
    }
    if (terminal) {
      entry.write(job.status === 'done' ? 'done' : 'failed', publicJob(job, ''));
      entry.end();
    }
  };

  const broadcastProgress = (job, event) => {
    const text = typeof event === 'string' ? event : String(event);
    job.progress.push(text);
    const set = streamsByJob.get(job.id);
    if (!set || !set.size) return;
    const payload = { id: job.id, event: text, status: job.status };
    for (const entry of [...set]) entry.write('progress', payload);
  };

  const broadcastStatus = (job) => {
    const set = streamsByJob.get(job.id);
    if (!set || !set.size) return;
    const payload = publicJob(job, '');
    for (const entry of [...set]) entry.write('status', payload);
    if (job.status === 'done' || job.status === 'failed') {
      const terminal = job.status === 'done' ? 'done' : 'failed';
      for (const entry of [...set]) {
        entry.write(terminal, payload);
        entry.end();
      }
    }
  };

  const closeJobStreams = (jobId, reason) => {
    const set = streamsByJob.get(jobId);
    if (!set || !set.size) return;
    for (const entry of [...set]) {
      entry.write('closed', { id: jobId, reason });
      entry.end();
    }
  };

  const closeAllStreams = (reason) => {
    for (const entry of [...activeStreams]) {
      entry.write('closed', { id: entry.jobId, reason });
      entry.end();
    }
  };

  const runJob = async (job) => {
    const out = path.join(workdir, `${job.id}.pdf`);
    const input = job.input.kind === 'html' ? job.htmlPath : job.input.value;
    let result;
    try {
      result = await convertImpl(input, {
        ...job.options,
        // Server-owned validator commands win (and clients cannot name one).
        ...serverValidators,
        out,
        // The server's policy, never the client's: no allowlist, no file access.
        offline: !!options.offline,
        _noLocalAssets: true,
        verify: true,
        onProgress: (event) => broadcastProgress(job, event),
      });
    } catch (e) {
      throw new Error(redactText(e && e.message ? e.message : String(e), validatorSecrets));
    }
    let stats = null;
    try {
      stats = fs.statSync(out);
    } catch {
      stats = null;
    }
    if (stats) job.pdfPath = out;
    // The receipt and proof sheet are generated from the finished artifact
    // BEFORE any verification throw, so a failed-verification job still has
    // its evidence available through /receipt and /proof. Both are redacted
    // before the proof is built so no server path enters either artifact.
    let artifacts = null;
    let artifactError = null;
    if (stats) {
      try {
        const receiptResult = result && typeof result === 'object'
          ? { ...result, master: result.master || out }
          : { master: out };
        const builtReceipt = buildReceipt(receiptResult, {
          input: job.input && typeof job.input.value === 'string' ? job.input.value : null,
        });
        const receipt = redactServerPaths(builtReceipt, validatorSecrets);
        const receiptText = JSON.stringify(receipt, null, 2) + '\n';
        const proofBytes = await buildProofSheetPdf(receipt);
        const receiptPath = path.join(workdir, `${job.id}.receipt.json`);
        const proofPath = path.join(workdir, `${job.id}.proof.pdf`);
        fs.writeFileSync(receiptPath, receiptText);
        fs.writeFileSync(proofPath, proofBytes);
        job.receiptPath = receiptPath;
        job.proofPath = proofPath;
        artifacts = {
          pdf: {
            sha256: receipt.output.sha256,
            bytes: receipt.output.bytes,
            pages: receipt.output.pages,
          },
          receipt: { sha256: sha256Hex(receiptText), bytes: Buffer.byteLength(receiptText) },
          proof: { sha256: sha256Hex(proofBytes), bytes: proofBytes.length },
        };
      } catch (e) {
        artifactError = redactText(e && e.message ? e.message : String(e), validatorSecrets);
      }
    }
    const report = redactServerPaths(
      {
        ...buildServeJobReport(result, stats ? stats.size : null, job.options.profile || null),
        ...(artifacts ? { artifacts } : {}),
        ...(artifactError ? { artifactsError: artifactError } : {}),
      },
      validatorSecrets
    );
    // Record the report before any failure throw: a failed standards gate or
    // verification still has to expose its claims/verdict through GET /jobs/:id.
    job.report = report;
    // A job that converts but fails its own verification is a FAILED job: the
    // API's contract is a verified PDF, not merely a PDF.
    if (result.verification && result.verification.ok === false) {
      const sv = result.standardsValidation;
      if (sv && sv.ok === false) {
        const reason = redactText(sv.error || 'standards validation failed', validatorSecrets);
        throw new Error(`verification failed: standards validation failed: ${reason}`);
      }
      const failed = (result.verification.outputs || []).find((o) => o.pagesOk === false || o.probeOk === false);
      throw new Error(
        redactText(
          `verification failed${failed ? ` for ${path.basename(failed.file)} (${failed.pages}/${failed.expected} pages)` : ''}`,
          validatorSecrets
        )
      );
    }
    return job.report;
  };

  const queue = createJobQueue({
    concurrency,
    run: runJob,
    maxQueued: maxJobsPerTenant * 4,
    // The journal point: every transition is written (or the in-memory meter
    // is bumped and persisted) before the next state is observable.
    onStatus(job) {
      const row = meterRowFor(job.tenant);
      if (job.status === 'done' || job.status === 'failed') {
        meter.tenants[job.tenant] = meterJobUpdate(row, job, job.report);
        meterPersist();
      }
      if (state) state.saveJob(job);
      broadcastStatus(job);
    },
  });

  // Restart recovery: rebuild the map from the journal, re-queue incomplete
  // work (a 'running' job is re-run — at-least-once, and the conversion is
  // idempotent for its inputs), and fail honestly what lost its bytes.
  if (state) {
    for (const persisted of state.loadJobs()) {
      const job = { ...persisted, progress: [], htmlPath: null, pdfPath: null, receiptPath: null, proofPath: null };
      if (job.input && job.input.kind === 'html') {
        if (state.payloadExists(job.id, 'html')) job.htmlPath = state.payloadPath(job.id, 'html');
        else if (job.status === 'queued' || job.status === 'running') {
          job.status = 'failed';
          job.finishedAt = new Date().toISOString();
          job.error = 'payload lost on restart (submitted html was not on disk)';
          state.saveJob(job);
        }
      }
      if (state.payloadExists(job.id, 'pdf')) job.pdfPath = state.payloadPath(job.id, 'pdf');
      if (job.status === 'done' && !job.pdfPath) {
        job.status = 'failed';
        job.error = job.error || 'result lost on restart (the PDF was not on disk)';
        state.saveJob(job);
      }
      // Receipt/proof files restore with the artifact they describe; a failed
      // verification job keeps its PDF (and evidence) across a restart.
      if (job.pdfPath && (job.status === 'done' || job.status === 'failed')) {
        if (state.payloadExists(job.id, 'receipt.json')) job.receiptPath = state.payloadPath(job.id, 'receipt.json');
        if (state.payloadExists(job.id, 'proof.pdf')) job.proofPath = state.payloadPath(job.id, 'proof.pdf');
      }
      jobs.set(job.id, job);
    }
    for (const job of jobs.values()) {
      if (job.status === 'queued' || job.status === 'running') {
        job.status = 'queued';
        queue.enqueue(job);
      }
    }
  }

  const countFor = (tenant) => [...jobs.values()].filter((j) => j.tenant === tenant).length;
  // The ceiling is on work in hand. Counting finished jobs too locked a tenant
  // out for the whole retention period after `maxJobsPerTenant` conversions.
  const activeFor = (tenant) => [...jobs.values()].filter((j) => j.tenant === tenant && !j.finishedAt).length;
  const dropJob = (id, job, reason) => {
    closeJobStreams(id, reason);
    removeJobFiles(job);
    jobs.delete(id);
    if (state) state.dropJob(id);
  };
  // Results still take disk, so the oldest finished ones go first once a
  // tenant holds eight times its ceiling.
  const trimRetained = (tenant) => {
    const finished = [...jobs.entries()]
      .filter(([, j]) => j.tenant === tenant && j.finishedAt)
      .sort((a, b) => Date.parse(a[1].finishedAt) - Date.parse(b[1].finishedAt));
    for (const [id, job] of finished.slice(0, Math.max(0, finished.length - maxJobsPerTenant * 8))) {
      dropJob(id, job, 'expired');
    }
  };
  const removeJobFiles = (job) => {
    for (const file of [job.pdfPath, job.htmlPath, job.receiptPath, job.proofPath]) {
      if (file && fs.existsSync(file)) fs.rmSync(file, { force: true });
    }
  };
  const sweep = () => {
    const now = Date.now();
    for (const [id, job] of jobs) {
      if (!job.finishedAt) continue;
      if (now - Date.parse(job.finishedAt) < ttlMs) continue;
      dropJob(id, job, 'expired');
    }
  };
  const sweeper = setInterval(sweep, Math.max(1000, Math.floor(ttlMs / 4)));
  sweeper.unref?.();

  const json = (res, status, body) => {
    const text = JSON.stringify(body, null, 2);
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(text),
      'cache-control': 'no-store',
    });
    res.end(text);
  };

  // Reads a bounded body. On overflow it stops HOLDING the bytes but keeps
  // consuming them: destroying the socket here would hand the client a
  // connection error instead of the 413 it earned (and leave it unable to read
  // the reason). Memory stays bounded because the chunks are dropped.
  const readBody = (req) =>
    new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      let tooLarge = false;
      req.on('data', (chunk) => {
        if (tooLarge) return;
        size += chunk.length;
        if (size > maxBody) {
          tooLarge = true;
          chunks.length = 0;
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(tooLarge ? { tooLarge: true } : { text: Buffer.concat(chunks).toString('utf8') }));
      req.on('error', reject);
    });

  const server = http.createServer(async (req, res) => {
    // The request URL is parsed INSIDE the handler try: one unauthenticated
    // request with a malformed Host header used to crash the whole server
    // (exit 1, reproduced) because this construction sat above the try/catch.
    try {
      let url;
      try {
        url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      } catch {
        return json(res, 400, { error: 'malformed request target or Host header' });
      }
      const route = url.pathname;
      if (route === '/healthz') {
        const stats = queue.stats();
        json(res, 200, { ok: true, queued: stats.queued, active: stats.active, jobs: jobs.size });
        return;
      }
      if (!route.startsWith('/v1/')) {
        json(res, 404, { error: 'not found', hint: 'GET /healthz, GET /v1/me, POST /v1/jobs, GET /v1/jobs/:id, GET /v1/jobs/:id/pdf, GET /v1/jobs/:id/receipt, GET /v1/jobs/:id/proof, GET /v1/jobs/:id/events' });
        return;
      }

      // Read live: a revocation written by `serve keys revoke` refuses the
      // very next request. The file is a handful of rows; one read per
      // request is cheaper than a restart to rotate a key.
      const effectiveHashed = state
        ? new Map(state.loadKeys().map((r) => [r.hash, r.tenant]))
        : hashedKeys;
      const auth = authorize(req.headers, keys, effectiveHashed);
      if (!auth.ok) {
        res.setHeader('www-authenticate', 'Bearer realm="colophon"');
        json(res, 401, { error: auth.reason });
        return;
      }

      if (route === '/v1/me' && req.method === 'GET') {
        json(res, 200, {
          tenant: auth.tenant,
          jobs: countFor(auth.tenant),
          activeJobs: activeFor(auth.tenant),
          maxJobs: maxJobsPerTenant,
          concurrency,
          retentionMs: ttlMs,
          meter: meterRowFor(auth.tenant),
          engine: process.version,
        });
        return;
      }

      if (route === '/v1/jobs' && req.method === 'POST') {
        trimRetained(auth.tenant);
        if (activeFor(auth.tenant) >= maxJobsPerTenant) {
          json(res, 429, { error: `too many unfinished jobs for this tenant (${maxJobsPerTenant})`, hint: 'wait for a job to finish' });
          return;
        }
        const raw = await readBody(req);
        if (raw.tooLarge) {
          json(res, 413, { error: `request body too large (limit ${maxBody} bytes)` });
          return;
        }
        let body;
        try {
          body = raw.text ? JSON.parse(raw.text) : {};
        } catch {
          json(res, 400, { error: 'body is not valid JSON' });
          return;
        }
        const valid = validateJobRequest(body);
        if (!valid.ok) {
          json(res, valid.status, { error: valid.error });
          return;
        }
        const id = crypto.randomUUID();
        const job = {
          id,
          tenant: auth.tenant,
          status: 'queued',
          createdAt: new Date().toISOString(),
          input: { kind: valid.input.kind, value: valid.input.kind === 'url' ? valid.input.value : '[html]' },
          options: valid.options,
          progress: [],
          htmlPath: null,
          pdfPath: null,
          receiptPath: null,
          proofPath: null,
        };
        if (valid.input.kind === 'html') {
          // Materialize the submitted HTML in the server's own workdir: the
          // converter takes a path, and this keeps the tenant's bytes out of
          // every other request's way.
          job.htmlPath = path.join(workdir, `${id}.html`);
          fs.writeFileSync(job.htmlPath, valid.input.value);
          job.input.bytes = Buffer.byteLength(valid.input.value);
        }
        jobs.set(id, job);
        const row = meterRowFor(auth.tenant);
        meter.tenants[auth.tenant] = { ...row, submitted: row.submitted + 1 };
        meterPersist();
        if (state) state.saveJob(job);
        if (!queue.enqueue(job)) {
          jobs.delete(id);
          if (state) state.dropJob(id);
          json(res, 503, { error: 'queue is full', hint: 'retry shortly' });
          return;
        }
        json(res, 202, publicJob(job, ''));
        return;
      }

      const match = /^\/v1\/jobs\/([^/]+)(\/(pdf|receipt|proof|events))?$/.exec(route);
      if (match) {
        const job = jobs.get(match[1]);
        // 404 rather than 403 for another tenant's job: whether an id exists is
        // itself information, and it is not this tenant's.
        if (!job || job.tenant !== auth.tenant) {
          json(res, 404, { error: 'no such job' });
          return;
        }
        const resource = match[2] ? match[2].slice(1) : null;
        if (resource) {
          if (req.method !== 'GET') {
            json(res, 405, { error: 'use GET' });
            return;
          }
          if (resource === 'events') {
            if ((streamCountByTenant.get(auth.tenant) || 0) >= maxEventStreamsPerTenant) {
              json(res, 429, {
                error: `too many open event streams for this tenant (${maxEventStreamsPerTenant})`,
                hint: 'close an existing stream or retry shortly',
              });
              return;
            }
            openJobEvents(job, res);
            return;
          }
          if (resource === 'pdf') {
            if (job.status !== 'done' || !job.pdfPath || !fs.existsSync(job.pdfPath)) {
              json(res, 409, { error: `job is ${job.status}`, status: job.status });
              return;
            }
            const bytes = fs.readFileSync(job.pdfPath);
            res.writeHead(200, {
              'content-type': 'application/pdf',
              'content-length': bytes.length,
              'cache-control': 'no-store',
            });
            res.end(bytes);
            return;
          }
          // Receipt and proof exist for a finished artifact, including a
          // failed-verification job; queued/running or a conversion error with
          // no artifact answers 409 like the PDF route.
          const artifactPath = resource === 'receipt' ? job.receiptPath : job.proofPath;
          const finished = job.status === 'done' || job.status === 'failed';
          if (!finished || !artifactPath || !fs.existsSync(artifactPath)) {
            json(res, 409, { error: `job is ${job.status}`, status: job.status });
            return;
          }
          const bytes = fs.readFileSync(artifactPath);
          res.writeHead(200, {
            'content-type': resource === 'receipt' ? 'application/json; charset=utf-8' : 'application/pdf',
            'content-length': bytes.length,
            'cache-control': 'no-store',
          });
          res.end(bytes);
          return;
        }
        if (req.method === 'GET') {
          json(res, 200, publicJob(job, ''));
          return;
        }
        if (req.method === 'DELETE') {
          closeJobStreams(job.id, 'deleted');
          removeJobFiles(job);
          jobs.delete(job.id);
          if (state) state.dropJob(job.id);
          json(res, 200, { id: job.id, deleted: true });
          return;
        }
        json(res, 405, { error: 'use GET or DELETE' });
        return;
      }

      json(res, 404, {
        error: 'not found',
        hint: 'GET /v1/me, POST /v1/jobs, GET /v1/jobs/:id, GET /v1/jobs/:id/pdf, GET /v1/jobs/:id/receipt, GET /v1/jobs/:id/proof, GET /v1/jobs/:id/events',
      });
    } catch (e) {
      const status = e && e.status ? e.status : 500;
      json(res, status, { error: (e && e.message) || String(e) });
    }
  });

  const port = options.port ?? SERVE_DEFAULT_PORT;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, options.host || '127.0.0.1', resolve);
  });

  return {
    url: `http://${options.host || '127.0.0.1'}:${server.address().port}`,
    port: server.address().port,
    jobs,
    stats: () => ({ ...queue.stats(), jobs: jobs.size, tenants: new Set([...jobs.values()].map((j) => j.tenant)).size }),
    queue: () => queue,
    /** Meter summary for one tenant (or all). Read-only; the file is the record. */
    meter: (tenant) => (tenant ? meterRowFor(tenant) : Object.fromEntries(Object.keys(meter.tenants).map((t) => [t, meterRowFor(t)]))),
    async close() {
      clearInterval(sweeper);
      queue.stop();
      closeAllStreams('server-close');
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeIdleConnections?.();
      });
      // A temp workdir is the server's to clean; an operator-named state dir is
      // NOT: its journal is what makes the next start a restart, not a reset.
      if (ownsWorkdir) fs.rmSync(workdir, { recursive: true, force: true });
    },
  };
}

/** The geometry a job will be converted at, for documentation and tests. */
export function jobGeometry(options = {}) {
  return resolveGeometry(options);
}

/** Retention policy summary, so a deploy can log what it is promising. */
export function servePolicy(options = {}) {
  return {
    concurrency: Number(options.concurrency ?? env('SERVE_CONCURRENCY') ?? 2),
    ttlMs: options.ttlMs ?? DEFAULT_TTL_MS,
    maxJobsPerTenant: options.maxJobsPerTenant ?? MAX_JOBS_PER_TENANT,
    maxBodyBytes: options.maxBodyBytes ?? MAX_BODY_BYTES,
    maxEventStreamsPerTenant: options.maxEventStreamsPerTenant ?? MAX_EVENT_STREAMS_PER_TENANT,
    offline: !!options.offline,
    stateDir: options.stateDir ?? null,
  };
}
