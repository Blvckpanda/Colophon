# Testing

Colophon's tests are the executable part of its quality contract. The suite is
plain `node:test` (`.test.mjs` files) with no test framework dependency.

## Run the gates

```bash
npm test               # all tests (browser-backed tests skip if Chromium/network is unavailable)
npm run docs:check     # required docs, internal links, rename boundary, CLI/docs agreement
npm run smoke          # hostile fixture → PDF → verify (needs Chromium)
npm run smoke:real     # optional real-deck acceptance (COLOPHON_REAL_DECK)
```

`colophon doctor` should pass Node, exact Playwright pin, installed Playwright
match, and Chromium discovery before browser-backed tests are meaningful.

CI (`.github/workflows/ci.yml`) runs Node 20 and Node 22: `npm ci` → install
Chromium → `npm test` → `npm run docs:check` → `npm run smoke`. The release
workflow runs the same checks in a `verify` job before publishing. `npm test`
generates the gitignored `test/corpus/` fixtures via `pretest`, so a clean
checkout does not depend on a hidden local folder.

## What the suite covers

| Area | Representative test files | What is pinned |
|---|---|---|
| Conversion fidelity | `test/fidelity.test.mjs`, `test/spill.test.mjs`, `test/layout-width.test.mjs` | Portrait A4 default, background fidelity, shrink-to-fit closure, width clamps, metadata identity, links, security attacks |
| Determinism | `test/fidelity.test.mjs`, `test/determinism-cold.test.mjs`, `test/cache-key.test.mjs` | Byte-identical output across runs/processes; fixed dates/ID/keyword; options reach the digest |
| Flow / auto / TOC | `test/flow.test.mjs`, `test/auto.test.mjs`, `test/w3.test.mjs` | Flow verification, auto choice arithmetic, TOC/outline mapping, fill policy, presets |
| Profiles / presets | `test/profiles.test.mjs` | Profile tables, composition, explicit-override semantics, conflicts |
| Receipts / proof / budget | `test/receipt.test.mjs` | Receipt identity, hashes, checks/warnings, failed verification, 2000-01-01 epoch, deterministic proof PDFs, page-budget arithmetic |
| Capture bundle / replay | `test/bundle.test.mjs` | Format validation, integrity/tamper detection, engine-mismatch refusal, path helpers (pure); HTTP capture + offline replay with byte-identical PDF and receipt; local sibling-image snapshot surviving source deletion; crafted-bundle option allowlist; flow-mode replay (browser-backed; skip without Chromium) |
| Standards / tags | `test/tagged.test.mjs`, `test/document-features.test.mjs` | Tagged tail facts, PDF/UA-1 identifier, PDF/A-2b tail, XMP, OutputIntent, refusal to combine claims |
| Finishing | `test/minify.test.mjs`, `test/stamp.test.mjs`, `test/split.test.mjs`, `test/bytes.test.mjs` | Deterministic rewrite, watermark geometry and failure semantics, per-sheet split, byte audit |
| Diagnostics / preview / UI | `test/lint.test.mjs`, `test/lint-a11y.test.mjs`, `test/preview.test.mjs`, `test/hardening.test.mjs`, `test/quality.test.mjs`, `test/metrics.test.mjs` | Findings, source a11y rules, preview/sheet agreement, UI token/Host gating, quality rollups |
| Batch / inputs / CLI | `test/batch.test.mjs`, `test/inputs.test.mjs`, `test/phase1.test.mjs`, `test/unit.test.mjs`, `test/auto.test.mjs` | Glob/argv/stdin/stdout routing, warm-browser batch, exit codes, doctor, JSON report shape |
| Security | `test/hardening.test.mjs`, `test/phase1.test.mjs`, `test/fidelity.test.mjs`, `test/assets.test.mjs` | File blocking, SSRF/private/metadata blocking (including top-level http(s) URLs), asset-inlining confinement, redirects, isolation, serve boundaries |
| Types | `test/types.test.mjs` | Every runtime export has a declaration in `types/index.d.ts` and default `convert` is declared |
| Serve | `test/serve.test.mjs`, `test/serve-state.test.mjs` | Auth, tenant isolation, queue, TTL, durable keys/journal/meter, restart semantics |
| Golden regression | `test/golden.test.mjs` | Fingerprints, record/compare, stale baselines, geometry changes, diff images, CI adoption guard |
| Corpus | `test/corpus.test.mjs` | Deterministic 52-document generator hash, committed report identity, markdown caveats |
| Docs | `test/docs.test.mjs`, `scripts/check-docs.mjs` | Required docs exist, internal links resolve, rename boundary holds, CLI/docs agreement |

