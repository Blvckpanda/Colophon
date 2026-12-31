#!/usr/bin/env node
/**
 * check-docs.mjs — mechanical docs drift checks for Colophon.
 *
 * The docs are part of the product surface. This script fails when:
 *   - a required document is missing;
 *   - an internal Markdown link points at nothing;
 *   - current-facing docs use stale Tympan command/path spellings (historical
 *     files and migration material are allowlisted);
 *   - package/bin/command wiring or the CLI usage text drifts from the
 *     documented commands and 0.10.0 flags.
 *
 * No dependencies, no network. Run directly (`npm run docs:check`) or through
 * test/docs.test.mjs inside `npm test`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..');

export const REQUIRED_DOCS = [
  'README.md',
  'SPEC.md',
  'AGENTS.md',
  'CONTRIBUTING.md',
  'PUBLISHING.md',
  'CHANGELOG.md',
  'LICENSE',
  'package.json',
  'docs/README.md',
  'docs/VISION.md',
  'docs/COMPETITORS.md',
  'docs/CONCEPTS.md',
  'docs/ARCHITECTURE.md',
  'docs/SETUP.md',
  'docs/CLI.md',
  'docs/API.md',
  'docs/PROFILES.md',
  'docs/RECEIPT.md',
  'docs/BUNDLE.md',
  'docs/SECURITY.md',
  'docs/DETERMINISM.md',
  'docs/STANDARDS.md',
  'docs/ACCESSIBILITY.md',
  'docs/TESTING.md',
  'docs/DEPLOYMENT.md',
  'docs/TROUBLESHOOTING.md',
  'docs/MIGRATION.md',
  'docs/ROADMAP.md',
  'docs/PROGRESS.md',
  'docs/RELEASING.md',
  'docs/FAQ.md',
  'docs/GLOSSARY.md',
  'docs/SERVE.md',
  'docs/BENCHMARKS.md',
  'docs/ACID.md',
  'docs/adr/README.md',
  'docs/adr/0001-colophon-name-and-print-compiler.md',
  'docs/adr/0002-two-layout-engines-over-chromium.md',
  'docs/adr/0003-determinism-contract.md',
  'docs/adr/0004-profiles-presets-and-page-budgets.md',
  'docs/adr/0005-receipts-and-proof-sheets.md',
  'docs/adr/0006-default-network-policy.md',
];

/** Files that may legitimately use the former Tympan command/path spellings. */
const HISTORY_ALLOWLIST = [
  'README.md',
  'SPEC.md',
  'AGENTS.md',
  'CHANGELOG.md',
  'docs/MIGRATION.md',
  'docs/BENCHMARKS.md',
  'docs/benchmarks-appendix.md',
];

const STALE_PATTERNS = [
  /\bnpx\s+(?:-y\s+)?tympan\b/i,
  /\btympan\s+(?:lint|bytes|test|preview|serve|doctor)\b/i,
  /\btympan-ui\b/i,
  /\.tympan\/golden\b/i,
];

