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
- Contract profiles (`web`, `document`, `accessible`, `archive`, `archive4`,
  `accessible2`) and presets.
- Page-budget fitting (`--max-pages` / `maxPages`, `--fit-template`,
  `--fit-slot`): bounded, explicit fit plans with a readable shrink ladder
  (floor 0.9), flow reflow, and an optional alternate template/slot; the
  chosen strategy and scale, attempts, and per-section overflow reasons are
  recorded in the result, receipt, and proof sheet. Covered by
  `test/fit.test.mjs` (verification status in [PROGRESS.md](PROGRESS.md)).
- PDF 2.0 standards pack: `archive4` (`pdfa4`/`pdfa4f`) and `accessible2`
  (`tagged2`) profiles with a `%PDF-2.0` header, PDF/A-4/4f and PDF/UA-2 XMP
  identifications, sRGB OutputIntent, embedded-font and embedded-file rules,
  single Document root in the PDF 2.0 namespace, FENote notes, MathML
  Associated Files, structure destinations, and a fail-closed external veraPDF
  gate (`4`/`4f`/`ua2`) whose name, version, and exact findings are recorded in
  the receipt. The combined PDF/A-4 + PDF/UA-2 claim passes only when both
  validations pass. Covered by `test/pdf2.test.mjs` (verification status in
  [PROGRESS.md](PROGRESS.md)).
- Render receipts (`--receipt`): deterministic JSON with hashes, checks,
  warnings, engine identity, and content-derived id.
- Proof sheets (`--proof`): separate deterministic one-page PDF built from the
  receipt; never appended to the artifact.
- Capture bundles (`colophon bundle` / `bundle()`) and deterministic offline
  replay (`colophon replay` / `replay()`) with intact source snapshot, captured
  responses, engine-pin checks, tamper detection, expected PDF hash and receipt
  id verification. CI-verified (299/299 on Node 20/22). See [BUNDLE.md](BUNDLE.md).
- Verification and diagnostics: page invariants, probe, lint rules, source
  accessibility audit (`lint --a11y`), page-layout inspector in `colophon
  preview` and the local UI (page/margin boxes, break decisions,
  source-to-page mapping, overflow/clipping overlays, tag/reading-order view,
  linked findings, exportable JSON trace; verification status in
  [PROGRESS.md](PROGRESS.md)), preview, local UI, `bytes` audit, golden
  regression with diffs.
- Paged Media Acid Test: a public, versioned 30-case corpus (`colophon acid
  --emit`, `--list`) covering modern CSS, paged media, international text,
  standards, security, and scale; a one-warm-browser runner and per-engine/
  profile scorecards with pinned environment and exact pass/fail/skip reasons
  (including honest known-gap failures and planned-profile skips), integrated
  with docs and CI artifacts/job summary. Covered by `test/acid.test.mjs`; see
  [ACID.md](ACID.md) (verification status in [PROGRESS.md](PROGRESS.md)).
- PDF 1.7 standards tails measured with a real validator: tagged PDF/UA-1-shaped
  output and PDF/A-2b-shaped archival output (flow-only; one claim per XMP
  packet). The PDF 2.0 pack is validator-gated per artifact (see above and
  [STANDARDS.md](STANDARDS.md)).
- Print and e-invoice profiles (milestone 6): `print` (PDF/X-4/X-6 output
  intent, ICC profile validation, bleed/trim/crop boxes, DeviceCMYK crop marks,
  exact-RGB spot-color Separation rewrite, built-in preflight with recorded
  warnings, optional fail-closed external PDF/X validator) and `einvoice`
  (Factur-X/ZUGFeRD on the PDF/A-3b archival path with embedded
  `/AFRelationship /Alternative` CII XML, Factur-X extension-schema XMP, sRGB
  intents, built-in preflight, and mandatory fail-closed veraPDF `3b` +
  Mustangproject gates). Tails, preflights, and validator results are recorded
  in results, receipts, and proof sheets; the Acid Test runs active
  `standards-pdfx4` and `standards-facturx` cases. Covered by
  `test/print-einvoice.test.mjs` (verification status in
  [PROGRESS.md](PROGRESS.md)).
- Variable-data batch conversion (`colophon batch`, `convertRecords()`): one
  HTML template with a CSV/JSON data file becomes one PDF per record through
  one warm browser, with HTML-escaped `{{field}}` substitution, deterministic
  `<template>-NNN.pdf` names, per-record receipts/proofs (summary schema
  `colophon-variable-batch`), page-budget fit per record, a 500-record cap, and
  fail-loud validation before browser launch. Covered by `test/records.test.mjs`
  (verification status in [PROGRESS.md](PROGRESS.md)).
- Finishing passes: deterministic minify, watermark, split.
- HTTP service (`colophon serve`) with per-tenant keys, queue, TTL, optional
  durable single-machine state, metering, Dockerfile.
- Engineering foundation: corpus benchmark, docs system with drift checks,
  brand module, compatibility aliases, migration guide.

## Next — milestone 7

Milestone 6 is implemented in the working tree (verification pending; see
[PROGRESS.md](PROGRESS.md)). The next milestones are tracked in the app's
roadmap; the candidates below remain deliberate later work.

## Later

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