Browser-backed tests skip cleanly when Chromium or the network is unavailable;
the pure tests always run. A skipped browser test is not a green check for
browser behavior — run the suite on a machine with Chromium (and in CI) before a
release.

## Golden regression workflow

```bash
# Record baselines (review the PNGs before committing)
colophon test "reports/*.html" --update

# Compare; fails on unintended visual change
colophon test "reports/*.html" --diff

# Keep generated PDFs while reviewing
colophon test reports/invoice.html -o review/
```

Baselines are stored under `.colophon/golden/<input>-<hash>/pNNN.png` by
default. `--diff` writes side-by-side review images under
`.colophon/golden/diff/`.

- A page that no longer exists is a **stale baseline** and fails.
- Format/orientation changes are reported as **geometry changed**, not silently
  compared cell-for-cell.
- In CI, baselines that are adopted on the fly (never compared) fail the run:

```bash
# Before first CI run
colophon test "reports/*.html" --update
git add .colophon/golden
```

## Adding a test

1. Put pure logic tests in an existing unit file or a new `test/<area>.test.mjs`.
2. Browser-backed tests should skip with a clear message when Chromium/network
   is unavailable, not fail silently.
3. Assert user-visible contracts: exit codes, report fields, page counts, PDF
   identity fields, warnings, deterministic bytes. Do not assert incidental
   whitespace or internal variable names.
4. Avoid tests that depend on live public websites; generate deterministic
   fixtures in `test/fixtures/` or via `scripts/corpus/generate.mjs` (run
   automatically by `npm test`'s `pretest` step for `test/corpus/`).
5. Update the relevant docs when the behavior is user-visible.
6. Run `npm test` and `npm run docs:check`.

## Adding a docs check

Required docs and expectations live in `scripts/check-docs.mjs`. If you add a
new top-level doc that must exist, add it there and list it in
[docs/README.md](README.md). `test/docs.test.mjs` runs the same check inside
`npm test`.

## Tests that need special attention

- **Exact engine pin:** `colophon doctor` checks the package pin against
  installed Playwright; a floating engine makes determinism claims hollow.
- **pdfjs-dist:** text extraction pins `pdfjs-dist@3.11.174` (loaded through
  `createRequire` legacy build). Newer releases have thrown during extraction.
- **In-page functions:** changes to `detect.js` / `template.js` / `measure.js`
  must remain serializable into the browser; browser tests are required.
- **Bundle capture/replay:** `test/bundle.test.mjs` uses a local HTTP server for
  remote CSS/image capture, deletes a local source + sibling image before
  replay, and covers flow-mode replay. Both section and flow print paths must
  pass `capture`/`replay` into `armRequestPolicy`; a missing hook breaks offline
  replay without touching the default conversion path. Capture hooks are
  opt-in; security tests without capture/replay pin the unchanged default gate
  behavior.
- **Security tests** use local files and sometimes only assert the user-facing
  guarantee (no leak, gate engaged) rather than exact blocked-counts, because
  Chromium may retry aborted image requests.

## What tests cannot tell you

- Whether a document is understandable to a screen-reader user. Do manual AT
  testing (see [ACCESSIBILITY.md](ACCESSIBILITY.md)).
- Whether an external validator passes a specific artifact. Run it.
- Whether a layout is aesthetically good. Golden tests detect change, not taste.
- Cross-machine byte determinism. Determinism is scoped to a pinned runtime;
  test on the OS/font stack you promise.
