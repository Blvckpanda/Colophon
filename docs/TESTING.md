# Testing

Colophon's tests are the executable part of its quality contract. The suite is
plain `node:test` (`.test.mjs` files) with no test framework dependency.

## Run the gates

```bash
npm test               # all tests (browser-backed tests skip if Chromium/network is unavailable)
npm run docs:check     # required docs, internal links, rename boundary, CLI/docs agreement
npm run smoke          # hostile fixture → PDF → verify (needs Chromium)
npm run acid -- --scorecard-dir acid-scorecard  # Paged Media Acid Test (needs Chromium; validator cases skip without validators)
npm run smoke:real     # optional real-deck acceptance (COLOPHON_REAL_DECK)
```

`colophon doctor` should pass Node, exact Playwright pin, installed Playwright
match, and Chromium discovery before browser-backed tests are meaningful.

CI (`.github/workflows/ci.yml`) runs Node 20, 22, and 24 on `ubuntu-latest`
(installing `fonts-noto-cjk` so Acid `intl-cjk` and `intl-vertical` render real
kanji glyphs verified by content completeness) plus Node 24 on
`windows-latest`: `npm ci` → install Chromium → `npm test` →
`npm run docs:check` → `npm run smoke` → emit the Acid Test corpus →
`colophon acid --scorecard-dir acid-scorecard` → append `SCORECARD.md` to the
job summary → upload the `acid-scorecard-<os>-node<version>` artifact
(including `scorecard.json`, `SCORECARD.md`, and the emitted corpus).
The release workflow runs the same checks in a `verify` job before publishing.
`npm test` generates the gitignored `test/corpus/` fixtures via `pretest`, so a
clean checkout does not depend on a hidden local folder.

## What the suite covers

