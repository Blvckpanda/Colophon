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
  `archive4e`, `accessible2`, `print`, `einvoice`) and presets.
- Page-budget fitting (`--max-pages` / `maxPages`, `--fit-template`,
  `--fit-slot`): bounded, explicit fit plans with a readable shrink ladder
  (floor 0.9), flow reflow, and an optional alternate template/slot; the
  chosen strategy and scale, attempts, and per-section overflow reasons are
  recorded in the result, receipt, and proof sheet. Covered by
  `test/fit.test.mjs` (verification status in [PROGRESS.md](PROGRESS.md)).
- PDF 2.0 standards pack: `archive4` (`pdfa4`/`pdfa4f`), `archive4e`
  (`pdfa4`/`pdfa4Conformance: '4e'`) and `accessible2` (`tagged2`) profiles
  with a `%PDF-2.0` header, PDF/A-4/4f/4e and PDF/UA-2 XMP identifications,
  sRGB OutputIntent, embedded-font and embedded-file rules, single Document
  root in the PDF 2.0 namespace, FENote notes, MathML Associated Files,
  structure destinations, and a fail-closed external veraPDF gate
  (`4`/`4f`/`4e`/`ua2`) whose name, version, and exact findings are recorded in
  the receipt. PDF/A-4e adds pdfaid:conformance E, engineering-file Associated
  Files with valid `AFRelationship`, and 3D stream/annotation preflight. The
  combined PDF/A-4/4e + PDF/UA-2 claim passes only when both validations pass.
  Covered by `test/pdf2.test.mjs` (verification status in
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
- Prepress imposition on the print path (`--impose <COLSxROWS|booklet>`,
  `--gutter <inches>`): fixed N-up grids (sides 1..4, row-major from top-left)
  and saddle-stitch booklet spreads (source page count must be a multiple of 4,
  `foldedSheets = pages / 4`, `sheets = pages / 2`). Trim-size source pages are
  placed 1:1 as Form XObjects on press sheets; each sheet preserves coherent
  MediaBox/BleedBox/TrimBox with gutter, bleed, and per-placement crop ticks.
  Plans and signature arithmetic are validated in built-in preflight and
  recorded in `result.print.imposition`, the receipt, proof-sheet checks, and
  the JSON report. Covered by `test/imposition.test.mjs` (verification status in
  [PROGRESS.md](PROGRESS.md)).
- Variable-data batch conversion (`colophon batch`, `convertRecords()`): one
  HTML template with a CSV/JSON data file becomes one PDF per record through
  one warm browser, with HTML-escaped `{{field}}` substitution, deterministic
  `<template>-NNN.pdf` names, per-record receipts/proofs (summary schema
  `colophon-variable-batch`), page-budget fit per record, a 500-record cap, and
  fail-loud validation before browser launch. Covered by `test/records.test.mjs`
  (verification status in [PROGRESS.md](PROGRESS.md)).
- Local UI batch conversion screen (`colophon-ui`): token-gated `/batch` routes
  reuse the records parsers and run one record per `convertMany()` job on the
  existing `createJobQueue()` worker pool. The screen has template and optional
  CSV/JSON drop zones, profile chips, page budget, records with page thumbnails,
  queued/converting/passed/failed pills, page + receipt status, Open PDF / View
  receipt / Retry actions, distinct empty/loading/error states, a sticky
  pass/fail/skip summary bar with ZIP Download all, and two-line narrow-screen
  rows. Covered by `test/ui-batch.test.mjs` (verification status in
  [PROGRESS.md](PROGRESS.md)).
- Factur-X XML authoring from invoice data (`colophon invoice <data>`,
  `--invoice-data`, `invoiceData`, `buildCrossIndustryInvoiceXml()`): JSON or
  HTML data attributes/tables author a CII `CrossIndustryInvoice` XML document
  at the `MINIMUM` or `EN 16931` profile level. Required seller, buyer, line,
  tax and total fields are validated with clear errors, totals and VAT groups
  are computed deterministically, supplied assertions are checked, and the
  generated XML passes through the existing einvoice profile with inferred
  conformance/guideline recorded in the result and receipt. Covered by
  `test/invoice.test.mjs` (verification status in [PROGRESS.md](PROGRESS.md)).
- PDF/A-4e engineering profile (`archive4e`, `--pdfa4e`,
  `pdfa4Conformance: '4e'`): PDF/A-4 XMP with `pdfaid:conformance E`, embedded
  fonts, engineering-file Associated Files carrying the required
  `AFRelationship` plus F/UF/EF/MIME subtype, source HTML
  `data-engineering-model` references to local `.u3d`/`.prc` files embedded as
  3D annotations with a `/Type /3D` stream, `/3DD`, appearance stream and an
  Associated File carrying `/AFRelationship /Source`, 3D stream U3D/PRC and
  Annex B annotation preflight, and a fail-closed veraPDF `4e` gate. Model
  references must be local `.u3d`/`.prc` paths confined to the source
  directory; unsupported formats, missing files and escapes are rejected. The
  claim and validator verdict are recorded in the result, receipt, proof sheet,
  and JSON report; incompatible standards claims (PDF/A-2b, PDF/UA-1, print,
  e-invoice, and 4f versus 4e) are refused. Covered by `test/pdf2.test.mjs`
  (verification status in [PROGRESS.md](PROGRESS.md)).
- Offline receipt verification (`colophon verify-receipt <receipt.json> --pdf
  <file>`, pure `verifyReceipt(receipt, pdfBytes)` helper): recomputes the PDF
  SHA-256/byte count and receipt id and validates schema, status, standards
  claim fields, and standards validation consistency; mismatches print clear
  diagnostics and exit non-zero. Covered by `test/receipt.test.mjs`
  (verification status in [PROGRESS.md](PROGRESS.md)).
- Running page headers (`--page-header <text>` / `pageHeader`,
  `--skip-first-page-header` / `pageHeaderSkipFirst`): flow-only top-margin
  header with `{page}`, `{pages}`, and `{title}` placeholders, optional
  first-page suppression, flow-only/value CLI validation, and resolved-header
  records in the result, receipt, proof sheet, and JSON report; header options
  enter the content digest and bundle allowlist. Covered by
  `test/w3.test.mjs`, `test/cli-contracts.test.mjs`, `test/cache-key.test.mjs`,
  and `test/receipt.test.mjs` (verification status in
  [PROGRESS.md](PROGRESS.md)).
- Finishing passes: deterministic minify, watermark, split.
- HTTP service (`colophon serve`) with per-tenant keys, queue, TTL, optional
  durable single-machine state, metering, Dockerfile, and validator-gated
  standards contracts: job options accept contract profiles, PDF 2.0 claims,
  attachments, and server-configured validator paths (client-supplied validator
  paths are rejected 400; job reports record claims and verdicts, including
  failed gates). Covered by `test/serve.test.mjs` (verification status in
  [PROGRESS.md](PROGRESS.md)).
- Engineering foundation: corpus benchmark, docs system with drift checks,
  brand module, compatibility aliases, migration guide.

## Next — milestone 7

All app roadmap milestones through the PDF/A-4e engineering profile (including
3D model annotations), running page headers, HTTP contract profiles, and
offline receipt verification are implemented in the working tree (verification
pending; see [PROGRESS.md](PROGRESS.md)). Follow-on feature milestones are
tracked in the app's roadmap; the candidates below remain deliberate later
work.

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
