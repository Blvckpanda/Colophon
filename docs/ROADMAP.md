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
- Running footer placeholders (`--page-footer <text>` / `pageFooter`): flow-only
  bottom-margin footer accepting `{page}`, `{pages}`, and `{title}` placeholders
  (`{title}` resolves from `title` or the source `<title>`; `{page}`/`{pages}`
  are print-engine counters), with flow-only/value CLI validation, resolved
  footer records in the result, receipt, proof sheet, and JSON report, and
  footer options in the content digest and bundle/serve allowlists. Covered by
  `test/w3.test.mjs`, `test/cli-contracts.test.mjs`, `test/cache-key.test.mjs`,
  `test/receipt.test.mjs`, and `test/serve.test.mjs` (verification status in
  [PROGRESS.md](PROGRESS.md)).
- Finishing passes: deterministic minify, watermark, split.
- HTTP service (`colophon serve`) with per-tenant keys, queue, TTL, optional
  durable single-machine state, metering, Dockerfile, and validator-gated
  standards contracts: job options accept contract profiles, PDF 2.0 claims,
  attachments, and server-configured validator paths (client-supplied validator
  paths are rejected 400; job reports record claims and verdicts, including
  failed gates). Covered by `test/serve.test.mjs` (verification status in
  [PROGRESS.md](PROGRESS.md)).
- HTTP job receipts and proof sheets: authenticated, tenant-isolated
  `GET /v1/jobs/:id/receipt` (deterministic receipt JSON) and
  `GET /v1/jobs/:id/proof` (one-page proof sheet PDF) for finished jobs,
  including failed-verification results; artifacts retain the job's TTL/DELETE
  lifetime and durable restart, redact server validator/workdir paths, and
  record artifact SHA-256/byte hashes with claim/verdict data in the job report.
  Covered by `test/serve.test.mjs` and `test/serve-state.test.mjs`
  (verification status in [PROGRESS.md](PROGRESS.md)).
- HTTP job progress over SSE: authenticated, tenant-isolated
  `GET /v1/jobs/:id/events` sends the current public job status and retained
  progress immediately, then streams `status`, `progress`, and terminal
  `done`/`failed` events until completion or disconnect, with `closed` events
  on DELETE/TTL/shutdown. Open streams are bounded per tenant, disconnect
  releases a slot, and event payloads never include server validator/workdir
  paths. Covered by `test/serve.test.mjs` (verification status in
  [PROGRESS.md](PROGRESS.md)).
- Local UI conversion history screen (`colophon-ui`): token-gated `/history`
  routes backed by the session store list completed single conversions and
  finished batch records newest first with source name, profile badge, page
  count, verification status pill, and Open PDF / View receipt / Retry actions;
  rows expand to show the verification summary and output size, with All /
  Passed / Failed filters, search, distinct empty/loading/error states, and
  narrow-screen rows collapsing to two lines with the actions in a bottom row.
  Single conversions write deterministic receipts beside their session history
  PDF copy and retries update entries in place; no new layout engine. Covered by
  `test/ui-history.test.mjs` (verification status in [PROGRESS.md](PROGRESS.md)).
- Local UI proof sheet downloads: single conversions and batch records generate
  deterministic one-page proof sheet PDFs beside their receipts in the session
  store, served through token-gated `/history/:id/proof` and
  `/batch/:id/records/:n/proof` routes with `proofUrl`/`hasProof` metadata, and
  the History and batch screens expose Proof sheet actions (disabled when no
  receipt/proof exists). Artifacts follow retry/failure cleanup and stay in the
  session temp workdir. Covered by `test/ui-history.test.mjs` and
  `test/ui-batch.test.mjs` (verification status in [PROGRESS.md](PROGRESS.md)).
