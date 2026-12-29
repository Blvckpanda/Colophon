/**
 * validator.js — fail-closed external standards validation (veraPDF CLI).
 *
 * `archive4` (PDF/A-4 / 4f / 4e) and `accessible2` (PDF/UA-2) — including
 * their combined claims — are validated against a real veraPDF installation
 * after the artifact's finishing passes. The gate is fail-closed:
 *
 *   - the command comes from `options.validatorPath`, then `COLOPHON_VERAPDF`
 *     (legacy `TYMPAN_VERAPDF`), then `verapdf` on PATH;
 *   - the validator version must be recorded (from `--version`, falling back
 *     to the report's core release details);
 *   - each requested flavour runs with `-f <flavour> --format xml <file>`;
 *   - exit 0 + `<validationReport isCompliant="true">` is a pass; exit 1,
 *     an unparseable report, a missing binary, a timeout, or another exit code
 *     is a failure;
 *   - every failed `rule` from the report becomes an exact finding
 *     (specification, clause, testNumber, description, object, test,
 *     failedChecks, contexts) recorded in the result and receipt.
 *
 * Results carry no wall-clock timestamps, so receipts stay deterministic for a
 * fixed validator version and artifact.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { env } from './brand.js';

export const VALIDATOR_NAME = 'veraPDF';
export const FACTURX_VALIDATOR_NAME = 'Mustangproject';
export const PDFX_VALIDATOR_NAME = 'PDF/X validator';
export const DEFAULT_VALIDATOR_TIMEOUT_MS = 120000;

/** Resolve the validator command: option, env fallback, then PATH. */
export function resolveValidatorCommand(options = {}) {
  const explicit = options.validatorPath || env('VERAPDF');
  return explicit ? String(explicit) : 'verapdf';
}

/** Resolve the Factur-X (Mustangproject) command: option, env, then PATH. */
export function resolveFacturxCommand(options = {}) {
  const explicit = options.facturxValidatorPath || options.mustangPath || env('MUSTANG');
  return explicit ? String(explicit) : 'mustang';
}

/** Resolve the optional external PDF/X validator command (null when unset). */
export function resolvePdfxCommand(options = {}) {
  const explicit = options.pdfxValidatorPath || env('PDFX_VALIDATOR');
  return explicit ? String(explicit) : null;
}

/** Build the claim/flavour list for a normalized PDF 2.0 option set. */
export function claimsForPdf2(pdf2) {
  if (!pdf2) return [];
  const claims = [];
  if (pdf2.pdfa4) {
    const conformance = pdf2.pdfa4Conformance === '4f'
      ? '4f'
      : pdf2.pdfa4Conformance === '4e'
        ? '4e'
        : '4';
    claims.push({
      claim: conformance === '4f' ? 'PDF/A-4f' : conformance === '4e' ? 'PDF/A-4e' : 'PDF/A-4',
      flavour: conformance,
    });
  }
  if (pdf2.tagged2) claims.push({ claim: 'PDF/UA-2', flavour: 'ua2' });
  return claims;
}

/** Extract a dotted version from `verapdf --version` output (or report text). */
export function parseVersionOutput(text) {
  const clean = String(text || '').trim();
  if (!clean) return null;
  const m = /(?:^|[^\d.])v?(\d+\.\d+(?:\.\d+){0,3})(?![\d.])/.exec(clean);
  return m ? m[1] : null;
}

function decodeXml(value) {
  return String(value == null ? '' : value)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseAttrs(source) {
  const out = {};
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(String(source || '')))) {
    out[m[1]] = decodeXml(m[2] !== undefined ? m[2] : m[3]);
  }
  return out;
}

