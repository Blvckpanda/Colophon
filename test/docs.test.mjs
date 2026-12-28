/**
 * docs.test.mjs — runs the mechanical docs drift checks inside `npm test`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checkDocs, REQUIRED_DOCS, REPO_ROOT } from '../scripts/check-docs.mjs';

test('docs: required docs, internal links, rename boundary and CLI agreement hold', () => {
  const result = checkDocs(REPO_ROOT);
  assert.deepEqual(result.errors, [], `docs drift found:\n${result.errors.join('\n')}`);
  assert.equal(result.ok, true);
  assert.ok(result.checked >= 20, 'the checker actually walked the docs tree');
});

test('docs: every required path exists', () => {
  for (const rel of REQUIRED_DOCS) {
    assert.ok(fs.existsSync(path.join(REPO_ROOT, rel)), `missing required doc: ${rel}`);
  }
});
