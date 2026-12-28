# ADR-0003: Determinism is a pinned-runtime contract

- **Status:** Accepted (carried from Tympan; reaffirmed and renamed for Colophon 0.10.0)

## Context

"Same input, same bytes" is a core promise for CI, audit, and archival use.
But PDF bytes depend on the browser engine, OS, fonts, assets, and timestamps.
An absolute promise across all machines would be false.

## Decision

1. Pin `playwright` exactly in `package.json`; the Playwright-managed Chromium
   is the engine contract. Bump deliberately and treat it as a rendering
   change.
2. Apply one deterministic tail in `src/finalize.js` to every PDF:
   fixed timestamps (2000-01-01T00:00:00Z), content-derived `/ID`, content
   keyword (`colophon:<hash>`), fixed producer (`colophon <version>`), fixed
   metadata ordering, and `updateMetadata: false` on save.
3. Scope the promise explicitly: identical bytes within the pinned runtime,
   same OS/font stack, unchanged input and assets. Live URLs and installed-font
   differences are outside the guarantee.
4. Make `colophon doctor` check Node, exact pin, installed Playwright match,
   and Chromium discovery.
5. Test determinism with two in-process renders, separate cold processes, and
   cache-key tests proving output-affecting options reach the digest.
6. Receipts default to the same fixed epoch for deterministic side artifacts;
   a caller can pass `meta.renderedAt` explicitly and accept a non-reproducible
   receipt.

## Consequences

- Determinism claims are testable and honest.
- The rename changes Producer/keyword/`/ID` prefixes once; Tympan and Colophon
  output bytes are not expected to match.
- Engine upgrades require re-baselining and release notes.
- Cross-machine guarantees remain limited by OS/font differences. (Update,
  0.10.0 line: `colophon bundle` / `replay` now capture the source snapshot and
  allowed responses and verify byte-identical output within the same pinned
  runtime; see [BUNDLE.md](../BUNDLE.md).)
