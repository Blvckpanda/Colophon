# Colophon

**HTML in. Verified PDF out.**

Colophon is a **print compiler for the web**: it turns HTML/CSS into PDFs with
explicit layout engines, contract profiles, verification, deterministic render
receipts, and one-page proof sheets. It is the renamed and expanded successor
to **Tympan** — same proven engines, new product surface and documentation
system.

[![CI](https://github.com/Blvckpanda/Colophon/actions/workflows/ci.yml/badge.svg)](https://github.com/Blvckpanda/Colophon/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/colophon-pdf)](https://www.npmjs.com/package/colophon-pdf)
[![MIT license](https://img.shields.io/npm/l/colophon-pdf)](LICENSE)

> New to the project? Start with the [documentation map](docs/README.md), then
> [SETUP.md](docs/SETUP.md) and [CONCEPTS.md](docs/CONCEPTS.md).

## Why Colophon

- **Looks right.** Two layout engines: semantic **section layout** puts one
  designed block on one sheet (with a closed shrink-to-fit loop); **flow
  layout** lets prose fill sheets by flowing. Runtime print CSS injected by an
  app or AI bundle is stripped before printing, so it cannot fragment pages.
- **Is right.** Verification checks page counts, blank/clipped pages, column
  overflow, probes, and page budgets. `colophon lint` explains bad-looking
  output; `lint --a11y` audits source accessibility.
- **Can prove it.** `--receipt <path>` writes a deterministic JSON render
  receipt (hashes, checks, warnings, engine identity). `--proof` writes a
  separate one-page proof-sheet PDF. Neither modifies the artifact.
- **Deterministic and secure by default.** Exact-pinned Playwright/Chromium;
  fixed metadata epoch, content-derived `/ID`, `colophon:<hash>` keyword;
  non-top-level `file://` reads and private/metadata network targets blocked by
  default, with blocks counted and reported.

## Quickstart

Requires **Node 20+** and Chromium:

```bash
npx playwright install chromium
npx -y colophon-pdf doctor

npx -y colophon-pdf brief.html
# brief.pdf beside the source, verified

npx -y colophon-pdf report.html --flow --page-numbers --outline -o dist/report.pdf
npx -y colophon-pdf policy.html --preset contract --profile accessible \
  --receipt dist/policy.receipt.json --proof
npx -y colophon-pdf statement.html --flow --max-pages 2 \
  --receipt dist/statement.receipt.json

# Capture a replayable bundle, then reproduce it offline later
npx -y colophon-pdf bundle brief.html -o dist/brief.pdf --bundle-out dist/brief.colophon.json
npx -y colophon-pdf replay dist/brief.colophon.json -o replay/brief.pdf \
  --receipt replay/brief.receipt.json --proof
```

The npm package is **`colophon-pdf`** (the bare `colophon` name is taken on
npm); the installed command is **`colophon`**. Legacy `tympan` and `tympan-ui`
aliases still work.

Or install globally / in a project:

```bash
npm install -g colophon-pdf
colophon brief.html
```

Library:

```js
import { convert, writeReceipt, writeProofSheet } from 'colophon-pdf';

const result = await convert('statement.html', {
  profile: 'document',
  maxPages: 2,
  probe: 'Total due',
  email: true,
});

if (!result.verification.ok) throw new Error('verification failed');

const { receipt } = writeReceipt(result, { input: 'statement.html' }, 'dist/statement.receipt.json');
await writeProofSheet(result, { input: 'statement.html' }, 'dist/statement-proof.pdf', receipt);
```

## What ships in 0.10.0

| Capability | Where |
|---|---|
| Section/sheet layout with closed-loop shrink-to-fit, prelude cover, footer merge, background fidelity | Default / `--layout deck` |
| Flow layout, auto chooser, fill policies, page numbers, running footer, TOC, outline mapping | `--flow`, `--layout auto`, `--fill`, `--toc`, `--page-footer`, `--outline` |
| Presets: `deck`, `report`, `book`, `invoice`, `contract` | `--preset` |
| Contract profiles: `web`, `document`, `accessible`, `archive` | `--profile` |
| Page-budget assertion (fail when over N pages) | `--max-pages` |
| Deterministic render receipt + separate proof sheet | `--receipt`, `--proof` |
| Capture bundle + deterministic offline replay (snapshot, assets, options, engine pins, tamper check) | `colophon bundle`, `colophon replay`, `bundle()`, `replay()` |
| Tagged output (PDF/UA-1-shaped, flow-only) and PDF/A-2b-shaped output (flow-only) | `--tagged`, `--pdfa` (one claim per artifact) |
| Lint + source accessibility audit; byte audit; pixel-golden regression | `colophon lint`, `lint --a11y`, `colophon bytes`, `colophon test` |
| Live sheet preview and local UI | `colophon preview`, `colophon-ui` |
| Finishing: deterministic minify, watermark, split | `--minify`, `--watermark`, `--split` |
| Email-optimized variant | `--email` |
| Batch: files, URLs, stdin, globs, stdout through one warm browser | multiple inputs / `-o` |
| HTTP service with per-tenant keys, queue, TTL, optional durable state, Dockerfile | `colophon serve` |
| 52-document corpus benchmark | `npm run corpus` |

Standards claims are deliberately scoped. Tagged output is measured with
veraPDF PDF/UA-1 at **105/106 rules, 809/811 checks** (one engine-owned rule
fails); PDF/A-2b is **fully compliant** on artifacts tried. No external
validator runs inside conversion, and `--tagged` + `--pdfa` cannot combine at
the pinned validator model. PDF/UA-2, PDF/A-4, PDF/X, Factur-X, and validator-
gated profiles are on the [roadmap](docs/ROADMAP.md). Read
[STANDARDS.md](docs/STANDARDS.md) before making a compliance claim.

## Two layout engines

**Section layout** (default, flag value `deck`): one detected semantic section
prints on exactly one sheet. If a section is too big, Colophon prints, counts
pages, and shrinks only as needed until the invariant holds. Best for decks,
briefs, proposals, and designed pages.

**Flow layout** (`--flow`): the clean body prints once and Chromium paginates
prose. Pages fill by flowing, not shrinking. Verification asserts a different
set (no blank/clipped pages, no column overflow, probe, budget) and reports
keep-together as unmeasured because Chromium does not expose the mapping.

`--layout auto` measures first and picks one, recording its arithmetic.

## Receipts and proof sheets

```bash
colophon statement.html --profile document --max-pages 2 \
  --receipt out/statement.receipt.json --proof
```

- The **receipt** is deterministic JSON: schema version, product/engine
  identity, input content hash, output SHA-256/bytes/pages, profile, layout,
  checks, warnings, quality, and fixed-epoch timestamp. It is written even when
  verification fails.
- The **proof sheet** is a separate one-page PDF built from the receipt. It
  never changes page count, page budget, or conformance claims, and it states
  plainly that its checks are Colophon's own, not a third-party certificate.
- See [RECEIPT.md](docs/RECEIPT.md) for the schema.

## Capture bundle and replay

```bash
colophon bundle brief.html -o dist/brief.pdf --bundle-out dist/brief.colophon.json
colophon replay dist/brief.colophon.json -o replay/brief.pdf
```

A bundle is one self-contained JSON file: the post-script source snapshot
(scripts stripped, local images inlined, base URL pinned), every allowed HTTP(S)
response the conversion used, normalized options, content hash, engine pins,
and the expected PDF hash / receipt id. Replay validates the integrity hash and
engine pin, serves captured responses only (misses fail closed as “not in
bundle”), and verifies that the PDF bytes, page count, and receipt id match. A
tampered bundle or engine mismatch is refused unless explicitly allowed. No live
network is possible during replay. See [BUNDLE.md](docs/BUNDLE.md) for format,
guarantees, and the documented limits (canvas pixels, JS blob URLs, dynamic
iframe DOM).

## Documentation

The full map is [docs/README.md](docs/README.md). Common entry points:

- [SETUP.md](docs/SETUP.md) — install and run from source
- [CLI.md](docs/CLI.md) — every command, flag, and exit code
- [API.md](docs/API.md) — library and HTTP surface
- [PROFILES.md](docs/PROFILES.md) — what each profile promises today
- [RECEIPT.md](docs/RECEIPT.md) — receipt schema and proof sheets
- [BUNDLE.md](docs/BUNDLE.md) — capture bundle format, replay, guarantees and limits
- [CONCEPTS.md](docs/CONCEPTS.md) / [ARCHITECTURE.md](docs/ARCHITECTURE.md) — how it works
- [STANDARDS.md](docs/STANDARDS.md) / [ACCESSIBILITY.md](docs/ACCESSIBILITY.md) — measured claims and limits
- [SECURITY.md](docs/SECURITY.md) — threat model and controls
- [COMPETITORS.md](docs/COMPETITORS.md) — sourced competitor landscape and where we stand
- [PROGRESS.md](docs/PROGRESS.md) — live status tracker, release readiness, blockers
- [ROADMAP.md](docs/ROADMAP.md) — next milestones
- [MIGRATION.md](docs/MIGRATION.md) — Tympan → Colophon map
- [SPEC.md](SPEC.md) — product charter

Docs are checked for broken internal links, required files, and the rename
boundary:

```bash
npm run docs:check
```

## Development

```bash
npm ci
npx playwright install chromium
npm test
npm run docs:check
npm run smoke
```

No build step; ESM JavaScript plus hand-written `types/index.d.ts`. See
[CONTRIBUTING.md](CONTRIBUTING.md), [TESTING.md](docs/TESTING.md), and
[AGENTS.md](AGENTS.md) (working notes for AI agents/maintainers).

## Status and compatibility

- Current package version: **0.10.0**; receipt schema **1.0**.
- Rename window: `tympan` commands and `TYMPAN_*` env vars remain as aliases /
  fallbacks; current docs use `colophon` and `COLOPHON_*`.
- PDF bytes differ from Tympan 0.9.x once because producer, keyword, and `/ID`
  prefixes changed.
- The GitHub repository rename and npm Trusted Publisher update are tracked in
  [MIGRATION.md](docs/MIGRATION.md).

## Non-goals (current)

Not a browser-tab converter, a general PDF editor, an office-suite converter,
an OCR system, a design tool, or a new browser layout engine. No AI in the
deterministic render path. See [SPEC.md](SPEC.md) and
[ROADMAP.md](docs/ROADMAP.md).

## License

[MIT](LICENSE)
