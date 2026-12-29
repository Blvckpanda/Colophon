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
| Roadmap milestone 4 — visual page-layout inspector | Done; locally verified | `src/inspector.js`, preview/local UI inspector + trace export, CLI `preview --trace`, `test/inspector.test.mjs`; preview `<title>` escaping, loopback Host gate, POST-only `/refresh` |
| Roadmap milestone 5 — Paged Media Acid Test | Done; locally verified | `src/acid-corpus.js`, `src/acid.js`, bundled OFL fonts in `assets/fonts/` (including `acid-japanese-noto.woff2` kana subset), corpus `1.1.1` (`9c23a21b0f07977d`), CLI `acid`, `docs/ACID.md`, `test/acid.test.mjs`; 47 runs: 32 pass, 12 known-gap fail, 0 unexpected, 3 skips |
| Roadmap milestone 6 — print + e-invoice profiles | Done; locally verified (external validators unverified) | `src/print.js`, `src/einvoice.js`, validator adapters (Mustangproject `--help` probe + optional PDF/X), PDF/X-4 `%PDF-1.6` + `/Trapped /False`, PDF/X-6 & PDF/A-4 trailer `/Info` omission, XXE rejection, `BleedBox`-scoped background-matched RGB bleed fill, XObject stream unwrapping, `test/print-einvoice.test.mjs`; real veraPDF/Mustangproject/PDF-X runs pending installation |
| npm first-publish bootstrap | Blocked on maintainer action | `colophon-pdf` is a new package; a package must exist before a Trusted Publisher can be configured. See [RELEASING.md](RELEASING.md) |
| GitHub repository rename (`Tympan` → `Colophon`) | Done | Repository is live at `Blvckpanda/Colophon` |
| CI on `main` | Fix awaiting CI | Last run at `c0c0449` ([Run 52515154298](https://github.com/Blvckpanda/Colophon/actions/runs/52515154298)) failed 4 tests in `test/invoice.test.mjs`; fix commit passes 421/421 locally on Windows Node 24 |

## Milestones

| # | Milestone | Status | Blocking / next |
|---|---|---|---|
| 1 | Add a capture bundle and replay | **Done — CI-verified at `079814b`** | Ticket complete; next: milestone 2 |
| 2 | Add page-budget fitting strategies | **Done — locally verified** | `test/fit.test.mjs` passing; awaiting green CI on fix commit |
| 3 | Add a PDF 2.0 standards pack: PDF/A-4 and PDF/UA-2 | **Done — locally verified (real veraPDF unverified)** | `test/pdf2.test.mjs` passing (13/13); real veraPDF binary not installed locally or in CI |
| 4 | Build the visual page-layout inspector | **Done — locally verified** | `test/inspector.test.mjs` and `test/preview.test.mjs` passing; awaiting green CI on fix commit |
| 5 | Ship the Paged Media Acid Test | **Done — locally verified** | Corpus `1.1.1` (`9c23a21b0f07977d`): 32 pass, 12 known gap, 0 unexpected, 3 skip (`exit 0`); awaiting green CI on fix commit |
| 6 | Add print and e-invoice profiles | **Done — locally verified (external validators unverified)** | `test/print-einvoice.test.mjs` passing; `standards-pdfx4` passing in Acid Test; real veraPDF/Mustangproject/PDF-X runs still needed for third-party compliance |
| 7 | Variable-data batch conversion | **Done — locally verified** | `src/records.js`, CLI `colophon batch`, `convertRecords()`, `test/records.test.mjs`; fixed `$&` HTML-replacement corruption in `src/flow.js`/`src/pipeline.js`; visual PDF + proof sheet verified; awaiting CI on fix commit |
| 8 | Add a batch conversion screen to the local UI | **Done — locally verified** | `src/ui/server.js`, `src/ui/batch.js`, `test/ui-batch.test.mjs`; hardened `buildStoredZip()` with Zip Slip guard + UTF-8 flag bit 11 (verified with .NET `ZipFile`); awaiting CI on fix commit |
| 9 | Add prepress imposition for print | **Done — locally verified** | `src/print.js`, CLI `--impose`/`--gutter`, `test/imposition.test.mjs`; fixed blank-slot ghost ticks and outer bleed-band tick overlap; visually verified 5p `2x2` and 4p booklet sheets; awaiting CI on fix commit |
| 10 | Generate Factur-X XML from invoice data | **Done — locally verified (external Mustangproject unverified)** | `src/invoice.js`, CLI `colophon invoice` and `--invoice-data`, `test/invoice.test.mjs`; fixed HTML closing-tag parser bug, Factur-X CII `currencyID` placement, `BR-CL-25` `schemeID="EM"`, `MINIMUM` payment-terms omission, and exempt/Z VAT-rate check; awaiting CI on fix commit |
| 11 | Add the PDF/A-4e engineering profile | **Done — locally verified (external veraPDF unverified)** | `src/pdf2.js`/`src/tagged.js`/`src/validator.js`/`src/profiles.js`/`src/receipt.js`, CLI `--pdfa4e`, `test/pdf2.test.mjs`, `test/profiles.test.mjs`, `test/cli-contracts.test.mjs`, `test/cache-key.test.mjs`; added `MAX_ATTACHMENTS = 64` cap; real veraPDF `4e` not installed locally or in CI |
| 12 | Verify receipts offline | **Done — locally verified** | `src/receipt.js` pure `verifyReceipt(receipt, pdfBytes)`, CLI `colophon verify-receipt`, `test/receipt.test.mjs`; tightened check rejecting `status: "passed"` validator-gated receipts without `standardsValidation`; awaiting CI on fix commit |
| 13 | Embed 3D models as PDF/A-4e annotations | **Done — locally verified (external veraPDF unverified)** | `src/pdf2.js`, `src/pipeline.js`, `test/pdf2.test.mjs`; fixed out-of-directory oracle leak by enforcing lexical + realpath confinement before `statSync()`; real veraPDF `4e` not installed locally or in CI |
| 14 | Add running page headers | **Done — locally verified** | `src/flow.js`, `src/pipeline.js`, CLI `--page-header`/`--skip-first-page-header`, `test/w3.test.mjs`; escaped `<`, `>`, and line breaks in `cssString()` (`</style>` breakout fix) and replaced raw string substitutions with replacer functions; visually verified skip-first + page 2–3 headers; awaiting CI on fix commit |
| 15 | Expose contract profiles over the HTTP service | **Done — locally verified** | `src/serve.js`, CLI `colophon serve --validator/--facturx-validator/--pdfx-validator`, `test/serve.test.mjs`; added admission validation (400) for `pageHeader`/`pageHeaderSkipFirst` and missing-XML `einvoice`, plus resolved/slash-swapped validator and `workdir` path redaction; awaiting CI on fix commit |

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
- [ ] Fix commit for Milestones 7–15 pushed and CI green on Node 20/22 (awaiting push/CI after `c0c0449` audit fixes)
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
   suite (421/421), `docs:check`, `smoke`, and `colophon acid` (`exit 0`),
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
