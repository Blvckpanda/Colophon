/**
 * acid.test.mjs — Paged Media Acid Test corpus, checker, scorecard and CLI guards.
 *
 * Everything except the final optional conversion is hermetic (no Chromium, no
 * network). The browser-backed case skips cleanly when Chromium is unavailable,
 * like the rest of the suite.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  ACID_CATEGORIES,
  ACID_CATEGORY_NAMES,
  ACID_CORPUS_VERSION,
  ACID_ENGINES,
  ACID_PLANNED_PROFILES,
  ACID_PROFILES,
  ACID_SCHEMA,
  ACID_SCORECARD_SCHEMA,
  ACID_ZIP_BOMB_PLACEHOLDER,
  acidCorpusHash,
  acidCorpusManifest,
  acidExitCode,
  acidEnvironmentPin,
  buildAcidCorpus,
  buildAcidScorecard,
  evaluateAcidChecks,
  findChromium,
  formatAcidReport,
  formatAcidScorecard,
  materializeAcidHtml,
  runAcid,
  writeAcidCorpus,
  writeAcidScorecard,
} from '../src/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'bin', 'colophon.js');

function runCli(args, cwd) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
}

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('acid corpus: versioned, deterministic, unique ids, full coverage', () => {
  const cases = buildAcidCorpus();
  assert.ok(Array.isArray(cases));
  assert.equal(cases.length, 30);
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length, 'case ids are unique');
  assert.equal(ACID_SCHEMA, 'colophon-paged-media-acid');
  assert.equal(typeof ACID_CORPUS_VERSION, 'string');
  assert.ok(ACID_CORPUS_VERSION.length > 0);
  assert.deepEqual(Object.keys(ACID_CATEGORIES).sort(), [...ACID_CATEGORY_NAMES].sort());
  assert.deepEqual(
    [...new Set(cases.map((c) => c.category))].sort(),
    [...ACID_CATEGORY_NAMES].sort(),
    'every declared category has at least one case'
  );

  const hazards = new Set(cases.flatMap((c) => c.hazards));
  for (const hazard of [
    'grid',
    'flex',
    'container-queries',
    'shadow-dom',
    'variable-fonts',
    'canvas',
    'margin-boxes',
    'named-pages',
    'footnotes',
    'cross-references',
    'toc-convergence',
    'columns',
    'widows-orphans',
    'rtl',
    'bidi',
    'cjk',
    'vertical-writing',
    'indic-shaping',
    'pdf-ua',
    'pdf-a',
    'pdf-x',
    'factur-x',
    'ssrf',
    'zip-bombs',
    'hostile-fonts',
    'long-documents',
    'big-tables',
  ]) {
    assert.ok(hazards.has(hazard), `corpus covers hazard ${hazard}`);
  }

  for (const c of cases) {
    assert.ok(c.html.startsWith('<!DOCTYPE html>'), `${c.id} is a document`);
    assert.ok(c.html.includes('<main>'), `${c.id} has a content container`);
    assert.ok(c.engines.length > 0, `${c.id} declares engines`);
    for (const engine of c.engines) assert.ok(ACID_ENGINES.includes(engine), `${c.id}: known engine ${engine}`);
    assert.ok(ACID_PROFILES.includes(c.profile), `${c.id}: known profile ${c.profile}`);
    assert.ok(Array.isArray(c.checks), `${c.id}: checks array`);
    assert.ok(c.hazards.length > 0, `${c.id}: hazards`);
    if (c.id === 'security-ssrf') {
      assert.equal(c.options.offline, false, 'the SSRF case runs with the default network policy');
      assert.match(c.html, /169\.254\.169\.254/);
      assert.match(c.html, /127\.0\.0\.1/);
    } else {
      assert.notEqual(c.options.offline, false, `${c.id} is offline by construction`);
      assert.doesNotMatch(c.html, /https?:\/\//i, `${c.id} has no remote fetchable URL`);
    }
  }
  for (const profile of ACID_PLANNED_PROFILES) {
    const plannedCase = cases.find((c) => c.profile === profile && c.planned === true);
    assert.ok(plannedCase, `planned profile ${profile} has a case`);
    assert.match(plannedCase.plannedReason, /milestone 6/, `planned profile ${profile} names its milestone`);
  }
  const pdfx = cases.find((c) => c.id === 'standards-pdfx4');
  assert.equal(pdfx.profile, 'print');
  assert.notEqual(pdfx.planned, true, 'the print profile is no longer planned');
  assert.ok(pdfx.checks.some((ch) => ch.type === 'standard' && ch.value === 'print'));
  const facturx = cases.find((c) => c.id === 'standards-facturx');
  assert.equal(facturx.profile, 'einvoice');
  assert.notEqual(facturx.planned, true, 'the einvoice profile is no longer planned');
  assert.match(facturx.options.einvoiceXml, /CrossIndustryInvoice/);
  assert.ok(facturx.checks.some((ch) => ch.type === 'standard' && ch.value === 'einvoice'));
  const shadow = cases.find((c) => c.id === 'css-shadow-dom');
  assert.ok(shadow.checks.some((ch) => ch.known), 'shadow DOM carries a documented known gap');
  const canvas = cases.find((c) => c.id === 'css-canvas');
  assert.ok(canvas.checks.some((ch) => ch.type === 'imagesMin' && ch.known));
});

test('acid corpus: hash and emitted corpus track content', () => {
  const cases = buildAcidCorpus();
  const hash = acidCorpusHash(cases);
  assert.match(hash, /^[0-9a-f]{16}$/);
  assert.equal(hash, acidCorpusHash(buildAcidCorpus()));
  assert.equal(acidCorpusHash([...cases].reverse()), hash, 'hash is order-independent');

  const mutated = buildAcidCorpus();
  mutated[0].html += '\n<!-- changed -->';
  assert.notEqual(acidCorpusHash(mutated), hash, 'a changed document changes the hash');
  const renamed = buildAcidCorpus();
  renamed[0].id = 'renamed';
  assert.notEqual(acidCorpusHash(renamed), hash, 'a renamed case changes the hash');

  const dir = tempDir('colophon-acid-corpus-');
  try {
    const emitted = writeAcidCorpus(dir);
    assert.equal(emitted.count, cases.length);
    assert.equal(emitted.version, ACID_CORPUS_VERSION);
    assert.equal(emitted.hash, hash);
    const manifestPath = path.join(dir, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.schema, ACID_SCHEMA);
    assert.equal(manifest.version, ACID_CORPUS_VERSION);
    assert.equal(manifest.hash, hash);
    assert.equal(manifest.cases.length, cases.length);
    for (const entry of manifest.cases) {
      assert.equal(entry.html, undefined, 'manifest keeps metadata, not HTML bodies');
      assert.ok(fs.existsSync(path.join(dir, entry.file)), `${entry.file} was emitted`);
    }
    // Zip-bomb placeholder expands to a real gzip payload of exactly 4.2 MB.
    const materialized = materializeAcidHtml(cases.find((c) => c.id === 'security-zip-bomb'));
    assert.ok(!materialized.includes(ACID_ZIP_BOMB_PLACEHOLDER), 'placeholder is replaced');
    const match = /var b64 = '([A-Za-z0-9+/=]+)'/.exec(materialized);
    assert.ok(match, 'the emitted zip-bomb document embeds a base64 gzip payload');
    const inflated = zlib.gunzipSync(Buffer.from(match[1], 'base64'));
    assert.equal(inflated.length, 4_200_000);
    assert.equal(acidCorpusManifest(cases).hash, hash);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('acid checks: every check type is evaluated honestly', () => {
  const ok = evaluateAcidChecks(
    [
      { type: 'text', value: 'acid marker' },
      { type: 'pattern', value: '[\\u0900-\\u097f]' },
      { type: 'minPages', value: 1 },
      { type: 'maxPages', value: 3 },
      { type: 'minBytes', value: 100 },
      { type: 'landscape', value: true },
      { type: 'imagesMin', value: 1 },
      { type: 'blockedMin', value: 2 },
      { type: 'blockedReasons', pattern: 'private' },
      { type: 'tocStable', value: true },
      { type: 'standard', value: 'tagged2' },
    ],
    {
      text: 'prefix ACID\u2003MARKER suffix नमस्ते',
      pages: 2,
      bytes: 500,
      landscape: true,
      images: 2,
      blocked: 3,
      blockedDetails: [
        { url: 'http://169.254.169.254/x', reason: 'private/metadata network' },
        { url: 'file:///favicon.ico', reason: 'file:// read' },
      ],
      toc: { stable: true, entries: 3, iterations: 2 },
      standards: { tagged2: { applied: true } },
    }
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.failed.length, 0);
  assert.equal(ok.knownGapOnly, false);

  const known = evaluateAcidChecks(
    [
      { type: 'text', value: 'present' },
      { type: 'text', value: 'missing', known: 'documented gap' },
    ],
    { text: 'present' }
  );
  assert.equal(known.ok, false);
  assert.equal(known.failedKnown, 1);
  assert.equal(known.failedUnexpected, 0);
  assert.equal(known.knownGapOnly, true);
  assert.match(known.failed[0].detail, /missing/);

  const unexpected = evaluateAcidChecks(
    [{ type: 'text', value: 'missing' }, { type: 'text', value: 'also-missing', known: 'gap' }],
    { text: 'present' }
  );
  assert.equal(unexpected.knownGapOnly, false);
  assert.equal(unexpected.failedUnexpected, 1);

  const failure = evaluateAcidChecks([{ type: 'doesNotExist' }], {});
  assert.equal(failure.ok, false);
  assert.match(failure.failed[0].detail, /unknown check type/);

  const badReasons = evaluateAcidChecks(
    [{ type: 'blockedReasons', pattern: 'private' }],
    { blockedDetails: [{ url: 'http://10.0.0.1/a', reason: 'offline mode' }] }
  );
  assert.equal(badReasons.ok, false);
});

test('acid scorecard: per-engine/profile grouping, pins, reasons and exit policy', () => {
  const runs = [
    {
      runId: 'css-grid:section:web',
      id: 'css-grid',
      category: 'modern-css',
      title: 'CSS Grid',
      hazards: ['grid'],
      engine: 'section',
      profile: 'web',
      planned: false,
      status: 'pass',
      reason: null,
      knownGap: false,
      checks: [],
      pages: 1,
      bytes: 1000,
      durationMs: 10,
    },
    {
      runId: 'css-shadow-dom:flow:web',
      id: 'css-shadow-dom',
      category: 'modern-css',
      title: 'Shadow DOM',
      hazards: ['shadow-dom'],
      engine: 'flow',
      profile: 'web',
      planned: false,
      status: 'fail',
      reason: 'text(css) not found',
      knownGap: true,
      checks: [],
      pages: 1,
      bytes: 1000,
      durationMs: 12,
    },
    {
      runId: 'standards-pdfx4:flow:print',
      id: 'standards-pdfx4',
      category: 'standards',
      title: 'PDF/X-4',
      hazards: ['pdf-x'],
      engine: 'flow',
      profile: 'print',
      planned: true,
      status: 'skip',
      reason: 'profile "print" planned for milestone 6',
      knownGap: false,
      checks: [],
      pages: null,
      bytes: null,
      durationMs: 0,
    },
  ];
  const environment = {
    colophon: '9.9.9',
    node: 'v20.0.0',
    platform: 'linux x64',
    os: 'linux 6.8 x64',
    playwright: { pinned: '1.2.3', installed: '1.2.3', exact: true },
    chromium: { available: true, version: '123.0.0.0', executable: 'chrome', error: null },
    validator: { name: 'veraPDF', command: 'verapdf', available: false, version: null, rawVersion: null, error: 'missing' },
  };
  const report = buildAcidScorecard({
    runs,
    environment,
    corpus: { schema: ACID_SCHEMA, version: ACID_CORPUS_VERSION, hash: 'deadbeefdeadbeef', cases: 30 },
  });
  assert.equal(report.schema, ACID_SCORECARD_SCHEMA);
  assert.equal(report.summary.cases, 3);
  assert.equal(report.summary.pass, 1);
  assert.equal(report.summary.fail, 1);
  assert.equal(report.summary.skip, 1);
  assert.equal(report.summary.knownGapFailures, 1);
  assert.equal(report.summary.unexpectedFailures, 0);
  assert.equal(report.status, 'known-gaps');
  assert.deepEqual(
    report.scorecards.map((sc) => `${sc.engine}/${sc.profile}:${sc.status}`),
    ['section/web:pass', 'flow/web:known-gaps', 'flow/print:skip']
  );
  assert.match(report.environmentPin, /colophon@9\.9\.9/);
  assert.match(report.environmentPin, /validator:unavailable/);
  assert.equal(acidExitCode(report), 0, 'known-gap failures do not fail the default exit code');
  assert.equal(acidExitCode(report, { strict: true }), 1, '--strict promotes known-gap failures');
  assert.equal(acidExitCode({ ...report, fatal: 'no Chromium' }), 1);

  const unexpected = buildAcidScorecard({
    runs: [{ ...runs[1], knownGap: false }],
    environment,
    corpus: report.corpus,
  });
  assert.equal(unexpected.summary.unexpectedFailures, 1);
  assert.equal(acidExitCode(unexpected), 1);

  const markdown = formatAcidScorecard(report);
  assert.match(markdown, /# Paged Media Acid Test scorecard/);
  assert.match(markdown, /deadbeefdeadbeef/);
  assert.match(markdown, /Pinned environment/);
  assert.match(markdown, /css-shadow-dom/);
  assert.match(markdown, /known gap/);
  assert.match(markdown, /standards-pdfx4/);
  assert.match(markdown, /profile "print"/);
  assert.match(markdown, /milestone 6/);
  assert.doesNotMatch(markdown, /NaN/);
  const consoleReport = formatAcidReport(report);
  assert.match(consoleReport, /acid: known-gaps/);
  assert.match(consoleReport, /\[skip\] standards-pdfx4/);
  assert.equal(acidEnvironmentPin(environment).includes('chromium@123.0.0.0'), true);

  const dir = tempDir('colophon-acid-scorecard-');
  try {
    const written = writeAcidScorecard(report, { dir });
    assert.ok(written.json && fs.existsSync(written.json));
    assert.ok(written.markdown && fs.existsSync(written.markdown));
    const parsed = JSON.parse(fs.readFileSync(written.json, 'utf8'));
    assert.equal(parsed.schema, ACID_SCORECARD_SCHEMA);
    const mdFile = path.join(dir, 'custom.md');
    const written2 = writeAcidScorecard(report, { markdown: mdFile });
    assert.ok(fs.existsSync(written2.markdown));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('acid CLI: help, list, emit and filter validation need no browser', () => {
  const help = runCli(['--help'], ROOT);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /colophon acid/);
  assert.match(help.stdout, /--scorecard-dir/);
  assert.match(help.stdout, /--emit/);

  const list = runCli(['acid', '--list'], ROOT);
  assert.equal(list.status, 0, list.stderr);
  const lines = list.stdout.trim().split('\n');
  assert.equal(lines.length, 30);
  assert.ok(lines.some((l) => l.startsWith('css-grid\tmodern-css')));
  assert.ok(lines.some((l) => l.startsWith('standards-pdfx4\t')));
  assert.ok(lines.some((l) => l.startsWith('standards-facturx\t')));
  assert.ok(!lines.some((l) => /\tplanned$/.test(l)), 'no profile is planned any more');
  assert.ok(lines.some((l) => l.startsWith('security-ssrf\t')));

  const listJson = runCli(['acid', '--list', '--json'], ROOT);
  assert.equal(listJson.status, 0, listJson.stderr);
  const manifest = JSON.parse(listJson.stdout);
  assert.equal(manifest.schema, ACID_SCHEMA);
  assert.equal(manifest.cases.length, 30);
  assert.equal(manifest.hash, acidCorpusHash(buildAcidCorpus()));

  const emitDir = tempDir('colophon-acid-emit-');
  try {
    const emitted = runCli(['acid', '--emit', emitDir, '--quiet'], ROOT);
    assert.equal(emitted.status, 0, emitted.stderr);
    assert.ok(fs.existsSync(path.join(emitDir, 'manifest.json')));
    assert.ok(fs.existsSync(path.join(emitDir, 'css-grid.html')));
    assert.equal(fs.readdirSync(emitDir).filter((f) => f.endsWith('.html')).length, 30);
  } finally {
    fs.rmSync(emitDir, { recursive: true, force: true });
  }

  for (const [args, pattern] of [
    [['acid', '--engine', 'bogus'], /--engine must be one of/],
    [['acid', '--profile', 'bogus'], /acid --profile must be one of/],
    [['acid', '--case', 'nope'], /--case must name known acid cases/],
    [['acid', '--category', 'nope'], /--category must be one of/],
    [['acid', '--limit', '0'], /--limit expects a positive integer/],
  ]) {
    const r = runCli(args, ROOT);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stderr}`);
    assert.match(r.stderr, pattern);
  }
});

test('acid CLI: einvoice reports honest skips when validators are missing', () => {
  const missing = path.join(ROOT, 'no-such-validator');
  const r = runCli(
    ['acid', '--profile', 'einvoice', '--validator', missing, '--facturx-validator', missing, '--json'],
    ROOT
  );
  assert.equal(r.status, 0, r.stderr);
  const report = JSON.parse(r.stdout);
  assert.equal(report.schema, ACID_SCORECARD_SCHEMA);
  assert.equal(report.runs.length, 1);
  assert.equal(report.runs[0].id, 'standards-facturx');
  assert.equal(report.runs[0].status, 'skip');
  assert.equal(report.runs[0].engine, 'flow');
  assert.equal(report.runs[0].profile, 'einvoice');
  assert.match(report.runs[0].reason, /validators required for profile "einvoice"/);
  assert.match(report.environmentPin, /facturx:unavailable/);
  assert.equal(report.scorecards[0].status, 'skip');
  assert.equal(report.summary.skip, 1);
  assert.equal(report.fatal, null);
});

test(
  'acid runner: one real case converts and scores (browser-backed)',
  { skip: !findChromium() ? 'Chromium not available' : false },
  async () => {
    const report = await runAcid({ caseIds: ['css-grid'], engines: ['section'] });
    assert.equal(report.schema, ACID_SCORECARD_SCHEMA);
    assert.equal(report.runs.length, 1);
    const run = report.runs[0];
    assert.equal(run.id, 'css-grid');
    assert.equal(run.status, 'pass', run.reason || 'no reason');
    assert.ok(run.pages >= 1);
    assert.ok(run.bytes > 0);
    assert.ok(report.environment.chromium.version, 'Chromium version is recorded');
    assert.equal(report.scorecards.length, 1);
    assert.equal(report.scorecards[0].engine, 'section');
    assert.equal(report.scorecards[0].profile, 'web');
    assert.equal(report.scorecards[0].status, 'pass');
    assert.equal(acidExitCode(report), 0);
  }
);