- Local UI history clear and retry-failed actions: the History screen adds a
  Retry failed action that re-runs every failed single conversion sequentially
  and re-queues every failed batch record through `POST /history/retry-failed`,
  plus a Clear history button with an in-page confirmation panel that clears
  all session history entries, batches, and their PDF/receipt/proof copies
  through `DELETE /history`; statuses, buttons, and empty/loading/error states
  update accordingly. Covered by `test/ui-history.test.mjs` and
  `test/ui-batch.test.mjs` (verification status in [PROGRESS.md](PROGRESS.md)).
- Local UI history JSON export: an Export JSON action downloads the current
  All/Passed/Failed filter and search view through the token-gated
  `GET /history/export` route as `colophon-history.json` with source, profile,
  status, pages, bytes, timestamps, receipt id, verification summary, and
  artifact URLs; invalid filters fail loudly and repeated exports of the same
  view are deterministic. Covered by `test/ui-history.test.mjs` (verification
  status in [PROGRESS.md](PROGRESS.md)).
- Local UI saved templates screen (`colophon-ui`): token-gated `/templates`
  session-store routes save named HTML templates with their default profile and
  page budget, list them newest first with previews, retrieve one, and delete
  them. The Saved templates screen has the brand header and connection status,
  Save current template (capturing the batch setup), search, a single-column
  card list with document icon, name, profile badge, page-budget summary, size
  hint, Use in batch / Preview / Delete actions, expandable first-lines HTML
  preview, distinct empty/loading/error states, and narrow rows collapsing to
  two lines with actions in a bottom row; Use in batch fills the batch setup
  with the template, profile, and budget, with no new layout engine. Covered by
  `test/ui-templates.test.mjs` (verification status in [PROGRESS.md](PROGRESS.md)).
- Local UI saved template editing (`colophon-ui`): each Saved templates row has
  an Edit action that opens a prefilled editor for the template name, HTML,
  profile, and page budget, and saving updates the template in place through
  token-gated `PUT`/`PATCH /templates/:id` with the same validation as save,
  preserving id, creation timestamp, and list order while advancing `updatedAt`,
  byte size, and preview and refreshing the list and preview; validation,
  unknown-id, wrong content-type, and unchanged-after-error states are covered.
  Covered by `test/ui-templates.test.mjs` (verification status in
  [PROGRESS.md](PROGRESS.md)).
- Local UI saved template export and import (`colophon-ui`): the Saved templates
  toolbar adds Export JSON (downloads all saved templates with names, profiles,
  page budgets, and HTML as a deterministic `colophon-templates.json` through
  token-gated `GET /templates/export`) and Import JSON (accepts a local JSON
  file through `POST /templates/import`, validates every template with the save
  rules, adds valid entries in file order above existing templates, and reports
  failed entries loudly inline and in the response); exported files round-trip
  byte-identically, the template limit is reported as failures, and auth,
  ordering, validation, and page contract are covered by
  `test/ui-templates.test.mjs` (verification status in [PROGRESS.md](PROGRESS.md)).
- Batch ZIP receipts and proof sheets (`colophon-ui`): the batch Download all
  ZIP now includes each ready record's receipt JSON and one-page proof sheet PDF
  beside its PDF in deterministic per-record order with safe basenames, includes
  only artifacts that exist, omits records without a ready PDF, and keeps the
  PDF-only fallback and existing UI summary behavior; covered by archive
  parsing, auth, failed-record omission, and browser-backed ZIP tests in
  `test/ui-batch.test.mjs` (verification status in [PROGRESS.md](PROGRESS.md)).
- Batch ZIP manifest (`colophon-ui`): the Download all ZIP now ends with a
  deterministic `manifest.json` (schema `colophon-batch-manifest`, version
  `1.0`) listing `template`, `profile`, `maxPages`, included records
  (`index`, `label`, `status`, `receiptId`), and every included PDF, receipt
  JSON, and proof sheet with `name`, `kind`, `recordIndex`, byte size, and
  SHA-256 hash; existing entry names/order, the PDF-only fallback, and
  failed-record omissions are preserved, and repeated archives stay
  byte-identical. Covered by pure manifest/hash/package tests and browser-backed
  ZIP parsing/auth checks in `test/ui-batch.test.mjs` (verification status in
  [PROGRESS.md](PROGRESS.md)).
