# Progress tracker

> **Last updated:** 2026-12-28 · **Version:** 0.10.0 (unreleased) · **Branch:** `main`
> · **Project:** Colophon (`colophon-pdf`)

This is the single place to see where the project actually stands. It is
updated at the end of every milestone or significant change, alongside
[ROADMAP.md](ROADMAP.md). The roadmap holds durable ticket descriptions; this
page holds **status, evidence, and blockers**.

## Overall status

| Workstream | Status | Evidence / note |
|---|---|---|
| Colophon rename + brand module | Done | `src/brand.js`, legacy CLI/env aliases, migration guide |
| Core engines (section/flow/auto) | Shipped in 0.9 line | Retained; 0.10 verification pending |
| Profiles, page budgets, receipts, proof sheets | Implemented; verification pending | `test/profiles.test.mjs`, `test/receipt.test.mjs`, `test/cli-contracts.test.mjs` |
| Docs system + drift check | Implemented; verification pending | `docs/` map, `scripts/check-docs.mjs`, `test/docs.test.mjs` |
| Landing page redesign | Done | `landing/` rewritten for Colophon with CSS visuals; old images archived |
| **Roadmap milestone 1 — capture bundle & replay** | **In progress — implementation, docs and tests written; verification pending** | `src/bundle.js`, CLI `bundle`/`replay`, receipt bundle fields, `docs/BUNDLE.md`, `test/bundle.test.mjs` |
| Roadmap milestone 2 — page-budget fitting | Pending | See [ROADMAP.md](ROADMAP.md) |
| Roadmap milestone 3 — PDF 2.0 standards pack | Pending | Competitor research in [COMPETITORS.md](COMPETITORS.md) |
| Roadmap milestone 4 — visual page-layout inspector | Pending | — |
| Roadmap milestone 5 — Paged Media Acid Test | Pending | — |
| Roadmap milestone 6 — print + e-invoice profiles | Pending | — |
| npm first-publish bootstrap | Blocked on maintainer action | `colophon-pdf` is a new package; a package must exist before a Trusted Publisher can be configured. See [RELEASING.md](RELEASING.md) |
| GitHub repository rename (`Tympan` → `Colophon`) | Pending maintainer action | Docs/package target `Blvckpanda/Colophon`; the repository has not been renamed yet |
| CI at commit `cb7edf1` | **Failed** | Receipt producer assertion and tests run before Chromium install; fixes are in the working tree and awaiting a new CI run |

## Milestones

| # | Milestone | Status | Blocking / next |
|---|---|---|---|
| 1 | Add a capture bundle and replay | **In progress — awaiting test run** | Run `npm test`, `npm run docs:check`, `npm run smoke`; mark done only after they are green |
| 2 | Add page-budget fitting strategies | Pending | After milestone 1 is verified |
| 3 | Add a PDF 2.0 standards pack: PDF/A-4 and PDF/UA-2 | Pending | Competitors already list parts of this (with caveats); compete on validator-gated evidence and receipts |
| 4 | Build the visual page-layout inspector | Pending | Wait for the frontend/brand design pass |
| 5 | Ship the Paged Media Acid Test | Pending | Needs the standards/data from milestones 2–3 |
| 6 | Add print and e-invoice profiles | Pending | Competitors are strong here; differentiate with receipts and preflight proof |

## Release readiness

- [x] Version set to `0.10.0` in `package.json` + lockfile
- [x] CHANGELOG section for 0.10.0
- [x] README, SPEC, docs map, ADRs, migration, roadmap current
- [ ] `npm test` green (including bundle/profiles/receipts/docs tests and Chromium-backed tests)
- [ ] `npm run docs:check` green
- [ ] `npm run smoke` green on Chromium
- [ ] Commit + push reviewed changes
- [ ] Rename GitHub repo to `Blvckpanda/Colophon` (or configure publishers for the old name)
- [ ] First publish of `colophon-pdf` (bootstrap path in [RELEASING.md](RELEASING.md))
- [ ] Configure Trusted Publisher for `colophon-pdf` and complete a successful OIDC publish within 2 days
- [ ] Deprecate old `tympan` package / update `tympan` Trusted Publisher if the repo is renamed

## Current blockers / risks

1. **Verification gap:** the fixes for the failed `cb7edf1` CI run are in the
   working tree and have not yet been executed in CI. Browser-backed tests and
   the security regression tests are the highest-risk area; run them with
   Chromium.
2. **npm bootstrap:** Trusted Publishing needs an existing package. Use
   interactive `npm login`/2FA (or a staged placeholder), create the package,
   configure the Trusted Publisher, and complete the first OIDC publish within
   2 days.
3. **Token policy:** the release workflow uses OIDC and no npm token secret.
   Any legacy granular token can be allowed to expire or be revoked; do not add
   it to CI.
4. **Repo rename side effect:** existing Trusted Publisher connections cannot
   be edited; a GitHub repo rename changes the OIDC repository claim, so the
   old `tympan` connection must be deleted and recreated if the repo is renamed.
5. **Bundle feature limits:** snapshot/replay does not capture canvas bitmaps,
   JS `blob:` URLs, or dynamic iframe DOM; documented in [BUNDLE.md](BUNDLE.md).
6. **Known dependency advisories:** `npm audit --omit=dev` is not clean; see
   [SECURITY.md](SECURITY.md).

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
