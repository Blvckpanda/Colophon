/**
 * types.test.mjs — TypeScript declaration drift guard.
 *
 * There is no compiler dependency in this project, so this test keeps the
 * hand-written `types/index.d.ts` honest at the export-name level: every runtime
 * export from `src/index.js` must be mentioned in the declaration file, and the
 * default `convert` export must be declared. Signature accuracy is still
 * reviewed by hand.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function runtimeExports(source) {
  const names = new Set();
  const re = /export\s*\{([\s\S]*?)\}\s*from\s*['"][^'"]+['"]/g;
  let match;
  while ((match = re.exec(source))) {
    for (const raw of match[1].split(',')) {
      const item = raw
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '')
        .trim();
      if (!item) continue;
      const parts = item.split(/\s+as\s+/);
      names.add((parts[1] || parts[0]).trim());
    }
  }
  return names;
}

test('types: every runtime export is declared in types/index.d.ts', () => {
  const indexSource = fs.readFileSync(path.join(ROOT, 'src/index.js'), 'utf8');
  const dts = fs.readFileSync(path.join(ROOT, 'types/index.d.ts'), 'utf8');
  const names = runtimeExports(indexSource);
  assert.ok(names.size > 100, `expected the full public surface, found ${names.size} exports`);
  const missing = [];
  for (const name of names) {
    if (name === 'default') {
      if (!/export\s+default\b/.test(dts)) missing.push('default');
      continue;
    }
    if (!new RegExp(`\\b${name}\\b`).test(dts)) missing.push(name);
  }
  assert.deepEqual(missing, [], `types/index.d.ts is missing declarations for: ${missing.join(', ')}`);
});
