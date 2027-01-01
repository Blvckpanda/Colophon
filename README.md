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
- **Is right.** Verification checks that every line a reader can see is in the
  PDF's text layer and fails, naming the missing lines, when one is not. It also
  fails on a missing stylesheet or image. Beyond that it checks page counts,
  blank/clipped pages, column overflow, probes (including RTL Arabic), and page
  budgets. When heuristic `semantic-children` detection would drop sibling
  content, Colophon falls back to `whole-document` (and auto-flows oversized
  fallbacks). `colophon lint` explains bad-looking output; `lint --a11y` audits
  source accessibility.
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
| Contract profiles: `web`, `document`, `accessible`, `archive`, `archive4`, `archive4e`, `accessible2`, `print`, `einvoice` | `--profile` |
| PDF 2.0 standards pack: PDF/A-4 / PDF/A-4f / PDF/A-4e and PDF/UA-2 profiles with validator-backed fail-closed gates; validator version and exact findings recorded in the receipt | `--profile archive4`, `--profile archive4e`, `--profile accessible2`, `--pdfa4`, `--pdfa4f`, `--pdfa4e`, `--tagged2`, `--attach`, `--validator` |
| Print PDF/X-4/X-6 profile: `GTS_PDFX` output intent with ICC validation, bleed/trim/crop boxes, DeviceCMYK crop marks, spot-color Separation rewrite, prepress imposition (fixed N-up grids, saddle-stitch booklets, gutter, crop ticks), built-in preflight with recorded warnings, optional external PDF/X validator | `--profile print`, `--print`, `--pdfx`, `--bleed`, `--crop-marks`, `--icc-profile`, `--spot-color`, `--impose`, `--gutter`, `--pdfx-validator` |
| E-invoice Factur-X/ZUGFeRD profile: embedded CII XML (`/AFRelationship /Alternative`) on the PDF/A-3b archival path with Factur-X extension-schema XMP and fail-closed veraPDF `3b` + Mustangproject gates; structured JSON/HTML invoice data can author the CII XML at the `MINIMUM` or `EN 16931` level with validated seller, buyer, line, tax and total fields | `--profile einvoice`, `--einvoice-xml`, `--invoice-data`, `--einvoice-conformance`, `--facturx-validator`, `colophon invoice` |
| Page-budget fitting: bounded shrink ladder (floor 90%), reflow to flow, optional alternate template/slot; result/receipt/proof record the chosen strategy and scale | `--max-pages`, `--fit-template`, `--fit-slot` |
| Deterministic render receipt + separate proof sheet | `--receipt`, `--proof` |
| Offline receipt verification: recomputes PDF SHA-256 and byte count, receipt id, schema, status, and standards claim fields | `colophon verify-receipt <receipt.json> --pdf <file>`, `verifyReceipt()` |
| Capture bundle + deterministic offline replay (snapshot, assets, options, engine pins, tamper check) | `colophon bundle`, `colophon replay`, `bundle()`, `replay()` |
| Tagged output (PDF/UA-1-shaped, flow-only) and PDF/A-2b-shaped output (flow-only) | `--tagged`, `--pdfa` (one claim per artifact) |
| Lint + source accessibility audit; byte audit; pixel-golden regression | `colophon lint`, `lint --a11y`, `colophon bytes`, `colophon test` |
| Live page-layout inspector + sheet preview and local UI (single convert, page inspector, batch screen, history screen) | `colophon preview`, `colophon-ui` |
| Finishing: deterministic minify, watermark, split | `--minify`, `--watermark`, `--split` |
| Email-optimized variant | `--email` |
| Batch: files, URLs, stdin, globs, stdout through one warm browser | multiple inputs / `-o` |
| Variable-data batch conversion: one HTML template + CSV/JSON data file → one PDF per record, per-record receipts/proofs and page-budget fit, 500-record cap | `colophon batch <template> --data <file>`, `convertRecords()` |
| Local UI batch screen: template + optional CSV/JSON drop zones, profile chips and page budget, per-record status/PDF/receipt inspection, expandable verification/output/receipt/proof details, and retry, ZIP Download all with PDFs, receipts, proof sheets, and a deterministic manifest.json with byte sizes and SHA-256 hashes | `colophon-ui` |
| Local UI history screen: newest-first session conversions with profile badge, page count, status pill, filters/search, expandable verification summary, Open PDF / View receipt / Proof sheet / Retry, Export JSON, Retry failed, Clear history with in-page confirmation | `colophon-ui` |
| Local UI saved templates screen: save current batch template with profile/page budget, search, previews, Edit/rename, Export JSON, Import JSON, Use in batch, Delete | `colophon-ui` |
| Local UI template editor screen: full-screen monospace HTML editor with live character/line counts, `{{field}}` placeholder detection with counts and malformed-name warnings, name/profile/page-budget settings, revision history with timestamps and Restore, inline validation, Save template/Use in batch/Cancel, saved status, loading/error states, sticky narrow action bar | `colophon-ui` |
| HTTP service with per-tenant keys, queue, TTL, optional durable state, Dockerfile | `colophon serve` |
| 52-document corpus benchmark | `npm run corpus` |
| Paged Media Acid Test: public versioned 30-case corpus + per-engine/profile scorecards with pinned environment and honest pass/fail/skip reasons | `colophon acid`, `--scorecard-dir`, `--emit` |