| Area | Representative test files | What is pinned |
|---|---|---|
| Conversion fidelity | `test/fidelity.test.mjs`, `test/spill.test.mjs`, `test/layout-width.test.mjs`, `test/content-loss.test.mjs` | Portrait A4 default, background fidelity, shrink-to-fit closure, width clamps, metadata identity, links, security attacks, 14-page content-loss regression suite, redacted hybrid post-`</main>` auto-flow, lazy images, scroll reveals, app scroll containers, RTL Arabic probes, `PLAYWRIGHT_BROWSERS_PATH` discovery, and clean CLI error output |
| Determinism | `test/fidelity.test.mjs`, `test/determinism-cold.test.mjs`, `test/cache-key.test.mjs` | Byte-identical output across runs/processes; fixed dates/ID/keyword; options reach the digest |
| Flow / auto / TOC | `test/flow.test.mjs`, `test/auto.test.mjs`, `test/w3.test.mjs` | Flow verification, auto choice arithmetic, TOC/outline mapping, fill policy, presets, running page header/footer CSS/placeholders/skip-first layout and validation |
| Profiles / presets | `test/profiles.test.mjs` | Profile tables, composition, explicit-override semantics, conflicts |
| Receipts / proof / budget | `test/receipt.test.mjs` | Receipt identity, hashes, checks/warnings, failed verification, 2000-01-01 epoch, deterministic proof PDFs, page-budget arithmetic, offline `verifyReceipt()` matching/tampered/malformed cases, `colophon verify-receipt` CLI exits and diagnostics |
| Page-budget fitting | `test/fit.test.mjs`, `test/cli-contracts.test.mjs`, `test/cache-key.test.mjs` | Bounded ladder/floor, strategy order, slot/template validation, per-section overflow reasons, receipt/proof/report recording, reflow/shrink/alternate-template/email browser paths, mistake-proof CLI validation, fit options in the input digest |
| Capture bundle / replay | `test/bundle.test.mjs` | Format validation, integrity/tamper detection, engine-mismatch refusal, path helpers (pure); HTTP capture + offline replay with byte-identical PDF and receipt; local sibling-image snapshot surviving source deletion; crafted-bundle option allowlist; flow-mode replay (browser-backed; skip without Chromium) |
| Standards / tags (PDF 1.7) | `test/tagged.test.mjs`, `test/document-features.test.mjs` | Tagged tail facts, PDF/UA-1 identifier, PDF/A-2b tail, XMP, OutputIntent, refusal to combine PDF 1.7 claims |
| PDF 2.0 standards pack | `test/pdf2.test.mjs`, `test/profiles.test.mjs`, `test/cli-contracts.test.mjs`, `test/cache-key.test.mjs` | PDF/A-4/4f/4e and PDF/UA-2 XMP/header/namespace/destination/attachment/FENote/MathML structure, PDF/A-4e conformance E, engineering-file AFRelationship and 3D/annotation preflight, engineering model format/local-confinement rejection, 3D annotation `/3DD` and `/AF` Source structure and deterministic output, option and conflict validation, fail-closed validator gate (missing/unparseable/non-compliant/timeout, flavours 4/4f/4e/ua2), exact XML findings parsing, receipt/proof/report records including the PDF/A-4e claim and verdict, opt-in PDF 2.0 digest |
| Print and e-invoice profiles | `test/print-einvoice.test.mjs`, `test/profiles.test.mjs`, `test/cache-key.test.mjs` | ICC header validation, spot-color parsing and Separation content rewriting, PDF/X XMP and page boxes, PDF/A-3b + Factur-X extension-schema XMP, CII conformance inference, embedded Alternative XML, structural preflight errors/warnings, Mustangproject/PDF-X validator adapters with local fake scripts, receipt/report records, opt-in print/einvoice digest, optional browser-backed end-to-end conversions |
| Factur-X XML authoring | `test/invoice.test.mjs` | JSON/HTML invoice data parsing (data attributes, line table, entities, malformed sources), MINIMUM and EN 16931 CII XML mapping, required seller/buyer/line/tax/total validation errors, deterministic totals/tax arithmetic and supplied totals/taxes checks, XML escaping, existing einvoice option/tail/preflight/receipt pass-through, `invoiceData` pipeline option and digest, CLI `colophon invoice` and `--invoice-data`, optional browser-backed einvoice conversion with fake validators |
| Prepress imposition (print) | `test/imposition.test.mjs`, `test/cache-key.test.mjs` | Grid and booklet option validation, pure N-up sheet math and row-major order, saddle-stitch front/back order and signature arithmetic, plan validation/tamper detection, synthetic trim/bleed/media box and Form XObject placement checks, spot-color rewriting inside imposed forms, preflight rejection of missing/invalid plans and boxes, CLI usage errors, optional browser-backed 2x2 and booklet runs with receipts |
| Variable-data batch conversion | `test/records.test.mjs` | CSV/JSON parsing (quotes, embedded newlines, malformed rows/data, caps), placeholder extraction and HTML-escaped substitution, validation before browser launch, CLI invocation/data errors, optional browser-backed library and CLI batch runs with per-record receipts/proofs, page-budget fit pass-through, deterministic output naming/bytes, scratch-file cleanup |
| Local UI batch screen | `test/ui-batch.test.mjs` | Batch request validation (template/CSV/JSON/profile/budget/missing fields), cross-template record verification summary helper (receipt checks/statuses/queued/converting), safe output names, deterministic stored ZIP parsing, download-entry selection with existing receipts/proof sheets, PDF-only fallback, and failed-record omissions, deterministic manifest schema/records/files with byte sizes and SHA-256 hashes, page contract (header/status, drop zones, profile chips, budget, states, actions including Details/Hide details and record-detail panel, responsive rules), token gating and fail-loud HTTP errors, optional browser-backed two-record batch serving PDFs/receipts/proof sheets/ZIP containing each record's PDF, receipt JSON, proof sheet, and parsed manifest with verification summary/output size/receipt id/status/proof availability snapshot fields, deterministic entry names and byte-identical archive, record retry, retry-failed re-queueing, history clear removing session batches, no-data profile + page-budget run, and failed-record status |
| Local UI history screen | `test/ui-history.test.mjs` | Page contract (header/status, filter chips, search, card list, states, actions including Proof sheet, Clear history/Retry failed with in-page confirmation, Export JSON, responsive rules), token gating and empty/unknown-entry history routes, optional browser-backed conversions listed newest first, PDF/receipt/proof actions serving the stored artifacts, deterministic one-page proof sheets, retry updating in place, failed retry clearing stale artifacts, retry-failed re-running failed conversions, clear removing entries and artifacts, filtered/search JSON export with deterministic filename/body, and no server paths in snapshots |
| Local UI saved templates screen | `test/ui-templates.test.mjs` | Page contract (header/status, search, Import JSON/Export JSON, New template, Save current template, save panel, Template editor screen header/status/loading/error states, two-column workspace with monospace HTML editor and character/line counts, live placeholders panel with field list/counts/empty state/warnings, Revision history panel with count/list/empty state/timestamp/Restore controls, name/profile/page-budget settings, inline validation error, Save template/Use in batch/Cancel actions, saved-status message, narrow sticky save/cancel bar, card list, Preview/Use in batch/Delete actions, empty/loading/error states, narrow two-line rules), placeholder analysis helper for unique fields/occurrence counts and empty/malformed-name warnings, template editor batch payload helper forwarding current fields without saving with HTML/budget validation and name fallback, Use in batch hook wiring and Batch focus hooks, token gating and loud validation errors, save/list newest-first/get/delete lifecycle, profile/page-budget persistence, byte size and first-lines preview, PUT/PATCH in-place update validation, preserved id/createdAt/list order, updatedAt advancement, preview refresh, unchanged template and revisions after failed updates, newest-first revision storage capped at five with original timestamps/settings, restore semantics keeping the replaced current version in history, revision history clearing on delete, wrong content-type and method errors, unknown-id 404, deterministic templates export with names/profiles/budgets/HTML, import shape validation, partial-import loud failures, export/import round-trip and ordering, saved-template limit reporting, and batch setup loading hooks |
| Local UI browser flows | `test/ui-browser.test.mjs` | Live Playwright DOM verification of Template editor, placeholder detection/warnings, XSS non-execution, revision history & restore, Use in batch handoff, 2-row CSV batch conversion, Details toggle persistence across polling, ZIP manifest SHA-256 tie-out, History filters & export, with zero console/page/HTTP errors |
| Finishing | `test/minify.test.mjs`, `test/stamp.test.mjs`, `test/split.test.mjs`, `test/bytes.test.mjs` | Deterministic rewrite, watermark geometry and failure semantics, per-sheet split, byte audit |
| Diagnostics / preview / UI | `test/lint.test.mjs`, `test/lint-a11y.test.mjs`, `test/preview.test.mjs`, `test/hardening.test.mjs`, `test/quality.test.mjs`, `test/metrics.test.mjs` | Findings, source a11y rules, preview/sheet agreement, UI token/Host gating, quality rollups |
| Page inspector / trace | `test/inspector.test.mjs`, `test/preview.test.mjs`, `test/hardening.test.mjs` | Page/margin/content boxes, break decisions, predicted tags and reading order, overflow/clipping overlays, linked findings, trace build/format/write, convert/preview/UI inspector paths, `/trace` and `/inspector` routes behind the UI token |
| Batch / inputs / CLI | `test/batch.test.mjs`, `test/inputs.test.mjs`, `test/phase1.test.mjs`, `test/unit.test.mjs`, `test/auto.test.mjs` | Glob/argv/stdin/stdout routing, warm-browser batch, exit codes, doctor, JSON report shape |
| Security | `test/security-gate.test.mjs`, `test/hardening.test.mjs`, `test/phase1.test.mjs`, `test/fidelity.test.mjs`, `test/assets.test.mjs` | Two-layer filtering proxy (true resolve-and-pin DNS pinning, no auto-followed 3xx redirects, CONNECT/Upgrade filtering, offline/replay without DNS), WebSocket & popup blocking across section/flow/offline/bundle/replay/serve, file blocking, SSRF/private/metadata blocking, asset-inlining confinement, isolation, serve boundaries |
| Types | `test/types.test.mjs` | Every runtime export has a declaration in `types/index.d.ts` and default `convert` is declared |
| Serve | `test/serve.test.mjs`, `test/serve-state.test.mjs` | Auth, tenant isolation, queue, TTL, durable keys/journal/meter, contract profile/PDF 2.0 claim/attachment validation, client validator-path rejection and redaction, server-configured validator pass-through, claim/verdict job reports for passing and failed gates, job receipt/proof download routes with artifact hashes, redaction and TTL/DELETE/restart retention, SSE event lifecycle, immediate status/progress snapshot, terminal/closed events, cross-tenant isolation, per-tenant stream bounds and disconnect release, redacted event payloads |
| Golden regression | `test/golden.test.mjs` | Fingerprints, record/compare, stale baselines, geometry changes, diff images, CI adoption guard |
| Corpus | `test/corpus.test.mjs` | Deterministic 52-document generator hash, committed report identity, markdown caveats |
| Paged Media Acid Test | `test/acid.test.mjs` | Corpus version/schema/hash, full category/hazard coverage, zip-bomb materialization, every check-type evaluator path, per-engine/profile scorecard grouping and exit policy, pinned environment/reasons in Markdown/JSON, CLI `--list`/`--emit`/filter validation and validator-missing einvoice skip without a browser, optional browser-backed real case |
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
- **Page inspector:** `collectInspectorInPage` is serialized into Chromium and
  must stay self-contained (no Node scope/imports). The inspector reuses the
  printer's clean-template measurement pass; tests pin box math, linked
  findings/overlays and trace serialization in `test/inspector.test.mjs`, and
  browser-backed tests cover convert, preview, `/trace`, and the UI routes.
  The trace is a diagnostic artifact, not a render receipt.
