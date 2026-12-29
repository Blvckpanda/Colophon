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
| Roadmap milestone 2 — page-budget fitting | Done; locally verified (awaiting CI) | `src/fit.js`, `src/pipeline.js`, CLI `--fit-template`/`--fit-slot`, receipt/proof/report records, `test/fit.test.mjs` |
| Roadmap milestone 3 — PDF 2.0 standards pack | Done; locally verified (external veraPDF unverified) | `src/pdf2.js`, `src/validator.js`, CLI `--pdfa4`/`--pdfa4f`/`--pdfa4e`/`--tagged2`/`--attach`/`--validator`, receipt/proof validator gate records, `test/pdf2.test.mjs`; real veraPDF binary not installed locally or in CI |
| Roadmap milestone 4 — visual page-layout inspector | Done; locally verified (awaiting CI) | `src/inspector.js`, preview/local UI inspector + trace export, CLI `preview --trace`, `test/inspector.test.mjs`; preview `<title>` escaping, loopback Host gate, POST-only `/refresh` |
| Roadmap milestone 5 — Paged Media Acid Test | Done; locally verified (awaiting CI) | `src/acid-corpus.js`, `src/acid.js`, bundled OFL fonts in `assets/fonts/` (including `acid-japanese-noto.woff2` kana subset), corpus `1.1.1` (`9c23a21b0f07977d`), CLI `acid`, `docs/ACID.md`, `test/acid.test.mjs`; 47 runs: 32 pass, 12 known-gap fail, 0 unexpected, 3 skips |
| Roadmap milestone 6 — print + e-invoice profiles | Done; locally verified (external validators unverified) | `src/print.js`, `src/einvoice.js`, validator adapters (Mustangproject `--help` probe + optional PDF/X), PDF/X-4 `%PDF-1.6` + `/Trapped /False`, PDF/X-6 & PDF/A-4 trailer `/Info` omission, XXE rejection, `BleedBox`-scoped background-matched RGB bleed fill, XObject stream unwrapping, `test/print-einvoice.test.mjs`; real veraPDF/Mustangproject/PDF-X runs pending installation |
| npm first-publish bootstrap | Blocked on maintainer action | `colophon-pdf` is a new package; a package must exist before a Trusted Publisher can be configured. See [RELEASING.md](RELEASING.md) |
| GitHub repository rename (`Tympan` → `Colophon`) | Done | Repository is live at `Blvckpanda/Colophon` |
| CI on `main` | **Green** | [Run 52335998100](https://github.com/Blvckpanda/Colophon/actions/runs/52335998100) at `856d0b6`: both Node 20 and Node 22 test jobs passed (362/362 tests, docs check, smoke, and Acid Test `32 pass, 12 known-gap fail, 0 unexpected, 3 skip`); GitHub Pages succeeded |

## Milestones

| # | Milestone | Status | Blocking / next |
|---|---|---|---|
| 1 | Add a capture bundle and replay | **Done — CI-verified at `079814b`** | Ticket complete; next: milestone 2 |
| 2 | Add page-budget fitting strategies | **Done — locally verified** | `test/fit.test.mjs` passing; awaiting green CI on fix commit |
| 3 | Add a PDF 2.0 standards pack: PDF/A-4 and PDF/UA-2 | **Done — locally verified (real veraPDF unverified)** | `test/pdf2.test.mjs` passing (13/13); real veraPDF binary not installed locally or in CI |
| 4 | Build the visual page-layout inspector | **Done — locally verified** | `test/inspector.test.mjs` and `test/preview.test.mjs` passing; awaiting green CI on fix commit |
| 5 | Ship the Paged Media Acid Test | **Done — locally verified** | Corpus `1.1.1` (`9c23a21b0f07977d`): 32 pass, 12 known gap, 0 unexpected, 3 skip (`exit 0`); awaiting green CI on fix commit |
| 6 | Add print and e-invoice profiles | **Done — locally verified (external validators unverified)** | `test/print-einvoice.test.mjs` passing; `standards-pdfx4` passing in Acid Test; real veraPDF/Mustangproject/PDF-X runs still needed for third-party compliance |
| 7 | Variable-data batch conversion | Implemented | `src/records.js`, CLI `colophon batch`, `convertRecords()`, `test/records.test.mjs`, docs/API/CLI/TESTING; run gates/CI before treating the follow-up as release-verified |
| 8 | Add a batch conversion screen to the local UI | Implemented | `src/ui/server.js`, `src/ui/batch.js`, `test/ui-batch.test.mjs`, docs/API/CONCEPTS/ARCHITECTURE/TESTING; reuses the records parsers, `createJobQueue()` and `convertMany()`; run gates/CI before treating as release-verified |
| 9 | Add prepress imposition for print | Implemented | `src/print.js` (grid/booklet plans, Form XObject placement, per-page crop ticks, preflight, receipt/proof), CLI `--impose`/`--gutter`, `test/imposition.test.mjs`, docs/CLI/API/PROFILES/STANDARDS/RECEIPT/TESTING/DETERMINISM/BUNDLE; run gates/CI before treating as release-verified |
| 10 | Generate Factur-X XML from invoice data | Implemented | `src/invoice.js` (JSON/HTML data validation and CII XML authoring at MINIMUM/EN 16931), `convert({ invoiceData })`, CLI `colophon invoice` and `--invoice-data`, inferred conformance/guideline in result/receipt, `test/invoice.test.mjs`, docs/CLI/API/PROFILES/STANDARDS/RECEIPT/TESTING/DETERMINISM/BUNDLE; run gates/CI before treating as release-verified |
| 11 | Add the PDF/A-4e engineering profile | Implemented | `src/pdf2.js`/`src/tagged.js`/`src/validator.js`/`src/profiles.js`/`src/receipt.js` (profile `archive4e`, flag `--pdfa4e`, pdfaid:conformance E, engineering-file AFRelationship/3D/annotation preflight, fail-closed veraPDF `4e` gate, claim/verdict records), `test/pdf2.test.mjs`, `test/profiles.test.mjs`, `test/cli-contracts.test.mjs`, `test/cache-key.test.mjs`, docs/CLI/API/PROFILES/STANDARDS/RECEIPT/TESTING/DETERMINISM/CONCEPTS/ARCHITECTURE; gates not run in this environment |
| 12 | Verify receipts offline | Implemented | `src/receipt.js` pure `verifyReceipt(receipt, pdfBytes)` helper, CLI `colophon verify-receipt <receipt.json> --pdf <file>`, `test/receipt.test.mjs` matching/tampered/malformed/missing-file cases, docs/CLI/API/RECEIPT/TESTING/CONCEPTS/ROADMAP; gates not run in this environment |
| 13 | Embed 3D models as PDF/A-4e annotations | Implemented | `src/pdf2.js` source `data-engineering-model` collection/resolution (confined local `.u3d`/`.prc`, unsupported/missing/escape rejection), 3D stream + `/Subtype /3D` annotation with `/3DD`, appearance stream and `/AF` `/AFRelationship /Source`, preflight checks, capture-snapshot model inlining for replay, content-hash mixing; `src/pipeline.js` wiring; `test/pdf2.test.mjs` pure and browser-backed tests; docs/CLI/API/STANDARDS/PROFILES/CONCEPTS/ARCHITECTURE/TESTING/ROADMAP; gates not run in this environment |
| 14 | Add running page headers | Implemented | `src/flow.js` top-margin `@top-left` margin box with `{page}`/`{pages}` CSS counters, `{title}` resolution, and `@page :first` skip-first suppression; `src/pipeline.js` flow-only validation, wrapped header options, content-hash participation, and result/report/receipt/proof-sheet recording; CLI `--page-header`/`--skip-first-page-header`, bundle/serve allowlists, `types/index.d.ts`, tests in `test/w3.test.mjs`, `test/cli-contracts.test.mjs`, `test/cache-key.test.mjs`, `test/receipt.test.mjs`, docs/CLI/API/CONCEPTS/RECEIPT/SERVE/TESTING/DETERMINISM; gates not run in this environment |
| 15 | Expose contract profiles over the HTTP service | Implemented | `src/serve.js` job-option allowlist for contract `profile`, PDF 2.0 claims (`pdfa4`, `pdfa4Conformance`, `tagged2`), `attachments`, and einvoice inputs with admission validation; explicit `400` rejection of client-supplied validator paths and server-configured `validatorPath`/`facturxValidatorPath`/`pdfxValidatorPath` flags/env (passed to conversion, redacted from public reports); job reports now record profile, standards tails, standardsValidation, claims/verdict, and retain the report on failed-gate jobs; CLI `colophon serve --validator/--facturx-validator/--pdfx-validator`, tests in `test/serve.test.mjs`, docs/SERVE/CLI/API/ARCHITECTURE/SECURITY/DEPLOYMENT/TESTING; gates not run in this environment |

## Release readiness

- [x] Version set to `0.10.0` in `package.json` + lockfile
- [x] CHANGELOG section for 0.10.0
- [x] README, SPEC, docs map, ADRs, migration, roadmap current
- [x] `npm test` green (362/362 tests, 0 skipped, local Windows Node 24 run)
- [x] `npm run docs:check` green (44 Markdown files, 42 required paths)
- [x] `npm run smoke` green on Chromium
- [x] `colophon acid` green (`exit 0`: corpus `1.1.1`, 47 runs: 32 pass, 12 known-gap fail, 0 unexpected, 3 skip)
- [x] Implementation committed and pushed to `main` at `079814b`; CI green on Node 20/22
- [x] Fix commit for Milestones 2–6 pushed and CI green on Node 20/22 at `856d0b6` (external veraPDF/Mustangproject/PDF-X runs remain unverified until installed)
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
6. **External validators not installed:** Milestones 2–6 pass the full local
   suite (362/362), `docs:check`, `smoke`, and `colophon acid` (`exit 0`),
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
