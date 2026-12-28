# Progress tracker

> **Last updated:** 2026-12-26 · **Version:** 0.10.0 (unreleased working tree)
> · **Branch:** `main` · **Project:** Colophon (`colophon-pdf`)

This is the single place to see where the project actually stands. It is
updated at the end of every milestone or significant change, alongside
[ROADMAP.md](ROADMAP.md). The roadmap holds the durable ticket descriptions;
this page holds **status, evidence, and blockers**.

## Overall status

| Workstream | Status | Evidence / note |
|---|---|---|
| Colophon rename + brand module | Done in working tree | `src/brand.js`, legacy CLI/env aliases, migration guide |
| Core engines (section/flow/auto) | Shipped (0.10.0) | Existing Tympan 0.9 engines retained; 0.10 tests not yet run from the authoring chat |
| Profiles, page budgets, receipts, proof sheets | Done in working tree | Code + tests added (`test/profiles.test.mjs`, `test/receipt.test.mjs`, `test/cli-contracts.test.mjs`); awaiting CI run |
| Docs system + drift check | Done in working tree | `docs/` map, `scripts/check-docs.mjs`, `test/docs.test.mjs`; awaiting CI run |
| Landing page redesign | Done in working tree | `landing/` rewritten for Colophon with CSS visuals; old images archived |
| **Roadmap milestone 1 — capture bundle & replay** | **In progress — implementation, docs and tests are in the working tree; verification pending** | `src/bundle.js`, CLI `bundle`/`replay`, receipt bundle fields, `docs/BUNDLE.md`, `test/bundle.test.mjs` |
| Roadmap milestone 2 — page-budget fitting | Pending | See [ROADMAP.md](ROADMAP.md) |
| Roadmap milestone 3 — PDF 2.0 standards pack | Pending | Competitor research recorded in [COMPETITORS.md](COMPETITORS.md) |
| Roadmap milestone 4 — visual page-layout inspector | Pending | — |
| Roadmap milestone 5 — Paged Media Acid Test | Pending | — |
| Roadmap milestone 6 — print + e-invoice profiles | Pending | — |
| npm first-publish bootstrap | **Blocked on maintainer action** | `colophon-pdf` is a new npm package; a package must exist before a Trusted Publisher can be configured. See [RELEASING.md](RELEASING.md) and the token note below |
| GitHub repository rename (`Tympan` → `Colophon`) | Pending maintainer action | Docs/package target `Blvckpanda/Colophon`; remote clone is still `Tympan` |
| CI on the current working tree | **Not yet run** | This working tree was edited from a chat without a shell; run `npm test`, `npm run docs:check`, `npm run smoke` before committing/pushing |

## Milestones

| # | Milestone | Status | Blocking / next |
|---|---|---|---|
| 1 | Add a capture bundle and replay | **In progress — implemented; awaiting test run** | Run `npm test` + `npm run smoke`; verify `test/bundle.test.mjs` in CI; then mark done in the app roadmap |
| 2 | Add page-budget fitting strategies | Pending | After 1 is verified |
| 3 | Add a PDF 2.0 standards pack: PDF/A-4 and PDF/UA-2 | Pending | Competitor check: WeasyPrint already lists PDF/A-4/UA-2 variants (with validity caveat), PDFreactor documents UA-2 modes, Prince marked PDF/A-4/4f + PDF 2.0 profile done 2026-12-02 and UA-2 still investigating. Compete on validator-gated evidence + receipts, not on "first to have the switch" |
| 4 | Build the visual page-layout inspector | Pending | Wait for the frontend/brand design pass |
| 5 | Ship the Paged Media Acid Test | Pending | Needs the standards/data from 2–3 to be comparable |
| 6 | Add print and e-invoice profiles | Pending | Competitors already strong (PDFreactor CMYK/bleed/marks/PDF/X; Prince PDF/X-4p/attachments; WeasyPrint PDF/X variants) — differentiate with receipts/preflight proof |

## Release readiness

- [x] Version set to `0.10.0` in `package.json` + lockfile
- [x] CHANGELOG section for 0.10.0
- [x] README, SPEC, docs map, ADRs, migration, roadmap current
- [ ] `npm test` green (including new bundle/profiles/receipts/docs tests)
- [ ] `npm run docs:check` green
- [ ] `npm run smoke` green on Chromium
- [ ] Commit + push reviewed changes
- [ ] Rename GitHub repo to `Blvckpanda/Colophon` (or configure publishers for the old name)
- [ ] Resolve npm token/bootstrap: `aipdf_npm_token` expires 2026-12-27; CI release workflow uses OIDC trusted publishing, not this token
- [ ] First publish of `colophon-pdf` (bootstrap path in [RELEASING.md](RELEASING.md))
- [ ] Configure Trusted Publisher for `colophon-pdf` and complete a successful OIDC publish within 2 days (npm rule for newly created configurations)
- [ ] Deprecate old `tympan` package / update `tympan` Trusted Publisher if repo renamed

## Current blockers / risks

1. **Verification gap:** all changes in the current working tree are uncommitted
   and the test suite has not been executed here. New browser-backed bundle
   tests are the highest-risk area; run them in CI or locally with Chromium.
2. **npm bootstrap:** Trusted Publishing needs an existing package. The clean
   path is a one-time bootstrap (staged placeholder or direct publish with a
   short-lived granular token / interactive 2FA), then configure the Trusted
   Publisher and complete the first OIDC publish within 2 days.
3. **Token expiry:** `aipdf_npm_token` expires 2026-12-27. It is not referenced
   by the repository workflow. Revoke or let it expire unless it is needed for
   today's bootstrap; if bootstrapping, prefer creating a fresh least-privilege
   token instead of extending a legacy one.
4. **Repo rename side effect:** existing Trusted Publisher connections cannot
   be edited; a GitHub repo rename changes the OIDC repository claim, so the
   old `tympan` connection must be deleted and recreated if the repo is renamed.
5. **Bundle feature limits:** snapshot/replay does not capture canvas bitmaps,
   JS `blob:` URLs, or dynamic iframe DOM; documented in
   [BUNDLE.md](BUNDLE.md).

## Recent decisions (links)

- Rename and print-compiler framing: [ADR-0001](adr/0001-colophon-name-and-print-compiler.md)
- Two engines: [ADR-0002](adr/0002-two-layout-engines-over-chromium.md)
- Determinism scope: [ADR-0003](adr/0003-determinism-contract.md)
- Profiles/presets/budgets: [ADR-0004](adr/0004-profiles-presets-and-page-budgets.md)
- Receipts/proofs: [ADR-0005](adr/0005-receipts-and-proof-sheets.md)
- Network policy: [ADR-0006](adr/0006-default-network-policy.md)
- Competitor landscape (researched 2026-12-26): [COMPETITORS.md](COMPETITORS.md)
- npm trusted publishing / token research: [RELEASING.md](RELEASING.md),
  [MIGRATION.md](MIGRATION.md)

## Keeping this tracker honest

1. Update the **Last updated** line and the affected rows when work lands.
2. Use the same truth vocabulary as [README.md](README.md): Done / In
   progress / Pending / Blocked / Shipped (version).
3. A milestone is marked **done** in [ROADMAP.md](ROADMAP.md) and the app
   roadmap only after its code, docs, and tests exist and `npm test` +
   `npm run docs:check` are green.
4. Do not duplicate ticket descriptions here; link to the roadmap.
