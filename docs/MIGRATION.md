# Migrating from Tympan to Colophon

Colophon 0.10.0 is the renamed and reframed successor to Tympan. The conversion
engines, instruments, and tests are retained; the product identity, contracts,
receipts, documentation, and default paths changed.

This page is the exact map. Entries before 0.10.0 in
[CHANGELOG.md](../CHANGELOG.md) use the Tympan name and are kept as history.

## At a glance

| Before (Tympan) | After (Colophon 0.10.0) | Compatibility |
|---|---|---|
| npm package `tympan` | npm package `colophon-pdf` (bare `colophon` is taken on npm) | New package; old package remains on npm until unpublished/redirected |
| command `tympan` | command `colophon` | Legacy `tympan` bin alias still works |
| command `tympan-ui` | command `colophon-ui` | Legacy `tympan-ui` bin alias still works |
| `bin/tympan.js` | `bin/colophon.js` | `bin/tympan.js` is a thin import shim |
| `bin/tympan-ui.js` | `bin/colophon-ui.js` | `bin/tympan-ui.js` is a thin import shim |
| GitHub `Blvckpanda/Tympan` | docs target `Blvckpanda/Colophon` | Repository rename is a maintainer action; GitHub redirects old URLs after rename |
| env `TYMPAN_CHROMIUM` | `COLOPHON_CHROMIUM` | Legacy name still read; new name wins |
| env `TYMPAN_KEYS` | `COLOPHON_KEYS` | Legacy name still read; new name wins |
| env `TYMPAN_SERVE_CONCURRENCY` | `COLOPHON_SERVE_CONCURRENCY` | Legacy name still read; new name wins |
| env `TYMPAN_SERVE_STATE_DIR` | `COLOPHON_SERVE_STATE_DIR` | Legacy name still read; new name wins |
| env `TYMPAN_REAL_DECK` / `TYMPAN_REAL_PROBE` | `COLOPHON_REAL_DECK` / `COLOPHON_REAL_PROBE` | Legacy names still read |
| golden dir `.tympan/golden` | `.colophon/golden` | Old dir is not read automatically; move it or pass `--golden .tympan/golden` |
| stdin scratch `.tympan-stdin-*` | `.colophon-stdin-*` | Internal cleanup only |
| PDF Producer `tympan <version>` | `colophon <version>` | **Output bytes differ** |
| PDF keyword `tympan:<hash>` | `colophon:<hash>` | **Output bytes differ** |
| `/ID` prefix `tympan-id` | `colophon-id` | **Output bytes differ** |
| HTTP auth realm `Bearer realm="tympan"` | `Bearer realm="colophon"` | Clients should not depend on realm text |
| `tympan` branding in help/JSON/messages | `colophon` branding | CLI text changes; JSON field shapes are backward-compatible plus additions |

## What is new in 0.10.0

- **`--profile` / `profile`** — `web`, `document`, `accessible`, `archive`.
  Profiles compose with presets; explicit flags win. See [PROFILES.md](PROFILES.md).
- **`--max-pages` / `maxPages`** — runs a bounded fit plan (readable shrink
  ladder floor 0.9, flow reflow, optional alternate template/slot) and fails
  verification when the finished PDF still exceeds N pages;
  `verification.pageBudget`, `result.fitPlan`, the receipt, and the proof sheet
  record the outcome.
- **`--receipt <path>` / library receipt helpers** — deterministic JSON render
  receipts with hashes, checks, warnings, and engine identity. See
  [RECEIPT.md](RECEIPT.md).
- **`--proof` / library proof helpers** — a separate one-page proof-sheet PDF
  built from the receipt; never appended to the artifact.
- **`src/brand.js`** — one source of truth for product identity and legacy env
  fallback.
- **`src/profiles.js`, `src/receipt.js`** — new modules.
- **Documentation system** — `docs/` map, checked links and rename boundary
  (`npm run docs:check`), ADRs, roadmap, releasing, testing, security, and
  concepts.

## Compatibility policy

### Stable during the rename window (0.10.x)

- Legacy `tympan` and `tympan-ui` command names (alias to the new CLIs).
- Legacy `TYMPAN_*` environment variables as fallbacks; `COLOPHON_*` wins.
- All existing flags and library options keep their names and semantics.
- Existing exec/JSON field names remain; new fields are additive.
- `--tagged` / `--pdfa` flow-only rules and refusal to combine are unchanged.
- Existing default paths are renamed; pass explicit paths if you need the old
  location.

### Changed intentionally