function tagText(inner, tag) {
  const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = re.exec(inner);
  if (!m) return null;
  return decodeXml(m[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim() || null;
}

function extractFailedChecks(ruleBody) {
  const checks = [];
  const re = /<check\b([^>]*)>([\s\S]*?)<\/check>/gi;
  let m;
  while ((m = re.exec(ruleBody))) {
    const attrs = parseAttrs(m[1]);
    if (attrs.status && attrs.status !== 'failed') continue;
    const contexts = [];
    const ctxRe = /<context>([\s\S]*?)<\/context>/gi;
    let c;
    while ((c = ctxRe.exec(m[2]))) {
      const text = decodeXml(c[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
      if (text) contexts.push(text);
    }
    checks.push({ status: attrs.status || 'failed', contexts });
  }
  return checks;
}

/**
 * Parse a veraPDF XML validation report. Pure.
 * @param {string} xml report stdout
 * @returns {object} parsed report, or `{ parsed: false, error }`
 */
export function parseVeraPdfXml(xml) {
  const text = String(xml || '');
  const reportMatch = /<validationReport\b([^>]*)>([\s\S]*?)<\/validationReport>/i.exec(text);
  if (!reportMatch) return { parsed: false, error: 'no validationReport element in validator output' };
  const attrs = parseAttrs(reportMatch[1]);
  if (attrs.isCompliant !== 'true' && attrs.isCompliant !== 'false') {
    return { parsed: false, error: 'validationReport lacks an isCompliant boolean' };
  }
  const compliant = attrs.isCompliant === 'true';
  const body = reportMatch[2];
  const detailsMatch = /<details\b([^>]*)\/?>/i.exec(body);
  const detailAttrs = detailsMatch ? parseAttrs(detailsMatch[1]) : {};
  const counts = {
    passedRules: Number(detailAttrs.passedRules) || 0,
    failedRules: Number(detailAttrs.failedRules) || 0,
    passedChecks: Number(detailAttrs.passedChecks) || 0,
    failedChecks: Number(detailAttrs.failedChecks) || 0,
  };
  const findings = [];
  const ruleRe = /<rule\b([^>]*)>([\s\S]*?)<\/rule>/gi;
  let r;
  while ((r = ruleRe.exec(body))) {
    const ra = parseAttrs(r[1]);
    const failedChecks = Number(ra.failedChecks) || 0;
    if (ra.status !== 'failed' && failedChecks === 0) continue;
    const checks = extractFailedChecks(r[2]);
    findings.push({
      specification: ra.specification || null,
      clause: ra.clause || null,
      testNumber: ra.testNumber || null,
      status: ra.status || 'failed',
      passedChecks: Number(ra.passedChecks) || 0,
      failedChecks,
      description: tagText(r[2], 'description'),
      object: tagText(r[2], 'object'),
      test: tagText(r[2], 'test'),
      contexts: checks.flatMap((c) => c.contexts),
    });
  }
  let reportVersion = null;
  const buildRe = /<releaseDetails\b([^>]*)\/?>/gi;
  let b;
  while ((b = buildRe.exec(text))) {
    const ba = parseAttrs(b[1]);
    if (ba.version) {
      if (!reportVersion || ba.id === 'core') reportVersion = ba.version;
    }
  }
  return {
    parsed: true,
    compliant,
    profileName: attrs.profileName || null,
    statement: attrs.statement || null,
    counts,
    findings,
    version: reportVersion,
  };
}

function resolveWindowsBatchFile(command) {
  if (process.platform !== 'win32') return null;
  if (/\.(bat|cmd)$/i.test(command)) {
    return fs.existsSync(command) ? path.resolve(command) : null;
  }
  if (/[\\/]/.test(command) || /\.[^\\/]+$/.test(command)) return null;
  const exts = (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((ext) => ext.trim())
    .filter(Boolean);
  const dirs = (process.env.PATH || '')
    .split(path.delimiter)
    .map((d) => d.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${command}${ext}`);
      if (fs.existsSync(candidate)) {
        return /\.(bat|cmd)$/i.test(ext) ? path.resolve(candidate) : null;
      }
    }
  }
  return null;
}

function quoteCmdToken(value) {
  const text = String(value);
  if (/[\r\n\0%]/.test(text)) {
    throw new Error('validator argument contains unsupported control or percent character');
  }
  return `"${text.replace(/"/g, '""')}"`;
}

export function buildWindowsBatchCommand(batchFile, args) {
  const parts = [batchFile, ...args].map(quoteCmdToken);
  return {
    file: process.env.ComSpec || 'cmd.exe',
    spawnArgs: ['/d', '/v:off', '/s', '/c', `"${parts.join(' ')}"`],
  };
}

function runProcess(command, args, timeoutMs) {
  // A `.js`/`.mjs`/`.cjs` validatorPath runs under the current Node runtime
  // (useful for test doubles and local harnesses without an executable bit);
  // a `.jar` runs under `java -jar`; on Windows, `.bat`/`.cmd` wrappers
  // (including veraPDF's `verapdf.bat`) run through `cmd.exe /d /v:off /s /c`
  // with verbatim quoting because Node rejects direct `.bat`/`.cmd` spawns
  // with EINVAL; everything else is spawned directly.
  const looksLikePath = /[\\/]/.test(command) || /\.[cm]?js$|\.jar$|\.(bat|cmd)$/i.test(command);
  if (looksLikePath && !fs.existsSync(command)) {
    return { ok: false, error: `validator command not found: ${command}`, status: null, stdout: '', stderr: '' };
  }
  const jar = /\.jar$/i.test(command);
  const jsScript = /\.[cm]?js$/i.test(command) && fs.existsSync(command);
  const winBatch = !jar && !jsScript ? resolveWindowsBatchFile(command) : null;
  let file;
  let spawnArgs;
  let spawnOpts = {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  };
  if (jar) {
    file = 'java';
    spawnArgs = ['-jar', path.resolve(command), ...args];
  } else if (jsScript) {
    file = process.execPath;
    spawnArgs = [path.resolve(command), ...args];
  } else if (winBatch) {
    try {
      const cmd = buildWindowsBatchCommand(winBatch, args);
      file = cmd.file;
      spawnArgs = cmd.spawnArgs;
      spawnOpts = { ...spawnOpts, windowsVerbatimArguments: true };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err), status: null, stdout: '', stderr: '' };
    }
  } else {
    file = command;
    spawnArgs = args;
  }
  const res = spawnSync(file, spawnArgs, spawnOpts);
  if (res.error) {
    const code = res.error.code || '';
    const message =
      code === 'ENOENT'
        ? `validator command not found: ${command}`
        : res.error.message || String(res.error);
    return { ok: false, error: message, status: null, stdout: res.stdout || '', stderr: res.stderr || '' };
  }
  return {
    ok: true,
    error: null,
    status: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
  };
}

/**
 * Probe whether the configured validator is usable, without validating an
 * artifact. Used by the Paged Media Acid Test to report an honest skip for
 * validator-gated profiles instead of pretending to run them.
 * @param {object} [options] { validatorPath?, validatorTimeoutMs? }
 * @returns {{name: string, command: string, available: boolean, version: string|null,
 *   rawVersion: string|null, error: string|null}}
 */
export function probeValidator(options = {}) {
  const command = resolveValidatorCommand(options);
  const timeoutMs =
    Number.isFinite(options.validatorTimeoutMs) && options.validatorTimeoutMs > 0
      ? Math.floor(options.validatorTimeoutMs)
      : DEFAULT_VALIDATOR_TIMEOUT_MS;
  const res = runProcess(command, ['--version'], timeoutMs);
  if (!res.ok) {
    return {
      name: VALIDATOR_NAME,
      command,
      available: false,
      version: null,
      rawVersion: null,
      error: res.error || 'validator command could not be started',
    };
  }
  const combined = `${res.stdout}\n${res.stderr}`.trim();
  const rawVersion = combined.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || null;
  const version = res.status === 0 ? parseVersionOutput(combined) : null;
  let error = null;
  if (res.status !== 0) error = `validator version check exited with code ${res.status}`;
  else if (!version) error = `validator version not reported${rawVersion ? `: ${rawVersion}` : ''}`;
  return {
    name: VALIDATOR_NAME,
    command,
    available: res.status === 0 && version != null,
    version,
    rawVersion,
    error,
  };
}

/**
 * Run veraPDF for the given claims against one finished PDF. Synchronous (the
 * validator is an external CLI process); fail-closed on every error path.
 *
 * @param {string} file finished master PDF
 * @param {Array<{claim: string, flavour: string}>} claims non-empty
 * @param {object} [options] { validatorPath?, validatorTimeoutMs? }
 * @returns {object} validation record for result/receipt
 */
export function validateWithVeraPdf(file, claims, options = {}) {
  const command = resolveValidatorCommand(options);
  const timeoutMs =
    Number.isFinite(options.validatorTimeoutMs) && options.validatorTimeoutMs > 0
      ? Math.floor(options.validatorTimeoutMs)
      : DEFAULT_VALIDATOR_TIMEOUT_MS;
  const list = Array.isArray(claims) ? claims : [];
  const versionRes = runProcess(command, ['--version'], timeoutMs);
  let rawVersion = null;
  let version = null;
  if (versionRes.ok && versionRes.status === 0) {
    const combined = `${versionRes.stdout}\n${versionRes.stderr}`.trim();
    rawVersion = combined.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || null;
    version = parseVersionOutput(combined);
  }

  const results = [];
  for (const spec of list) {
    const result = {
      claim: spec.claim,
      flavour: spec.flavour,
      ok: false,
      compliant: null,
      profileName: null,
      statement: null,
      counts: null,
      findings: [],
      exitCode: null,
      error: null,
    };
    const res = runProcess(command, ['-f', spec.flavour, '--format', 'xml', file], timeoutMs);
    result.exitCode = res.status;
    if (!res.ok) {
      result.error = res.error;
      results.push(result);
      continue;
    }
    const parsed = parseVeraPdfXml(res.stdout);
    if (!parsed.parsed) {
      result.error = `${parsed.error}${res.status != null ? ` (exit ${res.status})` : ''}`;
      results.push(result);
      continue;
    }
    if (!version && parsed.version) {
      version = parsed.version;
      rawVersion = `${VALIDATOR_NAME} ${parsed.version}`;
    }
    result.compliant = parsed.compliant;
    result.profileName = parsed.profileName;
    result.statement = parsed.statement;
    result.counts = parsed.counts;
    result.findings = parsed.findings;
    if (res.status !== 0 && res.status !== 1) {
      result.error = `validator exited with code ${res.status}`;
    } else if (parsed.compliant !== true) {
      result.error = parsed.statement || `not compliant with ${spec.claim}`;
    } else if (res.status !== 0) {
      result.error = `validator reported compliant but exited with code ${res.status}`;
    }
    result.ok = result.error == null && parsed.compliant === true && res.status === 0;
    results.push(result);
  }

  const errors = [];
  if (!version) {
    if (!versionRes.ok) errors.push(versionRes.error || 'validator version check failed');
    else if (versionRes.status !== 0) errors.push(`validator version check exited with code ${versionRes.status}`);
    else errors.push(`validator version not reported${rawVersion ? `: ${rawVersion}` : ''}`);
  }
  for (const r of results) {
    if (!r.ok) errors.push(`${r.claim}: ${r.error || 'validation failed'}`);
  }
  const ok = version != null && results.length > 0 && results.every((r) => r.ok);
  return {
    gate: 'fail-closed',
    ok,
    validator: { name: VALIDATOR_NAME, version, rawVersion },
    claims: results,
    findings: results.flatMap((r) =>
      r.findings.map((f) => ({ ...f, claim: r.claim, flavour: r.flavour }))
    ),
    error: ok ? null : errors.join('; ') || 'validator did not pass',
  };
}

/* ------------------------------------------- Factur-X (Mustangproject) */

function elementMessages(xml, tagNames) {
  const messages = [];
  const names = Array.isArray(tagNames) ? tagNames : [tagNames];
  for (const tag of names) {
    const re = new RegExp(`<${tag}\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/${tag}>)`, 'gi');
    let m;
    while ((m = re.exec(xml))) {
      const attrs = parseAttrs(m[1]);
      const inner = m[2] != null ? decodeXml(m[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim() : '';
      const text = (attrs.message || attrs.msg || inner || '').trim();
      if (text) messages.push(text);
    }
  }
  return messages;
}

/**
 * Parse a Mustangproject CLI validation report XML. Pure and lenient about
 * wrapper namespaces while failing closed on a missing/invalid verdict.
 * @param {string} xml report stdout
 * @returns {object} parsed report, or `{ parsed: false, error }`
 */
export function parseMustangXml(xml) {
  const text = String(xml || '');
  const root = /<(?:[A-Za-z_][\w.-]*:)?validation\b([^>]*)>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?validation>/i.exec(text);
  if (!root) return { parsed: false, error: 'no validation element in Mustangproject output' };
  const body = root[2];
  const summaryMatch = /<(?:[A-Za-z_][\w.-]*:)?summary\b([^>]*)\/?>/i.exec(body);
  const summaryAttrs = summaryMatch ? parseAttrs(summaryMatch[1]) : {};
  let status = summaryAttrs.status || null;
  if (!status) {
    const statusTag = /<(?:[A-Za-z_][\w.-]*:)?status\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?status>/i.exec(body);
    if (statusTag) status = decodeXml(statusTag[1].replace(/<[^>]+>/g, ' ')).trim();
  }
  if (!status) return { parsed: false, error: 'validation lacks a summary status' };
  const valid = status.trim().toLowerCase() === 'valid';
  const errors = elementMessages(body, 'error');
  const warnings = elementMessages(body, ['warning', 'warn']);
  const notices = elementMessages(body, 'notice');
  const validatorMatch = /<(?:[A-Za-z_][\w.-]*:)?validator\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?validator>)/i.exec(text);
  let version = null;
  if (validatorMatch) {
    const va = parseAttrs(validatorMatch[1]);
    if (va.version) version = va.version;
    else if (validatorMatch[2]) version = parseVersionOutput(validatorMatch[2]);
  }
  const findings = [
    ...errors.map((message) => ({ severity: 'error', code: 'facturx-error', message, description: message })),
    ...warnings.map((message) => ({ severity: 'warning', code: 'facturx-warning', message, description: message })),
    ...notices.map((message) => ({ severity: 'warning', code: 'facturx-notice', message, description: message })),
  ];
  return {
    parsed: true,
    valid,
    status: status.trim(),
    version,
    errors,
    warnings,
    notices,
    findings,
  };
}

/**
 * Probe the Mustangproject CLI binary. Real Mustang-CLI prints its version on
 * `--help` (exit 0) and rejects a bare `--version` (it expects an argument);
 * test doubles and wrapper scripts may answer `--version` instead.
 */
function probeMustangBinary(command, timeoutMs) {
  const helpRes = runProcess(command, ['--help'], timeoutMs);
  if (helpRes.ok && helpRes.status === 0) {
    const combined = `${helpRes.stdout}\n${helpRes.stderr}`.trim();
    if (!/<(?:[A-Za-z_][\w.-]*:)?validation\b/i.test(combined)) {
      return helpRes;
    }
  }
  return runProcess(command, ['--version'], timeoutMs);
}

/**
 * Probe the configured Mustangproject CLI without validating an artifact.
 * @param {object} [options] { facturxValidatorPath?, validatorTimeoutMs? }
 */
export function probeFacturxValidator(options = {}) {
  const command = resolveFacturxCommand(options);
  const timeoutMs =
    Number.isFinite(options.validatorTimeoutMs) && options.validatorTimeoutMs > 0
      ? Math.floor(options.validatorTimeoutMs)
      : DEFAULT_VALIDATOR_TIMEOUT_MS;
  const res = probeMustangBinary(command, timeoutMs);
  if (!res.ok) {
    return {
      name: FACTURX_VALIDATOR_NAME,
      command,
      available: false,
      version: null,
      rawVersion: null,
      error: res.error || 'validator command could not be started',
    };
  }
  const combined = `${res.stdout}\n${res.stderr}`.trim();
  const rawVersion = combined.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || null;
  const version = parseVersionOutput(combined);
  const available = res.status === 0;
  return {
    name: FACTURX_VALIDATOR_NAME,
    command,
    available,
    version,
    rawVersion,
    error: available ? null : `validator version check exited with code ${res.status}`,
  };
}

/**
 * Run the mandatory Factur-X validation (Mustangproject CLI) against one
 * finished PDF. Fail-closed on missing binary, timeout, unparseable XML,
 * non-zero exit or an invalid summary verdict.
 * @param {string} file finished master PDF
 * @param {object} [options] { facturxValidatorPath?, validatorTimeoutMs? }
 * @returns {object} validation record for result/receipt
 */
export function validateWithFacturx(file, options = {}) {
  const command = resolveFacturxCommand(options);
  const timeoutMs =
    Number.isFinite(options.validatorTimeoutMs) && options.validatorTimeoutMs > 0
      ? Math.floor(options.validatorTimeoutMs)
      : DEFAULT_VALIDATOR_TIMEOUT_MS;
  const versionRes = probeMustangBinary(command, timeoutMs);
  let rawVersion = null;
  let version = null;
  if (versionRes.ok && versionRes.status === 0) {
    const combined = `${versionRes.stdout}\n${versionRes.stderr}`.trim();
    rawVersion = combined.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || null;
    version = parseVersionOutput(combined);
  }
  const res = runProcess(
    command,
    ['--no-notices', '--action', 'validate', '--source', file],
    timeoutMs
  );
  const record = {
    gate: 'fail-closed',
    ok: false,
    validator: { name: FACTURX_VALIDATOR_NAME, version, rawVersion },
    claim: 'Factur-X',
    flavour: 'factur-x',
    valid: null,
    status: null,
    errors: [],
    notices: [],
    findings: [],
    exitCode: res.status,
    error: null,
  };
  if (!res.ok) {
    record.error = res.error || 'validator command could not be started';
    return record;
  }
  const output = /<(?:[A-Za-z_][\w.-]*:)?validation\b/i.test(res.stdout) ? res.stdout : res.stderr;
  const parsed = parseMustangXml(output);
  if (!parsed.parsed) {
    record.error = `${parsed.error}${res.status != null ? ` (exit ${res.status})` : ''}`;
    return record;
  }
  if (!version && parsed.version) {
    version = parsed.version;
    rawVersion = `${FACTURX_VALIDATOR_NAME} ${parsed.version}`;
    record.validator = { name: FACTURX_VALIDATOR_NAME, version, rawVersion };
  }
  record.valid = parsed.valid;
  record.status = parsed.status;
  record.errors = parsed.errors;
  record.notices = parsed.notices;
  record.findings = parsed.findings;
  if (res.status !== 0 && res.status !== 1) {
    record.error = `validator exited with code ${res.status}`;
  } else if (parsed.valid !== true) {
    record.error = parsed.errors[0] || `validator reported status "${parsed.status}"`;
  } else if (res.status !== 0) {
    record.error = `validator reported valid but exited with code ${res.status}`;
  }
  record.ok = record.error == null && parsed.valid === true && res.status === 0;
  return record;
}

/* ------------------------------------------------ optional PDF/X gate */

/**
 * Run an optional external PDF/X validator, when configured (option
 * `pdfxValidatorPath` or `COLOPHON_PDFX_VALIDATOR`). The contract is
 * `<cmd> --validate <file> --standard <PDF/X-4|PDF/X-6>`, exit 0 = pass.
 * When no command is configured the built-in preflight is the gate and this
 * returns `{ configured: false, ok: true, skipped: true }`.
 * @param {string} file finished master PDF
 * @param {string} standard 'PDF/X-4' | 'PDF/X-6'
 * @param {object} [options] { pdfxValidatorPath?, validatorTimeoutMs? }
 */
export function validateWithPdfx(file, standard, options = {}) {
  const command = resolvePdfxCommand(options);
  if (!command) {
    return {
      configured: false,
      gate: 'fail-closed',
      ok: true,
      skipped: true,
      standard,
      validator: { name: PDFX_VALIDATOR_NAME, version: null, rawVersion: null },
      findings: [],
      exitCode: null,
      error: null,
    };
  }
  const timeoutMs =
    Number.isFinite(options.validatorTimeoutMs) && options.validatorTimeoutMs > 0
      ? Math.floor(options.validatorTimeoutMs)
      : DEFAULT_VALIDATOR_TIMEOUT_MS;
  let version = null;
  let rawVersion = null;
  const versionRes = runProcess(command, ['--version'], timeoutMs);
  if (versionRes.ok && versionRes.status === 0) {
    const combined = `${versionRes.stdout}\n${versionRes.stderr}`.trim();
    rawVersion = combined.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || null;
    version = parseVersionOutput(combined);
  }
  const res = runProcess(command, ['--validate', file, '--standard', standard], timeoutMs);
  const record = {
    configured: true,
    gate: 'fail-closed',
    ok: false,
    skipped: false,
    standard,
    validator: { name: PDFX_VALIDATOR_NAME, version, rawVersion },
    findings: [],
    exitCode: res.status,
    error: null,
  };
  if (!res.ok) {
    record.error = res.error || 'validator command could not be started';
    record.findings.push({
      severity: 'error',
      claim: standard,
      code: 'pdfx-validator',
      description: record.error,
      detail: null,
    });
    return record;
  }
  if (res.status !== 0) {
    const output = `${res.stdout}\n${res.stderr}`
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    record.error = `validator exited with code ${res.status}${output ? `: ${output}` : ''}`;
    record.findings.push({
      severity: 'error',
      claim: standard,
      code: 'pdfx-validator',
      description: record.error,
      detail: { exitCode: res.status },
    });
    return record;
  }
  record.ok = true;
  return record;
}
