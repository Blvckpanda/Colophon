# Contributing to Colophon

Thanks for helping. The repository is small and direct: short-lived feature
branches, PRs into `main`, CI green before merge.

## Dev setup

Requirements: **Node ≥ 20** and Playwright's Chromium.

```bash
git clone https://github.com/Blvckpanda/Colophon.git
cd Colophon
npm ci
npx playwright install chromium
node bin/colophon.js doctor
```

Read [AGENTS.md](AGENTS.md) (rules and gates), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
(module ownership and extension guide), and [docs/TESTING.md](docs/TESTING.md)
before touching conversion code.

## Gates

All must pass before a PR can merge:

```bash
npm test               # pure + browser-backed tests (browser tests skip without Chromium)
npm run docs:check     # required docs, internal links, rename boundary, CLI/docs agreement
npm run smoke          # hostile fixture → PDF → verification
node bin/colophon.js doctor
```

CI runs Node 20 and 22, `npm test`, `npm run docs:check`, and the Chromium
smoke. A PR touching `src/pipeline.js`, `src/flow.js`, `src/template.js`,
`src/detect.js`, `src/security.js`, `src/finalize.js`, `src/tagged.js`, or
`src/receipt.js` should be validated with Chromium available (CI does this).

## Branch and PR flow

1. Branch from `main` with a descriptive name (`feat/...`, `fix/...`,
   `docs/...`).
2. Keep PRs focused: one behavior per PR, with tests.
3. Update the canonical docs for user-visible changes; do not create parallel
   copies of the same fact.
4. Use truth labels: Shipped, Experimental, Planned, Non-goal. Do not describe
   roadmap items as current features.
5. CI must be green. Commit messages say **why**, in the imperative mood,
   matching the existing log.

## Code rules (summary; full list in AGENTS.md)

- In-page functions are serialized into Chromium: no Node-scope references, no
  imports, one serializable argument to `evaluate`.
- Build `file://` URLs with `pathToFileURL()`.
- Never treat URL-shaped inputs as filesystem paths.
- `playwright` stays exact-pinned; `pdfjs-dist` stays at `3.11.174`.
- Brand/product identity comes from `src/brand.js`; legacy env fallback is
  `env()`.
- Profiles are contracts (`src/profiles.js`), presets are document furniture
  (`src/presets.js`), explicit flags win.
- `--tagged` and `--pdfa` are flow-only and cannot combine at the pinned
  validator model.
- Receipts and proof sheets never modify the master PDF.
- Do not add SGC/Heri Homes content to the repo; use generated fixtures.

## Code layout

See the ownership table in [AGENTS.md](AGENTS.md) and
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). New modules should have one clear
job, pure helpers where possible, and a test file or section that pins the
contract.

## Adding a feature

1. Check [docs/ROADMAP.md](docs/ROADMAP.md) and relevant ADRs; if the change is
   architectural, add an ADR under `docs/adr/`.
2. Implement the behavior through the library first where practical, then wire
   the CLI/HTTP/browser surfaces.
3. Add or update types in `types/index.d.ts`.
4. Add tests: pure option/logic tests, browser-backed behavior tests, and
   failure/conflict paths.
5. Update canonical docs and the docs check if you add a required doc.
6. Run all gates.

## Documentation

- Canonical facts have one home (see [docs/README.md](docs/README.md)).
- Internal links must resolve.
- Current-facing docs should not mention the former Tympan name except where
  [docs/MIGRATION.md](docs/MIGRATION.md) / history requires it.
- Generated benchmark files are not hand-edited; re-run `npm run corpus`.

## Releasing

Maintainers cut releases by version tag. See
[docs/RELEASING.md](docs/RELEASING.md) and the quick reference in
[PUBLISHING.md](PUBLISHING.md).
