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
| Roadmap milestone 2 — page-budget fitting | Implemented; verification pending | `src/fit.js`, `src/pipeline.js`, CLI `--fit-template`/`--fit-slot`, receipt/proof/report records, `test/fit.test.mjs`; run gates/CI before marking shipped |
| Roadmap milestone 3 — PDF 2.0 standards pack | Implemented; verification pending | `src/pdf2.js`, `src/validator.js`, CLI `--pdfa4`/`--pdfa4f`/`--tagged2`/`--attach`/`--validator`, receipt/proof validator gate records, `test/pdf2.test.mjs`; run gates/CI before marking shipped |
| Roadmap milestone 4 — visual page-layout inspector | Implemented; verification pending | `src/inspector.js`, preview/local UI inspector + trace export, CLI `preview --trace`, `test/inspector.test.mjs`; run gates/CI before marking shipped |
| Roadmap milestone 5 — Paged Media Acid Test | Implemented; verification pending | `src/acid-corpus.js`, `src/acid.js`, bundled OFL fonts in `assets/fonts/`, CLI `acid`, `docs/ACID.md`, CI emit/run/summary/artifact steps, `test/acid.test.mjs`; run gates/CI before marking shipped |
| Roadmap milestone 6 — print + e-invoice profiles | Implemented; verification pending | `src/print.js`, `src/einvoice.js`, validator adapters (Mustangproject + optional PDF/X), CLI `--print`/`--pdfx`/`--bleed`/`--crop-marks`/`--icc-profile`/`--spot-color`/`--einvoice-xml`/`--einvoice-conformance`/`--facturx-validator`/`--pdfx-validator`, receipts/preflight/validator records, Acid Test active `print`/`einvoice` cases (corpus 1.1.0), `test/print-einvoice.test.mjs`; run gates/CI before marking shipped |
| npm first-publish bootstrap | Blocked on maintainer action | `colophon-pdf` is a new package; a package must exist before a Trusted Publisher can be configured. See [RELEASING.md](RELEASING.md) |
| GitHub repository rename (`Tympan` → `Colophon`) | Done | Repository is live at `Blvckpanda/Colophon` |
| CI on `main` | **Green** | [Run 52284199798](https://github.com/Blvckpanda/Colophon/actions/runs/52284199798) at `079814b`: 299/299 tests, 0 skipped, docs check OK, smoke passed on Node 20 and Node 22 |

## Milestones

| # | Milestone | Status | Blocking / next |
|---|---|---|---|
| 1 | Add a capture bundle and replay | **Done — CI-verified at `079814b`** | Ticket complete; next: milestone 2 |
| 2 | Add page-budget fitting strategies | **Implemented — verification pending** | Run `npm test`, `npm run docs:check`, `npm run smoke` (Chromium) then commit/CI |
| 3 | Add a PDF 2.0 standards pack: PDF/A-4 and PDF/UA-2 | **Implemented — verification pending** | Run `npm test`, `npm run docs:check`, `npm run smoke`, and a real veraPDF gate check, then commit/CI; competes on recorded validator evidence, not merely having the switch |
| 4 | Build the visual page-layout inspector | **Implemented — verification pending** | Run `npm test`, `npm run docs:check`, `npm run smoke`, then commit/CI; inspector rides the existing section measurement pass and exports a trace |
| 5 | Ship the Paged Media Acid Test | **Implemented — verification pending** | Run `npm test`, `npm run docs:check`, `npm run smoke`, and `colophon acid --scorecard-dir acid-scorecard`, then commit/CI; validator-gated standards cases skip honestly without veraPDF |
| 6 | Add print and e-invoice profiles | **Implemented — verification pending** | Run `npm test`, `npm run docs:check`, `npm run smoke`, and `colophon acid --scorecard-dir acid-scorecard` with real veraPDF + Mustangproject (and an external PDF/X validator if desired), then commit/CI; print preflight always fails closed and einvoice needs both external gates |
| 7 | Next milestone | Pending | Tracked in the app roadmap; candidates remain in [ROADMAP.md](ROADMAP.md) |

## Release readiness

- [x] Version set to `0.10.0` in `package.json` + lockfile
- [x] CHANGELOG section for 0.10.0
- [x] README, SPEC, docs map, ADRs, migration, roadmap current
- [x] `npm test` green (299/299 including bundle/profiles/receipts/docs/Chromium tests)
- [x] `npm run docs:check` green
- [x] `npm run smoke` green on Chromium
- [x] Implementation committed and pushed to `main` at `079814b`; CI green on Node 20/22
- [ ] Milestone 2–6 working tree verified (`npm test`, `npm run docs:check`, `npm run smoke`, `colophon acid`) and committed; CI green on the new commit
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
6. **Unverified working tree:** milestones 2–6 were implemented in a session
   without a local shell; their code, tests, and docs have not been run locally.
   Run the gates and CI before treating the 0.10.0 line as release-ready.
   `colophon acid` needs Chromium; its PDF/A-4, PDF/UA-2, and Factur-X cases
   need real external validators (veraPDF and Mustangproject) to run instead of
   reporting an honest skip, and the print path has only its built-in preflight
   unless an external `--pdfx-validator` is configured.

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
