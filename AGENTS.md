# AGENTS.md — working notes for AI agents and maintainers

Project: **Colophon** (`colophon-pdf` on npm) — a print compiler for the web:
deterministic, secure, verifiable HTML→PDF with semantic section/flow layouts,
contract profiles, render receipts, and proof sheets. Commands: `colophon`,
`colophon-ui` (legacy `tympan`/`tympan-ui` shims remain). Former name: Tympan
(through 0.9.x).

**Charter:** [SPEC.md](SPEC.md).
**Docs map / canonical facts:** [docs/README.md](docs/README.md).
**History:** [CHANGELOG.md](CHANGELOG.md).
**Migration:** [docs/MIGRATION.md](docs/MIGRATION.md).

## Read first

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — module ownership, invariants,
  extension guide.
- [docs/TESTING.md](docs/TESTING.md) — gates and test map.
- [docs/RELEASING.md](docs/RELEASING.md) — release and engine-pin policy.
- [docs/DETERMINISM.md](docs/DETERMINISM.md) — exact reproducibility contract.

## Layout

| Path | Owns |
|---|---|
| `src/pipeline.js` | `convert()`/`convertMany()`, geometry, section engine, flow dispatch, page-budget hookup, presets/profiles application |
| `src/template.js` | clean-document builder, background/width measurement, clamped widths, viewport-sized-block rewrite (in-page) |
| `src/detect.js` | section-detection ladder and prelude capture (in-page) |
| `src/flow.js` | flow document print, PDF analysis, flow verification, TOC/outline mapping |
| `src/auto.js` | pure layout-choice arithmetic |
| `src/email.js` | image downscale + footer merge |
| `src/security.js` | request gate (file://, private/metadata blocks, `--offline`, `--allow-net`) |
| `src/assets.js` | inline allowed local sibling images as data URIs |
| `src/verify.js` | output verification, probe matcher, `applyPageBudget()` |
| `src/finalize.js` | deterministic metadata, content `/ID`, keyword, Producer, outlines, dedupe |
| `src/tagged.js` | XMP, tagged tail (PDF/UA-1-shaped), PDF/A-2b tail, link alt descriptions |
| `src/brand.js` | product identity, version, Producer, receipt schema, legacy env fallback |
| `src/profiles.js` | contract profiles (`web`, `document`, `accessible`, `archive`) |
| `src/presets.js` | document-furniture presets (`deck`, `report`, `book`, `invoice`, `contract`) |
| `src/receipt.js` | deterministic render receipt + separate proof-sheet PDF |
| `src/bundle.js` | capture bundles (`bundle()`), offline replay (`replay()`), integrity hash + engine-pin verification |
| `src/report.js` | stable `--json` report serializer |
| `src/metrics.js` | page fill/shrink quality and rollups |
| `src/lint.js` / `src/a11y.js` | lint rules and source accessibility audit |
| `src/bytes.js` / `src/minify.js` / `src/stamp.js` / `src/split.js` | size audit and deterministic finishing passes |
| `src/golden.js` | pixel-golden regression, baselines, diff images |
| `src/preview.js` / `src/ui/server.js` | loopback preview and token-gated local UI |
| `src/serve.js` / `src/serve-state.js` | HTTP service, tenant jobs, queue, TTL, durable single-machine state |
| `src/doctor.js` | environment/engine checks |
| `src/argv.js` / `src/glob.js` / `src/browser.js` | pure flag parsing, glob expansion, Chromium discovery |
| `bin/colophon.js` / `bin/colophon-ui.js` | thin CLI entry points (including receipt/proof side artifacts) |
| `bin/tympan.js` / `bin/tympan-ui.js` | legacy import shims only; do not add behavior here |
| `types/index.d.ts` | public TypeScript surface |
| `docs/` | canonical documentation + ADRs; checks in `scripts/check-docs.mjs` |
| `test/*.test.mjs` | `node:test` suites |
| `scripts/check-docs.mjs` | docs drift check (`npm run docs:check`) |
| `scripts/corpus.mjs` + `scripts/corpus/` | deterministic corpus benchmark and reports |
| `scripts/smoke*.mjs` | hostile-fixture smoke and optional real-deck acceptance |

## Non-negotiable rules

- **No private client content ever enters this repo.** A real client deck is
  local-only; any `smoke:real` output against it goes outside the repo. Use
  generated fixtures in `test/fixtures/` or `scripts/corpus/`.
- **In-page functions are serialized into the browser.** Functions passed to
  `page.evaluate` (`detectSectionsInPage`, `capturePreludeInPage`,
  `buildCleanTemplate`, `measurePageBackgroundAndWidth`,
  `auditSourceInPage`, `auditAccessibilityInPage`, etc.) must have no Node-scope
  references or imports. `evaluate` takes exactly ONE serializable argument;
  bundle params in an object.
- **Build `file://` URLs with `pathToFileURL()`.** Never hand-concatenate.
- **One browser per run, two ownership rules.** `convert()` closes what it
  launched; a caller-supplied `options.browser` outlives the call.
  `convertMany()` launches once and passes the warm browser down.
- **URL-shaped arguments are never paths.** Use `isUrlInput()`; never
  `path.resolve`/glob-match a URL.
- **Playwright stays exact-pinned** (no caret). A floating engine is a silent
  rendering change. Bump deliberately, run all gates, update Dockerfile tag,
  changelog, and benchmark notes.
- **`pdfjs-dist` stays at `3.11.174`**, loaded via `createRequire` legacy build.
- **Brand lives in `src/brand.js`.** Don't hard-code `colophon`/Producer/version
  in new modules; use the constants. Legacy `TYMPAN_*` env fallback lives in
  `env()`.
- **Profiles are contracts, presets are furniture.** Don't add standards flags
  to presets unless the decision is recorded. Explicit flags win.
- **`--tagged` and `--pdfa` cannot combine** at the pinned validator model;
  both are flow-only. Don't "fix" this silently — a combined claim is roadmap
  work requiring validator evidence.
- **Side artifacts never modify the master.** Receipts/proofs are separate;
  proof sheets are never appended.
- **Capture bundles are untrusted input on replay.** Validate format/version,
  size caps, structural shape, and `bundleHash` before rendering; replay serves
  captured responses only (misses fail closed as `not in bundle`), never falls
  through to live network, reads only the render-option allowlist (never
  `executablePath`, `browser`, output paths, network policy, or `_`-prefixed
  keys), disables local image inlining, checks Colophon/Playwright/Chromium
  pins, restores `_contentHash` for `/ID` + keyword, and bumps
  `BUNDLE_FORMAT_VERSION` for breaking bundle layout changes. The integrity
  hash is unkeyed — tamper-evident, not a signature.
- **Local sibling image inlining is confined and opt-in.** `resolveLocalAssets`
  requires the source document directory and rejects `..`/symlink escapes;
  URL inputs, replay, `colophon serve`, and pasted UI HTML read no local image
  files. Never bypass the request gate with unrestricted `file://` reads.
- **A failed stamp fails the conversion.** No unstamped file that claims to be
  watermarked.
- **Docs are checked, not aspirational.** Use truth labels; update canonical
  docs with code; keep `npm run docs:check` green. Tympan mentions are allowed
  only in `CHANGELOG.md`, `docs/MIGRATION.md`, ADRs, and explicit legacy
  compatibility notes/shims.
- **Release workflow has no npm secret, by design.** Publishing is npm trusted
  publishing (OIDC). Never re-add a token or an `if:` guard to the publish step.
  The Trusted Publisher entry must match the actual repository name and workflow
  (`release.yml`); see [docs/RELEASING.md](docs/RELEASING.md).

## Gates before any commit

```bash
node --check <every touched .js/.mjs>
npm test
npm run docs:check
npm run smoke            # needs Chromium
node bin/colophon.js doctor
```

CI (`.github/workflows/ci.yml`) runs Node 20/22 `npm test`, `npm run
docs:check`, and the Chromium smoke. Browser-backed tests skip without
Chromium; a change to `pipeline.js`/`flow.js`/`template.js`/`detect.js`/
`security.js`/`finalize.js`/`tagged.js` must be validated with Chromium in CI
or locally.

## Environment gotchas

- Chromium: `findChromium()` honors `COLOPHON_CHROMIUM` (legacy
  `TYMPAN_CHROMIUM`), then scans Playwright caches. Launch with the returned
  `executablePath` to avoid bundled-revision mismatch.
- Shell heredocs may strip backslashes; prefer writing fixtures as files.
- If Playwright version and pin disagree, `colophon doctor` and CI fail
  visibly; run `npm ci` rather than patching around it.
- `--receipt`/`--proof` with multiple inputs: receipt path must be a directory;
  proof sheets are `<master>-proof.pdf` beside each conversion result that
  produced a master.
- `colophon bundle` writes PDF + `<input>.colophon.json`; `colophon replay`
  defaults to `<bundle>.pdf`, refuses engine mismatches unless
  `--allow-engine-mismatch`, and never touches the live network. Snapshot
  limits (canvas pixels, JS blob URLs, dynamic iframe DOM) are documented in
  `docs/BUNDLE.md` — do not silently claim them as captured.
- npm bare `colophon` is already taken; the package is `colophon-pdf`.

## Releasing

Bump `package.json` + lockfile + CHANGELOG → docs updated and checked → commit →
push → tag `vX.Y.Z` → push tag → verify release workflow → check
`npm view colophon-pdf version` and a clean-directory `npx -y
colophon-pdf@latest` run. Full playbook: [docs/RELEASING.md](docs/RELEASING.md).