Standards claims are deliberately scoped. Tagged output is measured with
veraPDF PDF/UA-1 at **105/106 rules, 809/811 checks** (one engine-owned rule
fails); PDF/A-2b is **fully compliant** on artifacts tried. No external
validator runs inside conversion for the PDF 1.7 profiles, and `--tagged` +
`--pdfa` cannot combine at the pinned validator model.

The **PDF 2.0 pack** (`--profile archive4` / `--profile archive4e` /
`--profile accessible2`, or the explicit `--pdfa4` / `--pdfa4e` / `--tagged2`
flags) is different: it writes a PDF 2.0 header and the PDF/A-4/4f/4e or
PDF/UA-2 tail, then runs **veraPDF** (flavour `4`, `4f`, `4e`, or `ua2`) as a
fail-closed gate and records the validator version and exact findings in the
receipt. `archive4`/`archive4e` + `tagged2` is the allowed combined claim, and
passes only when both validator runs pass. Install a veraPDF CLI and point
`COLOPHON_VERAPDF` / `--validator` at it; conversion fails verification if the
validator is missing or non-compliant. The **print** profile produces PDF/X-4
(or `X-6` with `--pdfx`) output with its built-in structural preflight
(warnings like uncovered DeviceRGB content, transparency or unused spot colors
are recorded in the receipt), and an optional external PDF/X validator can be
wired through `--pdfx-validator` / `COLOPHON_PDFX_VALIDATOR`. The **einvoice**
profile embeds a CII `CrossIndustryInvoice` XML as `factur-x.xml` on the
PDF/A-3b archival path and is gated fail-closed by both veraPDF flavour `3b`
and Mustangproject (`--facturx-validator` / `COLOPHON_MUSTANG`). Read
[STANDARDS.md](docs/STANDARDS.md) before making a compliance claim.

## Paged Media Acid Test

```bash
colophon acid --scorecard-dir acid-scorecard
colophon acid --list
colophon acid --emit dist/acid-corpus
```

`colophon acid` runs a public, versioned 30-case corpus covering modern CSS,
paged media, international text, standards, security, and scale. It publishes
per-engine (`section`, `flow`) and per-profile (`web` through `einvoice`)
scorecards carrying a pinned environment and exact pass/fail/skip reasons.
Documented Chromium/Colophon gaps (shadow DOM, canvas, source `@page` margin
boxes/named pages, footnotes, cross-references) are reported as known-gap
failures, not hidden; validator-gated cases (`archive4`, `accessible2`,
`einvoice`) skip with a reason when veraPDF / Mustangproject are unavailable.
CI emits the corpus, runs the suite, appends the Markdown scorecard to the job
summary, and uploads the scorecard artifact. See [ACID.md](docs/ACID.md).

## Two layout engines

**Section layout** (default, flag value `deck`): one detected semantic section
prints on exactly one sheet. If a section is too big, Colophon prints, counts
pages, and shrinks only as needed until the invariant holds. Best for decks,
briefs, proposals, and designed pages.

**Flow layout** (`--flow`): the clean body prints once and Chromium paginates
prose. Pages fill by flowing, not shrinking. Verification asserts a different
set (content completeness, no blank/clipped pages, no column overflow, probe,
budget) and reports keep-together as unmeasured because Chromium does not
expose the mapping. To force whole-body pagination explicitly (bypassing section
detection), pass `--flow --selector body`. Bare `--selector body` in section
mode shrinks the whole document onto a single sheet.

`--layout auto` measures first and picks one, recording its arithmetic.

## Page inspector and trace

```bash
colophon preview report.html --trace report.trace.json
```

`colophon preview` and the local UI (`colophon-ui`) include a page-layout
inspector built from the same clean-template measurement pass as printing: page
and margin boxes, break decisions, source-to-page mapping, overflow and
clipping overlays, a predicted tag/reading-order view, and `lint` findings
linked to the DOM nodes that cause them. The preview page overlays them on the
sheets and offers an "Export trace" link; the local UI opens the same model in
its Page inspector tab. A trace (`schema: colophon-layout-trace`) can be written
with `--trace <file>`, downloaded from `/trace`, or built with
`buildLayoutTrace()`. It is a diagnostic artifact, not a render receipt.

## Receipts and proof sheets

```bash
colophon statement.html --profile document --max-pages 2 \
  --receipt out/statement.receipt.json --proof
```

- **Page budget fitting.** With `--max-pages N` / `maxPages`, Colophon first
  renders normally, then runs an explicit bounded plan if the result is over
  budget: a readable shrink ladder down to 0.9, reflow into flow layout, and an
  optional alternate template with a slot (`fit.alternateTemplate` /
  `--fit-template`). The chosen strategy and scale, attempts, and per-section
  overflow reasons are recorded in `result.fitPlan`, the receipt, and the proof
  sheet. If nothing fits within the floor, verification still fails honestly.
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
- [ACID.md](docs/ACID.md) — Paged Media Acid Test corpus, scorecards, and known gaps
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
npm run acid -- --scorecard-dir acid-scorecard
```

No build step; ESM JavaScript plus hand-written `types/index.d.ts`. See
[CONTRIBUTING.md](CONTRIBUTING.md), [TESTING.md](docs/TESTING.md), and
[AGENTS.md](AGENTS.md) (working notes for AI agents/maintainers).

## Status and compatibility

- Current package version: **0.10.1**; receipt schema **1.0**.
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
