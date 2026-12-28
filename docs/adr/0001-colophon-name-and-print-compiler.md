# ADR-0001: Rename to Colophon and frame it as a print compiler

- **Status:** Accepted (2026-12-26, Colophon 0.10.0)
- **Supersedes:** the Tympan product naming and positioning

## Context

Tympan proved two hard things: defeating runtime print CSS to print designed
HTML as semantic sheets, and a deterministic, secure, verified conversion
pipeline around a pinned Chromium. Its name and framing ("HTML→PDF converter")
made it sound like a commodity wrapper and under-sold the verification,
standards, and proof work.

The broader product thesis is that teams generating high-stakes documents need
a **print compiler**: a declared contract, a verified artifact, and a record of
how it was made — not just bytes with a `.pdf` extension.

## Decision

1. Rename the product to **Colophon**. Use `colophon` as the command, brand,
   metadata prefix, and environment prefix.
2. Publish under the npm package name **`colophon-pdf`** because the bare
   `colophon` name is already used by an unrelated package. Keep the canonical
   repository URL as `https://github.com/Blvckpanda/Colophon`.
3. Keep a compatibility window:
   - legacy `tympan` / `tympan-ui` bin aliases (thin import shims);
   - legacy `TYMPAN_*` env vars as fallbacks behind `COLOPHON_*`;
   - unchanged existing flags and library options.
4. Centralize public identity in `src/brand.js`.
5. Rename default golden/scratch paths to `.colophon/...`; document that
   existing golden baselines move or are passed via `--golden`.
6. Rewrite current-facing documentation under `docs/` and add mechanical docs
   checks. Keep the Tympan lineage visible in `CHANGELOG.md`,
   `docs/MIGRATION.md`, and ADRs.

## Consequences

- Output bytes change once at 0.10.0 because Producer, keyword, and `/ID`
  prefixes changed; the rendering engine did not.
- Scripts that grep old CLI/brand strings must update; JSON shapes stay
  additive.
- Existing users can migrate command-by-command without losing flags or env
  behavior.
- The GitHub repository rename, npm Trusted Publisher update, and first publish
  of `colophon-pdf` are maintainer actions tracked in `docs/MIGRATION.md`.
- Positioning now emphasizes contracts, verification, receipts, and proof;
  features still absent are labelled planned in `docs/ROADMAP.md`.
