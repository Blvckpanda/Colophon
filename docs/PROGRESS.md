# Progress tracker

> **Last updated:** 2026-12-31 · **Version:** 0.10.1 (prepared on `main`; awaiting CI & tag) · **Branch:** `main`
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
| Landing page redesign | Done (reworked for `0.10.1`) | `landing/` leads with real HTML-vs-clipped-PDF comparison PNGs and actual Colophon failure output; WCAG 2.2 AA contrast 14/14; 390/768/1440px visual QA clean (`0` errors, `0` warnings, `0` text under `12px`); stale pre-release line removed |
| **0.10.1 content-loss, RTL, Docker & PDF.js fixes** | Implemented; verifying CI | HTML-vs-PDF text completeness check (`--content-threshold`, `--no-content-check`, receipt `content-completeness`), `semantic-children` -> `whole-document` fallback + oversized auto-flow, eager lazy images + scroll reveal + scroll-container expansion, Arabic/RTL `--probe`, `PLAYWRIGHT_BROWSERS_PATH` + pinned Chromium discovery, clean CLI errors, flow `compiled N page(s)` log, `src/pipeline.js` LF endings, `pdfjs-dist@4.10.38` (`0` production advisories), `test/content-loss.test.mjs` |
| **Roadmap milestone 1 — capture bundle & replay** | **Done — CI-verified** | `src/bundle.js`, CLI `bundle`/`replay`, receipt bundle fields, `docs/BUNDLE.md`, `test/bundle.test.mjs` |
| Roadmap milestone 2 — page-budget fitting | Done; CI-verified at `11fd05b` | `src/fit.js`, `src/pipeline.js`, CLI `--fit-template`/`--fit-slot`, receipt/proof/report records, `test/fit.test.mjs` |
| Roadmap milestone 3 — PDF 2.0 standards pack | Done; `archive4`/`4f`/`4e` real-validator verified (`accessible2` fails honestly on Chromium/Skia gaps) | `src/pdf2.js`, `src/validator.js`, CLI `--pdfa4`/`--pdfa4f`/`--pdfa4e`/`--tagged2`/`--attach`/`--validator`, receipt/proof validator gate records, `test/pdf2.test.mjs`; 2026-12-29 local `veraPDF 1.30.4`: `4`, `4f`, and `4e` (including `data-engineering-model` U3D 3D annotation) passed; `ua2` failed honestly on Chromium/Skia `ISO 14289-2:2024 §8.2.2`, `8.2.4`, and `ISO 32005:2023 Table 5` (see [STANDARDS.md](STANDARDS.md)) |
| Roadmap milestone 4 — visual page-layout inspector | Done; locally verified | `src/inspector.js`, preview/local UI inspector + trace export, CLI `preview --trace`, `test/inspector.test.mjs`; preview `<title>` escaping, loopback Host gate, POST-only `/refresh` |
| Roadmap milestone 5 — Paged Media Acid Test | Done; locally verified (default + real validators) | `src/acid-corpus.js`, `src/acid.js`, bundled OFL fonts in `assets/fonts/` (including `acid-japanese-noto.woff2` kana subset), corpus `1.1.1` (`9c23a21b0f07977d`), CLI `acid`, `docs/ACID.md`, `test/acid.test.mjs`; default CI mode: 44 runs (`32 pass, 12 known-gap fail, 0 unexpected, 3 skip`); 2026-12-29 local real validators (`veraPDF 1.30.4` + `Mustangproject 2.27.0`): 47 runs (`34 pass, 13 fail: 12 known gap, 1 unexpected standards-pdfua2, 0 skip`) |
| Roadmap milestone 6 — print + e-invoice profiles | Done; `einvoice` real-validator verified (external PDF/X unverified) | `src/print.js`, `src/einvoice.js`, validator adapters (Mustangproject `--help` probe + Windows `.bat`/`.cmd` safe spawn + optional PDF/X), PDF/X-4 `%PDF-1.6` + `/Trapped /False`, PDF/X-6 & PDF/A-4 trailer `/Info` omission, XXE rejection, `BleedBox`-scoped background-matched RGB bleed fill, XObject stream unwrapping, `test/print-einvoice.test.mjs`; 2026-12-29 local `veraPDF 1.30.4 -f 3b` + `Mustangproject 2.27.0` passed `MINIMUM` JSON, `EN 16931` JSON, HTML `data-invoice`, and Acid `standards-facturx`; external PDF/X binary still unverified |
| npm first-publish bootstrap & Trusted Publisher | **Done — `0.10.0` live via OIDC** | `colophon-pdf@0.10.0` published `2026-12-31T07:28:26Z` via [Release Run 52922947237](https://github.com/Blvckpanda/Colophon/actions/runs/52922947237) (no token, SLSA v1 provenance [logIndex 4664775394](https://search.sigstore.dev/?logIndex=4664775394)); [GitHub Release `v0.10.0`](https://github.com/Blvckpanda/Colophon/releases/tag/v0.10.0) live; clean `npx -y colophon-pdf@latest doctor` passed |
| GitHub repository rename (`Tympan` → `Colophon`) | Done | Repository is live at `Blvckpanda/Colophon` |
| CI on `main` | **Green at `bf51e65`** | [Run 52725364336](https://github.com/Blvckpanda/Colophon/actions/runs/52725364336) at `bf51e65`: all 4 jobs (`ubuntu-latest` Node 20/22/24, `windows-latest` Node 24) passed `472/472` (`0` fail, `0` skipped, docs check OK, smoke OK, Acid Test `32 pass, 12 known gap, 0 unexpected, 3 skip`) |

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
| 16 | Add placeholders to running footers | **Done — CI-verified at `951877d`** | `src/flow.js`, `src/pipeline.js`, `src/receipt.js`, `src/serve.js`, CLI `--page-footer`, `test/w3.test.mjs`, `test/cli-contracts.test.mjs`, `test/cache-key.test.mjs`, `test/receipt.test.mjs`, `test/serve.test.mjs`; visually verified `{title}` / `{page}` / `{pages}` in 2026-12-29 matrix |
| 17 | Serve job receipts and proof sheets over HTTP | **Done — CI-verified at `951877d` + audit fix** | `src/serve.js`, `src/serve-state.js`, `test/serve.test.mjs`, `test/serve-state.test.mjs`; fixed `finishedAt` race and `/pdf` `existsSync` 409 parity (2026-12-29) |
| 18 | Stream HTTP job progress with SSE | **Done — CI-verified at `951877d` + audit fix** | `src/serve.js`, `test/serve.test.mjs`; fixed terminal `finishedAt` ordering and guarded `res.write()` against disconnects (2026-12-29) |
| 19 | Add a conversion history screen to the local UI | **Done — CI-verified at `951877d` + live DOM test** | `src/ui/server.js`, `src/ui/batch.js`, `test/ui-history.test.mjs`, `test/ui-browser.test.mjs`; inline SVG favicon eliminates `/favicon.ico` 403 |
| 20 | Add proof sheet downloads to the local UI | **Done — CI-verified at `951877d`** | `src/ui/server.js`, `src/ui/batch.js`, `test/ui-history.test.mjs`, `test/ui-batch.test.mjs` |
| 21 | Add clear history and retry failed actions | **Done — CI-verified at `951877d`** | `src/ui/server.js`, `src/ui/batch.js`, `test/ui-history.test.mjs`, `test/ui-batch.test.mjs` |
| 22 | Export conversion history as JSON | **Done — CI-verified at `951877d` + live DOM test** | `src/ui/server.js`, `test/ui-history.test.mjs`, `test/ui-browser.test.mjs` |
| 23 | Add a saved templates screen to the local UI | **Done — CI-verified at `951877d`** | `src/ui/server.js`, `test/ui-templates.test.mjs` |
| 24 | Edit and rename saved templates | **Done — CI-verified at `951877d` + live DOM test** | `src/ui/server.js`, `test/ui-templates.test.mjs`, `test/ui-browser.test.mjs` |
| 25 | Export and import saved templates | **Done — CI-verified at `951877d`** | `src/ui/server.js`, `test/ui-templates.test.mjs` |
| 26 | Include receipts and proof sheets in the batch ZIP | **Done — CI-verified at `951877d` + live DOM test** | `src/ui/batch.js`, `test/ui-batch.test.mjs`, `test/ui-browser.test.mjs` |
| 27 | Add a template editor screen to the local UI | **Done — CI-verified at `951877d` + live DOM test** | `src/ui/server.js`, `test/ui-templates.test.mjs`, `test/ui-browser.test.mjs` |
| 28 | Include a manifest in batch ZIP downloads | **Done — CI-verified at `951877d` + live DOM test** | `src/ui/batch.js`, `test/ui-batch.test.mjs`, `test/ui-browser.test.mjs` (`colophon-batch-manifest` `1.0` SHA-256 tie-out verified) |
| 29 | Detect template placeholders in the template editor | **Done — CI-verified at `951877d` + live DOM test** | `src/ui/server.js`, `test/ui-templates.test.mjs`, `test/ui-browser.test.mjs` (note: unclosed `{{oops` tokens are not flagged) |
| 30 | Add a Use in batch action to the Template editor | **Done — CI-verified at `951877d` + live DOM test** | `src/ui/server.js`, `test/ui-templates.test.mjs`, `test/ui-browser.test.mjs` |
| 31 | Keep revision history for saved templates | **Done — CI-verified at `951877d` + live DOM test** | `src/ui/server.js`, `test/ui-templates.test.mjs`, `test/ui-browser.test.mjs` |
| 32 | Add expandable record details to the batch screen | **Done — CI-verified at `951877d` + live DOM test** | `src/ui/batch.js`, `src/ui/server.js`, `test/ui-batch.test.mjs`, `test/ui-browser.test.mjs` |

## Release readiness

- [x] Version set to `0.10.0` in `package.json` + lockfile
- [x] CHANGELOG section for 0.10.0
- [x] README, SPEC, docs map, ADRs, migration, roadmap current
- [x] `npm test` green (`448/448` in CI at `951877d`; locally `450/451` parallel + `test/ui-browser.test.mjs` `1/1` after 180s timeout bump)
- [x] `npm run docs:check` green (44 Markdown files, 42 required paths)
- [x] `npm run smoke` green on Chromium
- [x] `colophon acid` green in default CI mode (`exit 0`: corpus `1.1.1`, 44 runs: 32 pass, 12 known-gap fail, 0 unexpected, 3 skip); local real-validator run (`veraPDF 1.30.4` + `Mustangproject 2.27.0`) recorded 47 runs: 34 pass, 13 fail (12 known gap, 1 unexpected `standards-pdfua2`), 0 skip
- [x] Implementation committed and pushed to `main` at `079814b`; CI green on Node 20/22
- [x] Fix commit for Milestones 2–6 pushed and CI green on Node 20/22 at `856d0b6`
- [x] Fix commit for Milestones 7–15 pushed and CI green on Node 20/22 at `11fd05b` ([CI Run 52559089164](https://github.com/Blvckpanda/Colophon/actions/runs/52559089164), [Pages Run 52559089219](https://github.com/Blvckpanda/Colophon/actions/runs/52559089219))
- [x] Milestones 16–32 pushed at `951877d` and CI green on Node 20/22 ([CI Run 52611252556](https://github.com/Blvckpanda/Colophon/actions/runs/52611252556)); audit/hardening follow-up committed on `main`
- [x] Rename GitHub repo to `Blvckpanda/Colophon` (or configure publishers for the old name)
- [x] First publish of `colophon-pdf` placeholder (`0.0.1`, `2026-12-29T23:34:09Z`; deprecate now that `0.10.0` is live)
- [x] Network-gate filtering-proxy fix green on all 4 CI matrix jobs (`ubuntu` 20/22/24, `windows` 24) at `bf51e65` ([Run 52725364336](https://github.com/Blvckpanda/Colophon/actions/runs/52725364336))
- [x] Configure Trusted Publisher for `colophon-pdf` and complete a successful OIDC publish (`v0.10.0`, [Release Run 52922947237](https://github.com/Blvckpanda/Colophon/actions/runs/52922947237), `https://search.sigstore.dev/?logIndex=4664775394`)
- [x] Verify `npm view colophon-pdf version` (`0.10.0`, `latest`, SLSA v1 attestation) and clean `npx -y colophon-pdf@latest doctor` (`exit 0`)
- [ ] Deprecate placeholder `colophon-pdf@0.0.1` and old `tympan@0.9.0` (which still carries the pre-proxy network gate)
- [ ] Deprecate old `tympan` package / update `tympan` Trusted Publisher after `colophon-pdf@0.10.0` is live

## Current blockers / risks

1. **`0.10.1` release pending CI + user sign-off:**
   - All Dec 31 audit content-loss blockers are fixed in the working tree: `check.mjs` improved from `10/28` to `26/28 ok 100.0%`, with only `fixed_height_card.html` (section and `--flow`) failing loudly (`exit 1`) listing missing words.
   - Private `proteus.html` test (outside git): auto-flowed to 13 pages with `100.0%` of `10,640` chars and all 13 images kept; honestly reported a genuine `overflow 280px` from a wide decorative `<div class="glow">` element.
   - `0.10.1` content-completeness check caught missing CJK kanji system fonts on `ubuntu-latest` (`intl-cjk` and `intl-vertical`); Linux CI and Release `verify` jobs now install `fonts-noto-cjk`.
   - Tag `v0.10.1` waits for green 4-job CI + user approval.
2. **Deprecation follow-up:** deprecate `colophon-pdf@0.0.0-stage`, `colophon-pdf@0.0.1`, and legacy
   `tympan@0.9.0` (still carries the pre-proxy leaking gate) pointing users to
   `colophon-pdf@0.10.0` / `0.10.1`.
3. **Token policy:** the release workflow uses OIDC and no npm token secret.
   Any legacy granular token can be allowed to expire or be revoked; do not add
   it to CI.
4. **Bundle feature limits:** snapshot/replay does not capture canvas bitmaps,
   JS `blob:` URLs, or dynamic iframe DOM; documented in [BUNDLE.md](BUNDLE.md).
5. **Production dependency advisories:** **0 vulnerabilities** (`npm audit --omit=dev` clean after upgrading `pdfjs-dist` to `4.10.38` on 2026-12-31); see [SECURITY.md](SECURITY.md).
6. **External validators:** real local runs on **2026-12-29** (`veraPDF 1.30.4` +
   `Mustangproject 2.27.0`, Temurin JRE `21.0.13.1`) verified `archive4` (`4`),
   `archive4f` (`4f`), `archive4e` (`4e` including `data-engineering-model`
   U3D 3D annotation), and `einvoice` (`MINIMUM` JSON, `EN 16931` JSON, HTML
   `data-invoice`, and Acid `standards-facturx`). `accessible2` (`ua2`) and
   Acid `standards-pdfua2` **failed honestly** on Chromium/Skia-emitted
   `ISO 14289-2:2024 §8.2.2`/`8.2.4` and `ISO 32005:2023 Table 5` findings (see
   [STANDARDS.md](STANDARDS.md)). External validators are not yet installed in
   GitHub Actions CI (default CI skips those 3 cases honestly), and no external
   PDF/X validator binary is installed locally or in CI.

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