- **PDF 2.0 validator gate:** `test/pdf2.test.mjs` uses fake Node `.mjs`
  validator scripts through `validatorPath` for the fail-closed contract, so
  those tests need no real veraPDF binary; real PDF 2.0 claims still require
  veraPDF installed (`--validator`, `COLOPHON_VERAPDF`, or `verapdf` on PATH).
  Browser-backed tests skip without Chromium and do not claim a real validator
  verdict.
- **Paged Media Acid Test:** `test/acid.test.mjs` is hermetic except the final
  optional browser-backed case. The corpus is generated in
  `src/acid-corpus.js` with a version/hash; the two OFL fonts under
  `assets/fonts/` are embedded as data URIs for the variable-font and Indic
  cases. Known gaps (shadow DOM, canvas, source `@page` margin boxes/named
  pages, footnotes, cross-references) are marked `known` on their checks and
  still report `fail`; only unexpected failures fail the default exit code
  (`--strict` promotes known gaps). Validator-gated cases (`archive4`,
  `accessible2`) skip with a reason when no usable veraPDF exists; the
  `einvoice` case skips when either veraPDF or Mustangproject is unavailable.
  The `print` case runs the built-in preflight (and an external PDF/X
  validator only if configured). CI emits the corpus and
  uploads the scorecard artifact/job summary. See [ACID.md](ACID.md).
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
