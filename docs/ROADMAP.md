# Roadmap

This is the product roadmap for Colophon. It is intentionally honest:
"Shipped" means implemented and covered by tests; "Next" means scoped and not
yet built; "Later" means valuable but not scheduled.

## Shipped — Colophon 0.10.0

- Two layout engines: section/sheet (closed-loop shrink-to-fit) and flow
  (Chromium pagination), plus auto layout choice.
- Print-CSS defeat, clean template, prelude/cover capture, footer merge.
- Deterministic byte output: fixed epoch, content-derived `/ID`, keyword,
  fixed producer, exact-pinned Playwright engine.
- Secure request gate: file/SSRF/private/metadata blocks, `--offline`,
  `--allow-net`, counted blocks; server-side policy.
- Batch inputs through one warm browser: files, URLs, stdin, globs, stdout,
  per-input output routing.
- Flow features: page numbers, running footer, TOC, outline mapping, fill
  policies, presets (`deck`, `report`, `book`, `invoice`, `contract`).
- Contract profiles (`web`, `document`, `accessible`, `archive`) and presets.
- Page-budget assertion (`--max-pages`) with verification failure.
- Render receipts (`--receipt`): deterministic JSON with hashes, checks,
  warnings, engine identity, and content-derived id.
- Proof sheets (`--proof`): separate deterministic one-page PDF built from the
  receipt; never appended to the artifact.
- Capture bundles (`colophon bundle` / `bundle()`) and deterministic offline
  replay (`colophon replay` / `replay()`) with intact source snapshot, captured
  responses, engine-pin checks, tamper detection, expected PDF hash and receipt
  id verification. See [BUNDLE.md](BUNDLE.md).
- Verification and diagnostics: page invariants, probe, lint rules, source
  accessibility audit (`lint --a11y`), preview, local UI, `bytes` audit, golden
  regression with diffs.
- Standards tails measured with a real validator: tagged PDF/UA-1-shaped output
  and PDF/A-2b-shaped archival output (flow-only; one claim per XMP packet).
- Finishing passes: deterministic minify, watermark, split.
- HTTP service (`colophon serve`) with per-tenant keys, queue, TTL, optional
  durable single-machine state, metering, Dockerfile.
- Engineering foundation: corpus benchmark, docs system with drift checks,
  brand module, compatibility aliases, migration guide.

## Next — milestones 2–6

Exact descriptions also live in the app's roadmap. Each milestone is a
user-visible feature, not an internal cleanup.

**Milestone 1 — Add a capture bundle and replay:** implemented in the 0.10.0
line on 2026-12-26 (`src/bundle.js`, CLI `bundle`/`replay`, `docs/BUNDLE.md`,
`test/bundle.test.mjs`). Marked complete once the test suite and docs check pass
in CI; see [PROGRESS.md](PROGRESS.md).

### 2. Add page-budget fitting strategies

Extend `--max-pages` / `maxPages` from a fail-only assertion into bounded,
explicit fit plans: a readable shrink ladder, a reflow candidate, and an
alternate template/slot when one is supplied. Respect a readable floor, report
the chosen strategy and scale, and list per-section overflow reasons. Record
the strategy in the result, receipt, and proof sheet; never shrink unboundedly.

**Why:** statements, invoices, mailers, and forms are often constrained by a
fixed page budget. A truthful fit plan is more useful than a post-render
failure.

### 3. Add a PDF 2.0 standards pack: PDF/A-4 and PDF/UA-2

Build a PDF 2.0 output path and two profiles: `archive4` (PDF/A-4/4f with
correct XMP, output intent, fonts, and embedded-file rules) and `accessible2`
(PDF/UA-2 structure, including notes, Associated Files, structure destinations,
and MathML where the source provides it). Add validator-backed fail-closed
gates for both, record validator name/version and exact findings in the
receipt, and allow combined claims only when validation passes.

**Why:** the current standards tails are measured PDF 1.7-era shapes. PDF 2.0
is where accessibility and archival requirements are heading, and validator
tooling now exists for PDF/UA-2 and PDF/A-4.

### 4. Build the visual page-layout inspector

Upgrade `colophon preview` / local UI with a page inspector: page and margin
boxes, break decisions, source-to-page mapping, overflow and clipping overlays,
tag/reading-order view, and findings linked to the DOM nodes that cause them.
Export a trace so a failing render can be diagnosed without guessing. Reuse the
existing measurement pipeline; do not add a new layout engine.

**Why:** the hardest support question is "why did this element move to page 3?"
A visual inspector turns a black-box PDF into an explainable render.

### 5. Ship the Paged Media Acid Test

Create a public, versioned test corpus and a `colophon acid` runner covering:
modern CSS (Grid/Flex/container queries/shadow DOM/variable fonts/canvas),
paged media (margin boxes, named pages, footnotes, cross-references, TOC
convergence, columns, widows/orphans), international text (RTL/bidi, CJK,
vertical writing, Indic shaping), standards (PDF/UA, PDF/A, PDF/X, Factur-X),
security (SSRF, zip bombs, hostile fonts), and scale (long documents, big
tables). Publish per-engine/profile scorecards with pinned environment and
honest skip/fail reasons; integrate with docs and CI.

**Why:** it makes quality comparable, gives buyers a scoreboard, and turns
Colophon's claims into a public, repeatable benchmark.

### 6. Add print and e-invoice profiles

Add a `print` profile with CMYK/spot color handling, ICC output intent,
bleed/trim/crop marks, PDF/X-4/X-6 output, and preflight warnings. Add an
`einvoice` profile that embeds Factur-X/ZUGFeRD XML with the correct
relationship and XMP metadata on the archival path. Record validator/preflight
results in receipts and prove both paths with real validators.

**Why:** print bureaus, mail operations, and European invoicing teams need
PDF/X and hybrid invoices; today Colophon can lay out the pages but does not
claim either standard.

## Later

- Variable-data batches (JSON/CSV) with per-record receipts, overflow
  analytics, and page-budget fit.
- Reading-order authoring and review for accessible PDFs.
- Richer paged-media typesetting (running strings, footnotes, indexes) where
  Chromium's print pipeline still lacks support.
- Validator-backed CI action / GitHub Action and rendered diff receipts.
- Receipt signing and external verification endpoints.
- Multi-machine serving, object storage, plans/metering, audit logs (hosted
  tier).
- Paged-media engine fork or integration for publication-grade typesetting.
- Automation template gallery and capture-to-template authoring.

## Explicit non-goals (current)

- A general PDF editor, office-suite converter, OCR system, or design tool.
- AI in the deterministic render path.
- A phone/browser-tab converter (the surrounding UI/preview can run in a tab;
  conversion drives a headless engine).
- A new browser layout engine from scratch.
- Silent, unverified conformance claims.

## How roadmap items are judged done

A milestone is done only when:

1. The user-visible behavior exists through CLI and/or library (and HTTP where
   relevant).
2. Types and docs are updated, including the truth label.
3. Tests cover the happy path and the failure/conflict paths.
4. Standards claims have a named validator and recorded results.
5. `npm test` and `npm run docs:check` pass in CI.

See [docs/README.md](README.md) for the docs map and
[ARCHITECTURE.md](ARCHITECTURE.md) for where each feature belongs.
