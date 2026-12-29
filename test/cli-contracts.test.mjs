/**
 * cli-contracts.test.mjs — CLI acceptance/rejection of the new contract flags.
 * Usage errors exit 2 before any browser launch, so these tests need no Chromium.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'bin', 'colophon.js');
const LEGACY = path.join(ROOT, 'bin', 'tympan.js');

function withInput(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-cli-contracts-'));
  try {
    const file = path.join(dir, 'doc.html');
    fs.writeFileSync(file, '<main><section><p>contract fixture</p></section></main>');
    return fn(dir, file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function run(args, cwd) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
}

test('CLI: --help names the new commands and contract flags', () => {
  withInput((dir) => {
    const r = run(['--help'], dir);
    assert.equal(r.status, 0, r.stderr);
    for (const needle of ['Usage: colophon', 'colophon bundle', 'colophon replay', '--profile', '--max-pages', '--receipt', '--proof', '--bundle-out', '--allow-engine-mismatch', '--host', 'colophon lint', 'colophon test', 'colophon preview', 'colophon serve', '--page-header']) {
      assert.ok(r.stdout.includes(needle), `help should mention ${needle}`);
    }
  });
});

test('CLI: legacy tympan shim runs the same CLI', () => {
  withInput((dir) => {
    const r = spawnSync(process.execPath, [LEGACY, '--help'], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Usage: colophon/);
  });
});

test('CLI: unknown profile is a usage error (exit 2)', () => {
  withInput((dir, file) => {
    const r = run([file, '--profile', 'pdfx'], dir);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--profile must be one of web\|document\|accessible\|archive/);
  });
});

test('CLI: running page footer is flow-only and validates its value', () => {
  withInput((dir, file) => {
    const noFlow = run([file, '--page-footer', 'Footer {page}'], dir);
    assert.equal(noFlow.status, 2);
    assert.match(noFlow.stderr, /--page-footer \(and a preset running footer\) applies to --flow only/);

    const missing = run([file, '--flow', '--page-footer'], dir);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /missing value for --page-footer/);

    const empty = run([file, '--flow', '--page-footer='], dir);
    assert.equal(empty.status, 2);
    assert.match(empty.stderr, /--page-footer expects a non-empty string/);
  });
});

test('CLI: running page header is flow-only and validates value and skip flag', () => {
  withInput((dir, file) => {
    const noFlow = run([file, '--page-header', 'Header {page}'], dir);
    assert.equal(noFlow.status, 2);
    assert.match(noFlow.stderr, /--page-header applies to --flow only/);

    const missing = run([file, '--flow', '--page-header'], dir);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /missing value for --page-header/);

    const empty = run([file, '--flow', '--page-header='], dir);
    assert.equal(empty.status, 2);
    assert.match(empty.stderr, /--page-header expects a non-empty string/);

    const skipNoHeader = run([file, '--flow', '--skip-first-page-header'], dir);
    assert.equal(skipNoHeader.status, 2);
    assert.match(skipNoHeader.stderr, /--skip-first-page-header requires --page-header/);
  });
});

test('CLI: accessible profile refuses deck layout', () => {
  withInput((dir, file) => {
    const r = run([file, '--profile', 'accessible', '--layout', 'deck'], dir);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--tagged applies to --flow only/);
  });
});

test('CLI: archive + tagged is refused (one XMP claim)', () => {
  withInput((dir, file) => {
    const r = run([file, '--profile', 'archive', '--tagged'], dir);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--pdfa and --tagged cannot combine/);
  });
});

test('CLI: flow-forcing profile refuses --layout auto', () => {
  withInput((dir, file) => {
    for (const profile of ['document', 'accessible', 'archive', 'archive4e']) {
      const r = run([file, '--profile', profile, '--layout', 'auto'], dir);
      assert.equal(r.status, 2, `${profile}: ${r.stderr}`);
      assert.match(r.stderr, /requires flow layout; it cannot combine with --layout auto/);
    }
  });
});

test('CLI: page budget requires verification', () => {
  withInput((dir, file) => {
    const r = run([file, '--max-pages', '2', '--no-verify'], dir);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--max-pages requires verification/);
  });
});

test('CLI: bad page budget value is a usage error', () => {
  withInput((dir, file) => {
    const r = run([file, '--max-pages', '0'], dir);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--max-pages expects a positive integer/);
  });
});

test('CLI: fit flags validate before any browser launch', () => {
  withInput((dir, file) => {
    const missingBudget = run([file, '--fit-template', path.join(dir, 'template.html')], dir);
    assert.equal(missingBudget.status, 2);
    assert.match(missingBudget.stderr, /--fit-template requires --max-pages/);

    const missingTemplate = run([file, '--max-pages', '2', '--fit-slot', 'x'], dir);
    assert.equal(missingTemplate.status, 2);
    assert.match(missingTemplate.stderr, /--fit-slot requires --fit-template/);

    const noFile = run([file, '--max-pages', '2', '--fit-template', path.join(dir, 'missing.html')], dir);
    assert.equal(noFile.status, 2);
    assert.match(noFile.stderr, /--fit-template not found/);
  });
});

test('CLI: PDF 2.0 flags validate before any browser launch', () => {
  withInput((dir, file) => {
    const pdfa4Deck = run([file, '--pdfa4'], dir);
    assert.equal(pdfa4Deck.status, 2);
    assert.match(pdfa4Deck.stderr, /--pdfa4 applies to --flow only/);

    const pdfa4eDeck = run([file, '--pdfa4e'], dir);
    assert.equal(pdfa4eDeck.status, 2);
    assert.match(pdfa4eDeck.stderr, /--pdfa4e applies to --flow only/);

    const pdfa4eProfileDeck = run([file, '--profile', 'archive4e', '--layout', 'deck'], dir);
    assert.equal(pdfa4eProfileDeck.status, 2);
    assert.match(pdfa4eProfileDeck.stderr, /--pdfa4e applies to --flow only/);

    const tagged2Deck = run([file, '--tagged2'], dir);
    assert.equal(tagged2Deck.status, 2);
    assert.match(tagged2Deck.stderr, /--tagged2 applies to --flow only/);

    const bothArchive = run([file, '--flow', '--pdfa', '--pdfa4'], dir);
    assert.equal(bothArchive.status, 2);
    assert.match(bothArchive.stderr, /--pdfa and --pdfa4 cannot combine/);

    const bothArchive4e = run([file, '--flow', '--pdfa', '--pdfa4e'], dir);
    assert.equal(bothArchive4e.status, 2);
    assert.match(bothArchive4e.stderr, /--pdfa and --pdfa4e cannot combine/);

    const bothAccess = run([file, '--flow', '--tagged', '--tagged2'], dir);
    assert.equal(bothAccess.status, 2);
    assert.match(bothAccess.stderr, /--tagged and --tagged2 cannot combine/);

    const mixed = run([file, '--flow', '--pdfa4', '--tagged'], dir);
    assert.equal(mixed.status, 2);
    assert.match(mixed.stderr, /--pdfa4 cannot combine with --tagged/);

    const mixed4e = run([file, '--flow', '--pdfa4e', '--tagged'], dir);
    assert.equal(mixed4e.status, 2);
    assert.match(mixed4e.stderr, /--pdfa4e cannot combine with --tagged/);

    const conformanceClash = run([file, '--flow', '--pdfa4e', '--pdfa4f'], dir);
    assert.equal(conformanceClash.status, 2);
    assert.match(conformanceClash.stderr, /--pdfa4e and --pdfa4f cannot combine/);

    const printClash = run([file, '--flow', '--pdfa4e', '--print'], dir);
    assert.equal(printClash.status, 2);
    assert.match(printClash.stderr, /print cannot combine with pdfa4/);

    const attachNoClaim = run([file, '--flow', '--attach', path.join(dir, 'missing.txt')], dir);
    assert.equal(attachNoClaim.status, 2);
    assert.match(attachNoClaim.stderr, /--attach requires --pdfa4 or --tagged2/);

    const attachMissing = run([file, '--profile', 'archive4', '--attach', path.join(dir, 'missing.txt')], dir);
    assert.equal(attachMissing.status, 2);
    assert.match(attachMissing.stderr, /--attach not found/);
  });
});

test('CLI: replay requires an existing bundle before any browser launch', () => {
  withInput((dir) => {
    const missing = run(['replay', path.join(dir, 'missing.colophon.json')], dir);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /bundle not found/);
    const noArg = run(['replay'], dir);
    assert.equal(noArg.status, 2);
    assert.match(noArg.stderr, /colophon replay needs one bundle/);
  });
});

test('CLI: batch --receipt must be a directory', () => {
  withInput((dir) => {
    const a = path.join(dir, 'a.html');
    const b = path.join(dir, 'b.html');
    const body = '<main><section><p>contract fixture</p></section></main>';
    fs.writeFileSync(a, body);
    fs.writeFileSync(b, body);
    const r = run([a, b, '--receipt', path.join(dir, 'receipts.json')], dir);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--receipt must name a directory/);
  });
});
