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
    for (const needle of ['Usage: colophon', 'colophon bundle', 'colophon replay', '--profile', '--max-pages', '--receipt', '--proof', '--bundle-out', '--allow-engine-mismatch', '--host', 'colophon lint', 'colophon test', 'colophon preview', 'colophon serve']) {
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
    for (const profile of ['document', 'accessible', 'archive']) {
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