- **Default golden directory:** `.colophon/golden`. Move existing baselines or
  pass `--golden .tympan/golden` until you re-record.
- **PDF bytes:** producer, keyword, `/ID` prefix, and the content hash now
  includes finishing flags when set. Expect different SHA-256 values than a
  Tympan 0.9.x render of the same input. Both are deterministic within their own
  version + pin.
- **CLI/brand strings:** help, progress, lint, bytes, preview, UI, and errors say
  `colophon`. Update scripts that grep `tympan:` or `tympan lint:` output.
- **Auth realm:** `Bearer realm="colophon"`.
- **Package name:** install `colophon-pdf`; `npx colophon-pdf ...`.

### Not carried forward as aliases

- No `tympan` package re-export on npm is planned in this repository; the old
  package is a separate publication decision.
- `tympan` env vars are read, but not written or documented as current.

## User checklist

1. Replace `npx tympan ...` with `npx -y colophon-pdf ...` (or install
   `colophon-pdf` and use `colophon`).
2. Update CI grep/assertions from `tympan` to `colophon`.
3. Replace `TYMPAN_*` env vars with `COLOPHON_*` (legacy still works).
4. Move `.tympan/golden` to `.colophon/golden` or re-record baselines.
5. If you store receipts or compare hashes, expect new PDF bytes and enable
   `--receipt` for the new proof record.
6. If using the HTTP service: rebuild the container with the new entrypoint
   (`bin/colophon.js`); the legacy container entrypoint was
   `bin/tympan.js serve` and the shim still works.
7. Run `colophon doctor`, `npm test` (if contributor), and `colophon lint --a11y`
   on your fixtures.

## Maintainer checklist (repository and publishing)

The local refactor changed package metadata and docs to
`https://github.com/Blvckpanda/Colophon`. The GitHub repository rename itself
is not automatic:

1. Rename `Blvckpanda/Tympan` to `Blvckpanda/Colophon` on GitHub (recommended).
   GitHub redirects the old repository URL after a rename. Remember that a
   rename changes the OIDC repository claim: existing Trusted Publisher
   connections cannot be edited and must be deleted/recreated.
2. **Bootstrap `colophon-pdf` before configuring its Trusted Publisher** — npm
   requires the package to exist first, and a new Trusted Publisher must
   complete its first successful publish within 2 days. Use interactive 2FA,
   staged publishing, or a one-time least-privilege granular token for the
   bootstrap; do not reintroduce a token secret into the release workflow.
   Full paths in [RELEASING.md](RELEASING.md).
3. Update the npm Trusted Publisher entry for `colophon-pdf` using the actual
   repository name (`Blvckpanda/Colophon`, or `Blvckpanda/Tympan` until
   renamed), workflow `release.yml`, and allow `npm publish`. The
   `package.json` `repository.url` must match that repository exactly.
4. The release workflow does not use a long-lived npm token (OIDC only). Any
   legacy granular token can expire or be revoked; for the one-time bootstrap
   use interactive `npm login` + 2FA or a fresh least-privilege token, used once
   and not wired into CI.
5. First publish must create/populate `colophon-pdf` on npm; the old `tympan`
   package can receive a deprecation notice pointing to `colophon-pdf`.
   Publishing an alias package is a separate decision.
6. Regenerate `docs/BENCHMARKS.md` and `docs/benchmarks.json` with
   `npm run corpus` under the new brand when convenient; the committed numbers
   are Tympan-era evidence and the corpus test checks their identity, not the
   brand label.
7. Re-shoot or retire the old image assets; they now live under
   `docs/archive/tympan-assets/` (`demo.gif`, `before-after.gif`,
   `social-card.png`, `tympan-ui.png`, old landing images, and the legacy
   `capture-assets.mjs`). The `landing/` page has been rewritten for Colophon
   and uses CSS visuals instead of those images.
8. Tag `v0.10.0` only after `npm test`, `npm run docs:check`, and `npm run smoke`
   pass in CI, and the release workflow points at the renamed repository.

## Why the bytes changed

The rename changed the deterministic tail's identity strings:

- `PRODUCER` is `colophon <version>` (from `src/brand.js`);
- the content keyword prefix is `colophon:`;
- the `/ID` derivation prefix is `colophon-id`;
- `hashInput()` now includes finishing flags (`tagged`, `pdfa`, `minify`,
  `watermark`) when set, so different standards/finishing runs cannot share an
  input hash.

The rendering engine itself is still Playwright's exact-pinned Chromium. See
[DETERMINISM.md](DETERMINISM.md) for the full contract and the exact limits.
