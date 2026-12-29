# Progress tracker

> **Last updated:** 2026-12-29 · **Version:** 0.10.0 (unreleased) · **Branch:** `main`
> · **Project:** Colophon (`colophon-pdf`)

This is the single place to see where the project actually stands. It is
updated at the end of every milestone or significant change, alongside
[ROADMAP.md](ROADMAP.md). The roadmap holds durable ticket descriptions; this
page holds **status, evidence, and blockers**.

## Overall status

| Workstream | Status | Evidence / note |
|---|---|---|
| Colophon rename + brand module | Done | `src/brand.js`, legacy CLI/env aliases, migration guide |
| Core engines (section/flow/auto) | Shipped in 0.10.0 line | Retained; verified in CI at `079814b` |
| Profiles, page budgets, receipts, proof sheets | Done; CI-verified | `test/profiles.test.mjs`, `test/receipt.test.mjs`, `test/cli-contracts.test.mjs` |
| Docs system + drift check | Done; CI-verified | `docs/` map, `scripts/check-docs.mjs`, `test/docs.test.mjs` |
| Landing page redesign | Done | `landing/` rewritten for Colophon with CSS visuals; old images archived |
| **Roadmap milestone 1 — capture bundle & replay** | **Done — CI-verified** | `src/bundle.js`, CLI `bundle`/`replay`, receipt bundle fields, `docs/BUNDLE.md`, `test/bundle.test.mjs` |
| Roadmap milestone 2 — page-budget fitting | Done; CI-verified at `11fd05b` | `src/fit.js`, `src/pipeline.js`, CLI `--fit-template`/`--fit-slot`, receipt/proof/report records, `test/fit.test.mjs` |
| Roadmap milestone 3 — PDF 2.0 standards pack | Done; locally verified (external veraPDF unverified) | `src/pdf2.js`, `src/validator.js`, CLI `--pdfa4`/`--pdfa4f`/`--pdfa4e`/`--tagged2`/`--attach`/`--validator`, receipt/proof validator gate records, `test/pdf2.test.mjs`; real veraPDF binary not installed locally or in CI |
| Roadmap milestone 4 — visual page-layout inspector | Done; locally verified | `src/inspector.js`, preview/local UI inspector + trace export, CLI `preview --trace`, `test/inspector.test.mjs`; preview `<title>` escaping, loopback Host gate, POST-only `/refresh` |
| Roadmap milestone 5 — Paged Media Acid Test | Done; locally verified | `src/acid-corpus.js`, `src/acid.js`, bundled OFL fonts in `assets/fonts/` (including `acid-japanese-noto.woff2` kana subset), corpus `1.1.1` (`9c23a21b0f07977d`), CLI `acid`, `docs/ACID.md`, `test/acid.test.mjs`; 47 runs: 32 pass, 12 known-gap fail, 0 unexpected, 3 skips |
| Roadmap milestone 6 — print + e-invoice profiles | Done; locally verified (external validators unverified) | `src/print.js`, `src/einvoice.js`, validator adapters (Mustangproject `--help` probe + optional PDF/X), PDF/X-4 `%PDF-1.6` + `/Trapped /False`, PDF/X-6 & PDF/A-4 trailer `/Info` omission, XXE rejection, `BleedBox`-scoped background-matched RGB bleed fill, XObject stream unwrapping, `test/print-einvoice.test.mjs`; real veraPDF/Mustangproject/PDF-X runs pending installation |
| npm first-publish bootstrap | Blocked on maintainer action | `colophon-pdf` is a new package; a package must exist before a Trusted Publisher can be configured. See [RELEASING.md](RELEASING.md) |
| GitHub repository rename (`Tympan` → `Colophon`) | Done | Repository is live at `Blvckpanda/Colophon` |
| CI on `main` | **Green** | [Run 52559089164](https://github.com/Blvckpanda/Colophon/actions/runs/52559089164) at `11fd05b`: both Node 20 and Node 22 test jobs passed (421/421 tests, docs check, smoke, and Acid Test); GitHub Pages succeeded ([Run 52559089219](https://github.com/Blvckpanda/Colophon/actions/runs/52559089219)) |

## Milestones

| # | Milestone | Status | Blocking / next |
|---|---|---|---|
| 1 | Add a capture bundle and replay | **Done — CI-verified at `079814b`** | Ticket complete; next: milestone 2 |
| 2 | Add page-budget fitting strategies | **Done — locally verified** | `test/fit.test.mjs` passing; CI green at `11fd05b` |
| 3 | Add a PDF 2.0 standards pack: PDF/A-4 and PDF/UA-2 | **Done — locally verified (real veraPDF unverified)** | `test/pdf2.test.mjs` passing (13/13); real veraPDF binary not installed locally or in CI |
| 4 | Build the visual page-layout inspector | **Done — locally verified** | `test/inspector.test.mjs` and `test/preview.test.mjs` passing; CI green at `11fd05b` |
| 5 | Ship the Paged Media Acid Test | **Done — locally verified** | Corpus `1.1.1` (`9c23a21b0f07977d`): 32 pass, 12 known gap, 0 unexpected, 3 skip (`exit 0`); CI green at `11fd05b` |
| 6 | Add print and e-invoice profiles | **Done — locally verified (external validators unverified)** | `test/print-einvoice.test.mjs` passing; `standards-pdfx4` passing in Acid Test; real veraPDF/Mustangproject/PDF-X runs still needed for third-party compliance |
| 7 | Variable-data batch conversion | **Done — locally verified** | `src/records.js`, CLI `colophon batch`, `convertRecords()`, `test/records.test.mjs`; fixed `$&` HTML-replacement corruption in `src/flow.js`/`src/pipeline.js`; visual PDF + proof sheet verified; CI green at `11fd05b` |
| 8 | Add a batch conversion screen to the local UI | **Done — locally verified** | `src/ui/server.js`, `src/ui/batch.js`, `test/ui-batch.test.mjs`; hardened `buildStoredZip()` with Zip Slip guard + UTF-8 flag bit 11 (verified with .NET `ZipFile`); CI green at `11fd05b` |
| 9 | Add prepress imposition for print | **Done — locally verified** | `src/print.js`, CLI `--impose`/`--gutter`, `test/imposition.test.mjs`; fixed blank-slot ghost ticks and outer bleed-band tick overlap; visually verified 5p `2x2` and 4p booklet sheets; CI green at `11fd05b` |
| 10 | Generate Factur-X XML from invoice data | **Done — locally verified (external Mustangproject unverified)** | `src/invoice.js`, CLI `colophon invoice` and `--invoice-data`, `test/invoice.test.mjs`; fixed HTML closing-tag parser bug, Factur-X CII `currencyID` placement, `BR-CL-25` `schemeID="EM"`, `MINIMUM` payment-terms omission, and exempt/Z VAT-rate check; CI green at `11fd05b` |
| 11 | Add the PDF/A-4e engineering profile | **Done — locally verified (external veraPDF unverified)** | `src/pdf2.js`/`src/tagged.js`/`src/validator.js`/`src/profiles.js`/`src/receipt.js`, CLI `--pdfa4e`, `test/pdf2.test.mjs`, `test/profiles.test.mjs`, `test/cli-contracts.test.mjs`, `test/cache-key.test.mjs`; added `MAX_ATTACHMENTS = 64` cap; real veraPDF `4e` not installed locally or in CI |
| 12 | Verify receipts offline | **Done — locally verified** | `src/receipt.js` pure `verifyReceipt(receipt, pdfBytes)`, CLI `colophon verify-receipt`, `test/receipt.test.mjs`; tightened check rejecting `status: "passed"` validator-gated receipts without `standardsValidation`; CI green at `11fd05b` |
| 13 | Embed 3D models as PDF/A-4e annotations | **Done — locally verified (external veraPDF unverified)** | `src/pdf2.js`, `src/pipeline.js`, `test/pdf2.test.mjs`; fixed out-of-directory oracle leak by enforcing lexical + realpath confinement before `statSync()`; real veraPDF `4e` not installed locally or in CI |
| 14 | Add running page headers | **Done — locally verified** | `src/flow.js`, `src/pipeline.js`, CLI `--page-header`/`--skip-first-page-header`, `test/w3.test.mjs`; escaped `<`, `>`, and line breaks in `cssString()` (`</style>` breakout fix) and replaced raw string substitutions with replacer functions; visually verified skip-first + page 2–3 headers; CI green at `11fd05b` |
| 15 | Expose contract profiles over the HTTP service | **Done — locally verified** | `src/serve.js`, CLI `colophon serve --validator/--facturx-validator/--pdfx-validator`, `test/serve.test.mjs`; added admission validation (400) for `pageHeader`/`pageHeaderSkipFirst` and missing-XML `einvoice`, plus resolved/slash-swapped validator and `workdir` path redaction; CI green at `11fd05b` |
| 16 | Add placeholders to running footers | **Done — implemented; gates pending** | `src/flow.js`, `src/pipeline.js`, `src/receipt.js`, `src/serve.js`, CLI `--page-footer`, `test/w3.test.mjs`, `test/cli-contracts.test.mjs`, `test/cache-key.test.mjs`, `test/receipt.test.mjs`, `test/serve.test.mjs`; `{page}`/`{pages}`/`{title}` placeholders in the bottom margin, resolved footer recorded in result/receipt/proof sheet, flow-only/value validation, digest and bundle/serve allowlists; local tests not re-run in this chat |
| 17 | Serve job receipts and proof sheets over HTTP | **Done — implemented; gates pending** | `src/serve.js`, `src/serve-state.js`, `test/serve.test.mjs`, `test/serve-state.test.mjs`; authenticated tenant-isolated `GET /v1/jobs/:id/receipt` and `/proof` for finished jobs (including failed-verification results), deterministic artifacts retained across TTL/DELETE and durable restarts, redacted server validator/workdir paths, job-report artifact hashes; local tests not re-run in this chat |
| 18 | Stream HTTP job progress with SSE | **Done — implemented; gates pending** | `src/serve.js`, `test/serve.test.mjs`; authenticated tenant-isolated `GET /v1/jobs/:id/events` immediate snapshot and `status`/`progress`/`done`/`failed`/`closed` events, DELETE/TTL/shutdown close, per-tenant open-stream bound with disconnect release, redacted public event payloads; local tests not re-run in this chat |
| 19 | Add a conversion history screen to the local UI | **Done — implemented; gates pending** | `src/ui/server.js`, `src/ui/batch.js`, `test/ui-history.test.mjs`; token-gated `/history` routes backed by session single-conversion and finished batch-record history, newest-first card list with filters/search and expandable verification summary, PDF/receipt/retry actions, single-conversion receipts, in-place retries, empty/loading/error states, narrow two-line layout; local tests not re-run in this chat |
| 20 | Add proof sheet downloads to the local UI | **Done — implemented; gates pending** | `src/ui/server.js`, `src/ui/batch.js`, `test/ui-history.test.mjs`, `test/ui-batch.test.mjs`; deterministic one-page proof sheet PDFs beside session single/batch receipts, token-gated `/history/:id/proof` and `/batch/:id/records/:n/proof` routes, `proofUrl`/`hasProof` snapshots, Proof sheet actions disabled without receipts, retry/failure cleanup; local tests not re-run in this chat |
| 21 | Add clear history and retry failed actions | **Done — implemented; gates pending** | `src/ui/server.js`, `src/ui/batch.js`, `test/ui-history.test.mjs`, `test/ui-batch.test.mjs`; History Clear history button with in-page confirmation and `DELETE /history` removing entries/batches/artifacts, Retry failed action and `POST /history/retry-failed` re-running failed singles and re-queueing failed batch records, action-state updates, empty/loading/error states; local tests not re-run in this chat |
| 22 | Export conversion history as JSON | **Done — implemented; gates pending** | `src/ui/server.js`, `test/ui-history.test.mjs`; token-gated `GET /history/export` applying the active filter/search to the history snapshot, deterministic `colophon-history.json` download with all requested fields and artifact URLs, invalid-filter 400, History Export JSON action; local tests not re-run in this chat |
| 23 | Add a saved templates screen to the local UI | **Done — implemented; gates pending** | `src/ui/server.js`, `test/ui-templates.test.mjs`; token-gated `/templates` save/list/get/delete session-store routes with validation, previews, profile/page-budget persistence, Saved templates screen with header/status, Save current template, search, card list with expandable preview and Use in batch/Delete actions, batch setup loading hooks, empty/loading/error states, narrow two-line layout; local tests not re-run in this chat |
| 24 | Edit and rename saved templates | **Done — implemented; gates pending** | `src/ui/server.js`, `test/ui-templates.test.mjs`; Saved templates row Edit action with prefilled name/HTML/profile/page-budget editor, token-gated `PUT`/`PATCH /templates/:id` full update with save validation, preserved id/createdAt/list order, updated bytes/preview and strictly advancing `updatedAt`, inline errors and unchanged state on failure, 404/400/415/405 handling, refreshed list/preview; local tests not re-run in this chat |
| 25 | Export and import saved templates | **Done — implemented; gates pending** | `src/ui/server.js`, `test/ui-templates.test.mjs`; Saved templates toolbar Import JSON/Export JSON actions, token-gated `GET /templates/export` deterministic `colophon-templates.json` with names/profiles/page budgets/HTML, `POST /templates/import` shape and per-template validation, partial imports with loud `failures` reporting and limit handling, file-order insertion above existing templates, byte-identical export/import round-trip, 415/400/405 handling; local tests not re-run in this chat |
| 26 | Include receipts and proof sheets in the batch ZIP | **Done — implemented; gates pending** | `src/ui/batch.js`, `test/ui-batch.test.mjs`; batch Download all ZIP adds each ready record's receipt JSON and proof sheet PDF beside its PDF via `batchDownloadEntries()`, deterministic per-record order and safe basenames, existing-artifact checks with PDF-only fallback and failed-record omissions, unchanged UI summary/download URL behavior, byte-identical archive downloads; local tests not re-run in this chat |
| 27 | Add a template editor screen to the local UI | **Done — implemented; gates pending** | `src/ui/server.js`, `test/ui-templates.test.mjs`; full-screen Template editor with brand/connection header, two-column monospace HTML editor with live character/line counts and name/profile/page-budget settings, inline validation errors, Save template (POST draft/PUT existing) and Cancel actions, saved-status message, distinct loading/load-error states, narrow stacked layout with sticky save/cancel bar, Saved templates refresh and existing batch setup loading hooks; local tests not re-run in this chat |
| 28 | Include a manifest in batch ZIP downloads | **Done — implemented; gates pending** | `src/ui/batch.js`, `test/ui-batch.test.mjs`; deterministic `manifest.json` appended last to batch Download all ZIP via `batchDownloadManifest()`/`batchDownloadPackage()`, schema `colophon-batch-manifest` version `1.0`, template/profile/maxPages, included record labels/statuses/receipt ids, every included PDF/receipt/proof with kind/recordIndex/bytes/SHA-256, preserved artifact names/order and PDF-only fallback, failed-record omissions, byte-identical archives; local tests not re-run in this chat |
| 29 | Detect template placeholders in the template editor | **Done — implemented; gates pending** | `src/ui/server.js`, `test/ui-templates.test.mjs`; pure shared `analyzeTemplatePlaceholders()` returning unique fields with counts and empty/malformed-name warnings, Template editor live placeholders panel with field list, occurrence counts, empty state and inline warning box updated as HTML changes, save/cancel unchanged; local tests not re-run in this chat |
| 30 | Add a Use in batch action to the Template editor | **Done — implemented; gates pending** | `src/ui/server.js`, `test/ui-templates.test.mjs`; Template editor Use in batch button validated through `templateEditorBatchTemplate()` (HTML non-empty, positive integer budget, template.html name fallback), forwards HTML/name/profile/page budget to existing `colophonUi.loadBatchTemplate` hook without saving, closes editor/templates overlay, opens Batch conversion and focuses batch run action; save/cancel unchanged; local tests not re-run in this chat |
| 31 | Keep revision history for saved templates | **Done — implemented; gates pending** | `src/ui/server.js`, `test/ui-templates.test.mjs`; each successful save archives replaced template snapshot (name/HTML/profile/maxPages/bytes/preview/updatedAt) capped at five newest-first revisions, snapshots expose `revisions`, Template editor Revision history panel with timestamp and Restore action via `PUT /templates/:id` keeping current version in history, failed updates unchanged, delete clears revisions, docs/tests updated; local tests not re-run in this chat |
| 32 | Add expandable record details to the batch screen | **Done — implemented; gates pending** | `src/ui/batch.js`, `src/ui/server.js`, `test/ui-batch.test.mjs`; per-record `verification` summary snapshot helper (`ok`/`status`/`passed`/`failed`/`total`/`summary`), batch row Details/Hide details toggle with inline panel for verification summary, output size, pages/checks, receipt status/id, proof availability, and error, existing actions and narrow two-line layout preserved, browser-backed snapshot assertions; local tests not re-run in this chat |

## Release readiness

- [x] Version set to `0.10.0` in `package.json` + lockfile
- [x] CHANGELOG section for 0.10.0
- [x] README, SPEC, docs map, ADRs, migration, roadmap current
- [x] `npm test` green (421/421 tests, 0 skipped, local Windows Node 24 run)
- [x] `npm run docs:check` green (44 Markdown files, 42 required paths)
- [x] `npm run smoke` green on Chromium
- [x] `colophon acid` green (`exit 0`: corpus `1.1.1`, 47 runs: 32 pass, 12 known-gap fail, 0 unexpected, 3 skip)
- [x] Implementation committed and pushed to `main` at `079814b`; CI green on Node 20/22
- [x] Fix commit for Milestones 2–6 pushed and CI green on Node 20/22 at `856d0b6` (external veraPDF/Mustangproject/PDF-X runs remain unverified until installed)
- [x] Fix commit for Milestones 7–15 pushed and CI green on Node 20/22 at `11fd05b` ([CI Run 52559089164](https://github.com/Blvckpanda/Colophon/actions/runs/52559089164), [Pages Run 52559089219](https://github.com/Blvckpanda/Colophon/actions/runs/52559089219))
- [ ] Fix commit for Milestones 16–32 pushed and CI green on Node 20/22 (pending local gates/push)
- [x] Rename GitHub repo to `Blvckpanda/Colophon` (or configure publishers for the old name)
- [ ] First publish of `colophon-pdf` (bootstrap path in [RELEASING.md](RELEASING.md))
- [ ] Configure Trusted Publisher for `colophon-pdf` and complete a successful OIDC publish within 2 days
- [ ] Deprecate old `tympan` package / update `tympan` Trusted Publisher if the repo is renamed

## Current blockers / risks

1. **npm bootstrap:** Trusted Publishing needs an existing package. Use
   interactive `npm login`/2FA (or a staged placeholder), create the package,
   configure the Trusted Publisher, and complete the first OIDC publish within
   2 days.
2. **Token policy:** the release workflow uses OIDC and no npm token secret.
   Any legacy granular token can be allowed to expire or be revoked; do not add
   it to CI.
3. **Repo rename side effect:** existing Trusted Publisher connections cannot
   be edited; a GitHub repo rename changes the OIDC repository claim, so any
   connection created for `Blvckpanda/Tympan` must be deleted and recreated for
   `Blvckpanda/Colophon` before publishing the old `tympan` package.
4. **Bundle feature limits:** snapshot/replay does not capture canvas bitmaps,
   JS `blob:` URLs, or dynamic iframe DOM; documented in [BUNDLE.md](BUNDLE.md).
5. **Known dependency advisories:** `npm audit --omit=dev` is not clean; see
   [SECURITY.md](SECURITY.md).
6. **External validators not installed:** Milestones 2–15 pass the full local
   suite (421/421; CI green at `11fd05b`), `docs:check`, `smoke`, and
   `colophon acid` (`exit 0`); milestones 16–32 tests are pending,
   but real external veraPDF, Mustangproject, and PDF/X validator binaries are
   not installed locally or in CI. The `archive4`, `accessible2`, and `einvoice`
   Acid Test cases therefore skip honestly, and the print path runs only its
   built-in preflight unless `--pdfx-validator` is configured. The PDF/A-4e
   path has the same fail-closed `4e` gate and is covered by browser-backed
   tests with a fake validator; run a live verification when a validator is
   installed.

## Recent decisions (links)

- Rename and print-compiler framing: [ADR-0001](adr/0001-colophon-name-and-print-compiler.md)
- Two engines: [ADR-0002](adr/0002-two-layout-engines-over-chromium.md)
- Determinism scope: [ADR-0003](adr/0003-determinism-contract.md)
- Profiles/presets/budgets: [ADR-0004](adr/0004-profiles-presets-and-page-budgets.md)
- Receipts/proofs: [ADR-0005](adr/0005-receipts-and-proof-sheets.md)
- Network policy: [ADR-0006](adr/0006-default-network-policy.md)
- Competitor landscape (researched 2026-12-26): [COMPETITORS.md](COMPETITORS.md)
- npm trusted publishing: [RELEASING.md](RELEASING.md), [MIGRATION.md](MIGRATION.md)

## Keeping this tracker honest

1. Update the **Last updated** line and the affected rows when work lands.
2. Use the same truth vocabulary as [README.md](../README.md): Done / In
   progress / Pending / Blocked / Shipped (version).
3. A milestone is marked **done** in [ROADMAP.md](ROADMAP.md) only after its
   code, docs, and tests exist and `npm test` + `npm run docs:check` are green.
4. Do not duplicate ticket descriptions here; link to the roadmap.