function read(root, rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

function exists(root, rel) {
  return fs.existsSync(path.join(root, rel));
}

function stripCode(markdown) {
  return markdown
    .replace(/```[\s\S]*?```/g, '')
    .replace(/~~~[\s\S]*?~~~/g, '')
    .replace(/`[^`\n]*`/g, '');
}

/**
 * Check every internal Markdown link in a document.
 * @returns {string[]} errors
 */
function checkLinks(root, rel, text) {
  const errors = [];
  const dir = path.dirname(rel);
  const body = stripCode(text);
  const linkRe = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let m;
  while ((m = linkRe.exec(body))) {
    let target = m[1].trim();
    if (!target || target.startsWith('#') || /^(https?:|mailto:|tel:)/i.test(target)) continue;
    target = target.replace(/^<|>$/g, '');
    const hash = target.indexOf('#');
    if (hash !== -1) target = target.slice(0, hash);
    const q = target.indexOf('?');
    if (q !== -1) target = target.slice(0, q);
    if (!target) continue;
    let resolved;
    let display;
    if (target.startsWith('/')) {
      resolved = path.join(root, target.replace(/^\/+/, ''));
      display = target;
    } else {
      resolved = path.resolve(root, dir, target);
      display = path.relative(root, resolved).split(path.sep).join('/');
    }
    if (!resolved.startsWith(root + path.sep) && resolved !== root) {
      errors.push(`${rel}: link escapes repository: ${target}`);
      continue;
    }
    if (!fs.existsSync(resolved)) {
      errors.push(`${rel}: broken internal link -> ${target}`);
    }
  }
  return errors;
}

/** Validate package/bin/CLI wiring and CLI/docs agreement. */
function checkWiring(root) {
  const errors = [];
  let pkg;
  try {
    pkg = JSON.parse(read(root, 'package.json'));
  } catch (e) {
    return [`package.json: invalid JSON (${e.message})`];
  }
  if (pkg.name !== 'colophon-pdf') errors.push(`package.json: name should be colophon-pdf, got ${pkg.name}`);
  if (!pkg.bin || pkg.bin.colophon !== 'bin/colophon.js') {
    errors.push('package.json: bin.colophon must point at bin/colophon.js');
  }
  if (!pkg.bin || pkg.bin['colophon-pdf'] !== 'bin/colophon.js') {
    errors.push('package.json: bin.colophon-pdf must point at bin/colophon.js (npx colophon-pdf must work)');
  }
  for (const [name, rel] of Object.entries(pkg.bin || {})) {
    if (!exists(root, rel)) errors.push(`package.json: bin.${name} points at missing ${rel}`);
  }
  for (const rel of ['bin/tympan.js', 'bin/tympan-ui.js', 'bin/colophon.js', 'bin/colophon-ui.js']) {
    if (!exists(root, rel)) errors.push(`missing CLI file: ${rel}`);
  }
  for (const script of ['test', 'docs:check', 'serve', 'smoke', 'ui', 'acid']) {
    if (!pkg.scripts || !pkg.scripts[script]) errors.push(`package.json: missing script "${script}"`);
  }

  const cli = read(root, 'bin/colophon.js');
  const cliDoc = read(root, 'docs/CLI.md');
  for (const command of ['bundle', 'replay', 'doctor', 'serve', 'preview', 'lint', 'bytes', 'test', 'acid', 'batch', 'invoice', 'verify-receipt']) {
    if (!new RegExp(`colophon\\s+${command}\\b`).test(cli)) {
      errors.push(`bin/colophon.js: usage text does not name command "${command}"`);
    }
  }
  for (const flag of [
    '--profile',
    '--max-pages',
    '--receipt',
    '--proof',
    '--bundle-out',
    '--allow-engine-mismatch',
    '--host',
    '--scorecard-dir',
    '--emit',
    '--pdfx',
    '--pdfa4e',
    '--page-header',
    '--skip-first-page-header',
    '--pdf',
    '--bleed',
    '--icc-profile',
    '--impose',
    '--gutter',
    '--spot-color',
    '--einvoice-xml',
    '--invoice-data',
    '--einvoice-conformance',
    '--facturx-validator',
    '--pdfx-validator',
    '--data',
    '--content-threshold',
    '--no-content-check',
  ]) {
    if (!cli.includes(flag)) errors.push(`bin/colophon.js: missing flag ${flag}`);
    if (!cliDoc.includes(flag)) errors.push(`docs/CLI.md: missing documentation for ${flag}`);
  }
  return errors;
}

/**
 * Run all docs checks.
 * @param {string} [root] repository root
 * @returns {{ok: boolean, errors: string[], checked: number}}
 */
export function checkDocs(root = REPO_ROOT) {
  const errors = [];
  const abs = path.resolve(root);

  for (const rel of REQUIRED_DOCS) {
    if (!exists(abs, rel)) errors.push(`required doc missing: ${rel}`);
  }

  const mdFiles = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'benchmarks.json' || entry.name === 'benchmarks-0.7.0.json') continue;
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'archive' || p.includes(`${path.sep}archive${path.sep}`)) continue;
        walk(p);
      } else if (entry.name.endsWith('.md')) {
        mdFiles.push(p);
      }
    }
  };
  walk(abs);
  // Historical design files (not current-facing docs) are optional; check only
  // files that exist and are not generated benchmark JSON.
  const checkedDocs = mdFiles
    .map((p) => path.relative(abs, p).split(path.sep).join('/'))
    .filter((rel) => !rel.startsWith('test/') && !rel.startsWith('landing/'));

  for (const rel of checkedDocs) {
    let text;
    try {
      text = read(abs, rel);
    } catch {
      continue;
    }
    errors.push(...checkLinks(abs, rel, text));
    const allowHistory = HISTORY_ALLOWLIST.includes(rel) || rel.startsWith('docs/adr/');
    if (!allowHistory) {
      for (const re of STALE_PATTERNS) {
        if (re.test(text)) {
          errors.push(`${rel}: stale Tympan command/path spelling (${re})`);
        }
      }
    }
  }

  errors.push(...checkWiring(abs));

  // Deduplicate while keeping order.
  const unique = [...new Set(errors)];
  return { ok: unique.length === 0, errors: unique, checked: checkedDocs.length };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = checkDocs();
  if (result.ok) {
    console.log(`docs check: OK (${result.checked} Markdown files, ${REQUIRED_DOCS.length} required paths)`);
    process.exit(0);
  }
  console.error(`docs check: ${result.errors.length} problem(s)`);
  for (const e of result.errors) console.error(`  - ${e}`);
  process.exit(1);
}