- Local UI template editor screen (`colophon-ui`): a full-screen Template editor
  opens blank from New template or prefilled from Saved templates Edit through
  the existing `/templates` routes, with a full-width brand/connection header, a
  two-column workspace pairing a large monospace HTML editor and live
  character/line count with name, profile chips, and page-budget settings, inline
  validation errors, Save template (POST for drafts, PUT for saved templates)
  and Cancel actions, a saved-status message, distinct loading/load-error states,
  and a narrow stacked layout with a sticky bottom save/cancel bar; Saved
  templates refreshes after saves and batch setup loading hooks remain in use,
  with no new layout engine. Covered by `test/ui-templates.test.mjs`
  (verification status in [PROGRESS.md](PROGRESS.md)).
- Template editor placeholder detection (`colophon-ui`): the Template editor
  scans HTML live for `{{field}}` placeholders and lists unique field names with
  occurrence counts, with inline warnings for empty or malformed placeholder
  names, updating as the user types while Save template and Cancel behavior stay
  unchanged; detection is pure and shared with the page script, with no new
  layout engine. Covered by `test/ui-templates.test.mjs` (verification status in
  [PROGRESS.md](PROGRESS.md)).
- Template editor Use in batch (`colophon-ui`): the Template editor adds Use in
  batch, which forwards the current HTML, name, profile, and page budget through
  the existing `colophonUi.loadBatchTemplate` hook without requiring a save
  first, validates non-empty HTML and a positive integer page budget (with a
  `template.html` name fallback), closes the editor, opens Batch conversion, and
  focuses its run action; Save template and Cancel are unchanged, and no new
  layout engine is added. Covered by payload helper, page contract, and hook
  wiring tests in `test/ui-templates.test.mjs` (verification status in
  [PROGRESS.md](PROGRESS.md)).
- Saved template revision history (`colophon-ui`): every successful update of a
  saved template archives the replaced version (name, HTML, profile, page
  budget, bytes, preview, and original `updatedAt` timestamp) with at most five
  newest revisions exposed through template snapshots and listed in the Template
  editor's Revision history panel with timestamps and Restore actions; Restore
  updates through `PUT /templates/:id` so the current version is kept in
  history, failed updates leave revisions untouched, order/validation are
  preserved, and deleting a template clears its revisions. Covered by storage,
  cap, restore, delete, page contract, and docs tests in
  `test/ui-templates.test.mjs` (verification status in
  [PROGRESS.md](PROGRESS.md)).
- Batch screen expandable record details (`colophon-ui`): each batch record row
  adds a Details toggle expanding an inline panel with verification summary,
  output size, pages/checks, receipt status/id, proof sheet availability, and
  error, mirroring the History detail panel; batch snapshots expose a
  `verification` object per record, existing row actions are preserved, and the
  narrow two-line layout gains only the expandable detail row. Covered by
  snapshot field/verification helper tests, page contract hooks, and
  browser-backed snapshot/detail assertions in `test/ui-batch.test.mjs`
  (verification status in [PROGRESS.md](PROGRESS.md)).
- Engineering foundation: corpus benchmark, docs system with drift checks,
  brand module, compatibility aliases, migration guide.

## Next — milestone 7

All app roadmap milestones through the PDF/A-4e engineering profile (including
3D model annotations), running page headers and footer placeholders, HTTP
contract profiles, HTTP job receipts and proof sheets, SSE job progress, local
UI conversion history, saved templates, and offline receipt verification are
implemented in the working tree (verification pending; see
[PROGRESS.md](PROGRESS.md)). Follow-on feature milestones are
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
