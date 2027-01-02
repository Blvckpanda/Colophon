# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/) and the project adheres to
[Semantic Versioning](https://semver.org/).

## [0.10.1] - 2026-12-31

### Changed
- The completeness check requires all reader-visible text by default (was 99% of all letters). A short line such as an invoice total could be dropped and still pass. Text hidden on screen is no longer counted.
- A missing local stylesheet or image fails the run. `--allow-missing-assets` downgrades it to a report.
- Without `--layout`, a document that would have to shrink below 75% (60% for slide decks) to keep one section per sheet now flows. `--layout deck` keeps the old behaviour.
- Print CSS is still ignored, except rules that hide elements. Text left out that way is listed after the run, and `--show-hidden` keeps it.
- Hidden sections are skipped. `--show-hidden` prints them.

### Also fixed
- Scroll boxes and cropped cards are unfolded, canvases and form values are kept, and `html`/`body` attributes (theme classes, `dir`) reach the print copy.
- Timers and animations are stilled before capture, so self-rewriting widgets cannot fail the check or print text as pixels.
- Floating jump buttons and trailing empty spacers no longer print.
- Large decorative numerals near the edge are no longer reported as clipped.
- Chromium no longer contacts `accounts.google.com` on each run.
- `--profile accessible` output now passes veraPDF PDF/UA-1 on ordinary documents. It did not before, even for a single paragraph: unmarked painting, list items without `LBody`, unmapped `Strong`/`Em`, links without descriptions and `<figure>` wrappers.
- CSS-generated text is turned into real text for tagged output, and any text still filed as decoration is listed.
- An accessible run fails when an image has no `alt` attribute.
- A page with a looping script no longer hangs the run or holds a `serve` worker for good. `--page-timeout` (default 2 minutes) abandons it.
- `serve`: the per-tenant ceiling counts unfinished jobs only. Finished jobs used to count, so a key was locked out for 15 minutes after 16 conversions. Finished results are capped at eight times the ceiling, and `/v1/me` adds `activeJobs`.
- A failed input in a batch run now says why.
- `colophon invoice` wrote XML that broke the EN 16931 rules for exempt, reverse-charge, intra-EU, export and out-of-scope VAT. It now writes the rate and exemption reason, and refuses missing data with a message. A seller with only a tax number is refused for EN 16931.

### Fixed
- **HTML-vs-PDF content-completeness verification (`src/verify.js`, `src/flow.js`, `src/pipeline.js`, `src/receipt.js`, `src/report.js`, `bin/colophon.js`):** compares source letters and digits against extracted PDF text (character multiset, NFKC normalized, default threshold `0.99`), fails verification loudly listing sample missing words, and records a `content-completeness` check in render receipts and proof sheets. Added `--content-threshold <n>` and `--no-content-check`.
- **Silent content loss on hybrid pages (`src/detect.js`, `src/pipeline.js`):** when heuristic `semantic-children` detection covers less than 99% of non-`<nav>` visible body text (sibling blocks, headers, asides, content after `</main>`, or multiple wrapper `<div>`s), Colophon falls back cleanly to `whole-document` with scripts/styles/templates stripped (`cleanBodyHtmlInPage()`), and auto-flows oversized fallbacks (unless `--layout deck`, `--email`, or `--inspector` is requested). Added a clear error when section-mode shrink falls below Chromium's `0.1` scale minimum.
- **Lazy images, scroll reveals, and app scroll containers (`src/pipeline.js`, `src/template.js`):** promotes `loading="lazy"` images to `eager` (preventing 60s `img.complete` deadlocks), scrolls top-to-bottom (bounded at 60 steps) before capture to trigger `IntersectionObserver` reveals, catches stalled external image waits, sets `overflow-y: visible !important` on `html, body`, and expands `vh`-sized `overflow: auto`/`scroll` containers in `clampViewportSizedBlocksInPage()`.
- **Arabic / RTL `--probe` matching (`src/verify.js`):** `matchProbe()` normalizes with NFKC and matches RTL visual-order space-separated extracted glyphs (including mixed LTR+RTL phrases).
- **Docker browser discovery and pinning (`src/browser.js`, `src/doctor.js`):** checks Playwright's pinned `chromium.executablePath()` first (honoring `PLAYWRIGHT_BROWSERS_PATH` and preventing version drift) and checks `PLAYWRIGHT_BROWSERS_PATH` ahead of home-folder caches during fallback scans; `runDoctor()` catches missing `COLOPHON_CHROMIUM` paths and reports fallback vs exact pin.
- **CLI errors and flow progress log (`bin/colophon.js`, `src/pipeline.js`):** top-level error boundary prints concise `colophon: <message>` without raw stack traces unless `COLOPHON_DEBUG=1`; flow mode logs `compiled N page(s)` instead of `merged N page(s)`.
- **Line endings and report compatibility (`src/pipeline.js`, `src/report.js`):** normalized `src/pipeline.js` from CRLF to LF; omitted `contentOk` on section JSON output entries when absent.

### Security
- **Upgraded `pdfjs-dist` from `3.11.174` to `4.10.38` (`src/verify.js`, `src/flow.js`, `src/golden.js`, `test/determinism-cold.test.mjs`, `package.json`):** migrated all call sites to v4 ESM `.mjs` bundles (with `isEvalSupported: false`, `doc.destroy()`, and Blob-URL fake-worker loading in `golden.js`). `npm audit --omit=dev` now reports `0 vulnerabilities` (eliminating `GHSA-wgrm-67xf-hhpq` and the optional `canvas` advisory chain).

### Tests
- Added `test/content-loss.test.mjs` covering pure completeness/RTL/browser-path/CLI-error checks, all 14 content-loss audit patterns (both section and `--flow`), and a redacted hybrid post-`</main>` tall document with lazy images.

## [0.10.0] - 2026-12-26

**Colophon is the new name and framing.** The project formerly called Tympan is
now a **print compiler for the web**: HTML in, verified PDF out. The two layout
engines and instruments from the 0.9 line are retained; identity, contracts,
proof artifacts, and documentation are new. Entries below from earlier releases
use the former name and are kept as history. Migration map:
[docs/MIGRATION.md](docs/MIGRATION.md).

### Security
- **Two-layer filtering-proxy network gate (`src/security.js`, `src/browser.js`,
  `src/pipeline.js`, `src/flow.js`, `src/preview.js`):** closed the redirect,
  WebSocket, and `window.open()` popup bypasses against `page.route()` on
  `5773766` (and `tympan@0.9.0`). Every conversion and preview context now
  routes traffic through a local per-context loopback filtering proxy
  (`bypass: '<-loopback>'`, `serviceWorkers: 'block'`, WebRTC non-proxied UDP
  disabled) with true resolve-and-pin DNS validation, raw `3xx` streaming so
  every redirect hop is re-checked, `CONNECT`/`Upgrade` filtering, context-wide
  `routeWebSocket` gating, immediate popup closing, and `file:`/`mainPage`
  isolation (handling frame-less early popup navigations). Unsolicited Chromium
  background `CONNECT` probes are blocked with `403` without skewing
  `blockedRequests`. Regression suite: `test/security-gate.test.mjs`. CI matrix
  expanded to `ubuntu-latest` (Node 20, 22, 24) and `windows-latest` (Node 24).
- **Gate follow-up:** WebRTC still sent UDP because the launch flag was
  misspelled; NAT64 forms of private IPv4 addresses passed; a source URL that
  redirected to a blocked address printed the block page and exited 0; a bundle
  with a redirected asset replayed to different bytes. `blockedRequests` now
  counts each URL once. Regression suite: `test/security-gate-followup.test.mjs`.

### Fixed
- **Audit and release-hardening fixes (2026-12-29):**
  - `src/serve.js`: set `job.finishedAt` inside both `createJobQueue()` `.then`
    branches before `onStatus()` runs so terminal SSE events carry `finishedAt`
    and durable finished jobs expire under `sweep()` after restart; guarded SSE
    `res.write()` against mid-broadcast disconnects (dropping broken streams);
    checked `fs.existsSync(job.pdfPath)` on `GET /v1/jobs/:id/pdf` so missing
    artifacts return `409` instead of `500 ENOENT`. Tests: `test/serve.test.mjs`,
    `test/serve-state.test.mjs`.
  - `src/validator.js`: invoke `.bat`/`.cmd` validators (including veraPDF's
    `verapdf.bat`) on Windows via `cmd.exe /d /v:off /s /c` with verbatim
    quoting and rejection of control/`%` characters, fixing Node 20/22/24
    `EINVAL` spawn failures while preserving direct spawns on POSIX and for
    `.jar`/`.js` runners. Tests: `test/pdf2.test.mjs`.
  - `src/ui/server.js`: added an inline SVG data-URI favicon to eliminate the
    `403 (Forbidden)` console error for `/favicon.ico` behind the session token
    gate. Verified with the new live Playwright DOM suite
    `test/ui-browser.test.mjs`.

### Added
- **Batch screen expandable record details** (`colophon-ui`, `src/ui/batch.js`,
  `src/ui/server.js`): each batch record row now has a Details toggle expanding
  an inline panel with verification summary, output size, pages/checks, receipt
  status/id, proof sheet availability, and error, mirroring the History detail
  panel while preserving existing row actions and the narrow two-line layout;
  batch snapshots expose a per-record `verification` summary object
  (`ok`, `status`, `passed`, `failed`, `total`, `summary`). Tests:
  `test/ui-batch.test.mjs`; docs/API/CLI/CONCEPTS/ARCHITECTURE/TESTING/PROGRESS/
  ROADMAP updated.
- **Saved template revision history** (`colophon-ui`, `src/ui/server.js`): each
  successful `/templates/:id` update now archives the replaced version (name,
  HTML, profile, page budget, bytes, preview, and original `updatedAt`) into a
  newest-first revision list capped at five; template snapshots expose
  `revisions`, the Template editor shows a Revision history panel with
  timestamp and Restore actions that update through `PUT /templates/:id` while
  keeping the current version in history, failed updates leave revisions
  untouched, list order/validation are preserved, and deleting a template clears
  its revisions. Tests: `test/ui-templates.test.mjs`;
  docs/API/CLI/CONCEPTS/ARCHITECTURE/TESTING/PROGRESS/ROADMAP updated.
- **Template editor Use in batch** (`colophon-ui`, `src/ui/server.js`): the
  Template editor adds a Use in batch action that forwards the current HTML,
  name, profile, and page budget through the existing
  `colophonUi.loadBatchTemplate` hook without requiring a save first, validates
  non-empty HTML and a positive integer page budget (with a `template.html` name
  fallback), closes the editor, opens Batch conversion, and focuses its run
  action; Save template and Cancel are unchanged. Tests:
  `test/ui-templates.test.mjs`;
  docs/API/CLI/CONCEPTS/ARCHITECTURE/TESTING/PROGRESS/ROADMAP updated.
- **Template editor placeholder detection** (`colophon-ui`, `src/ui/server.js`):
  the Template editor now scans its HTML live for `{{field}}` placeholders and
  shows a list of unique field names with occurrence counts plus inline warnings
  for empty or malformed placeholder names, updating as the user types while
  save/cancel behavior stays unchanged; the detection helper is pure and shared
  with the embedded page script. Tests: `test/ui-templates.test.mjs`;
  docs/API/CLI/CONCEPTS/ARCHITECTURE/TESTING/PROGRESS/ROADMAP updated.
- **Batch ZIP manifest** (`colophon-ui`, `src/ui/batch.js`): batch Download all
  ZIP archives now end with a deterministic `manifest.json` (schema
  `colophon-batch-manifest`, version `1.0`) listing `template`, `profile`,
  `maxPages`, included records (`index`, `label`, `status`, `receiptId`), and
  every included PDF, receipt JSON, and proof sheet with `name`, `kind`,
  `recordIndex`, byte size, and SHA-256 hash; existing entry names/order, the
  PDF-only fallback, and failed-record omissions are preserved, and repeated
  downloads remain byte-identical. Tests: `test/ui-batch.test.mjs`;
  docs/API/CLI/CONCEPTS/ARCHITECTURE/TESTING/PROGRESS/ROADMAP updated.
- **Local UI template editor screen** (`colophon-ui`, `src/ui/server.js`): a
  full-screen Template editor opens blank from New template or prefilled from a
  saved template's Edit action through token-gated `/templates` routes, with a
  brand/connection header, a two-column workspace pairing a large monospace HTML
  editor and live character/line count with name, profile chips, and page-budget
  settings, inline validation errors, Save template (POST for drafts, PUT for
  saved templates) and Cancel actions, a saved-status message, distinct
  loading/load-error states, and a narrow stacked layout with a sticky bottom
  save/cancel bar; Saved templates refreshes after saves and existing batch
  setup loading hooks are reused. Tests: `test/ui-templates.test.mjs`;
  docs/API/CLI/CONCEPTS/ARCHITECTURE/TESTING/PROGRESS/ROADMAP updated.
- **Batch ZIP receipts and proof sheets** (`colophon-ui`, `src/ui/batch.js`):
  the batch Download all ZIP now includes each ready record's receipt JSON and
  one-page proof sheet PDF beside its PDF in deterministic per-record order with
  safe basenames and only artifacts that exist; records without a ready PDF are
  omitted, the PDF-only fallback and existing UI summary behavior are preserved,
  and repeated downloads remain byte-identical. Tests: `test/ui-batch.test.mjs`;
  docs/API/CLI/CONCEPTS/ARCHITECTURE/TESTING/PROGRESS/ROADMAP updated.
- **Local UI saved template export and import** (`colophon-ui`,
  `src/ui/server.js`): the Saved templates toolbar adds Export JSON, which
  downloads all saved templates as `colophon-templates.json` through
  token-gated `GET /templates/export` with deterministic `{ name, profile,
  maxPages, html }` entries in newest-first order, and Import JSON, which reads
  a local JSON file and posts it to `POST /templates/import`; every entry is
  validated with the save rules, valid entries are added in file order above
  existing templates, invalid or over-limit entries are reported in `failures`
  and inline in the screen, and exported files round-trip byte-identically.
  Tests: `test/ui-templates.test.mjs`;
  docs/API/CLI/CONCEPTS/ARCHITECTURE/TESTING/PROGRESS/ROADMAP updated.
- **Local UI saved template editing** (`colophon-ui`, `src/ui/server.js`): each
  Saved templates row now has an Edit action that opens a prefilled editor for
  the template name, HTML, profile, and page budget, and saving updates
  the template in place through token-gated `PUT`/`PATCH /templates/:id` with
  the same validation as save, preserving `id`, `createdAt`, and list order
  while updating `bytes`, preview, and a strictly advancing `updatedAt`; the
  list and preview refresh after saving and validation/error states show inline
  without changing the stored template. Tests: `test/ui-templates.test.mjs`;
  docs/API/CLI/CONCEPTS/ARCHITECTURE/TESTING/PROGRESS/ROADMAP updated.
- **Contract profiles, PDF 2.0 claims, and attachments over HTTP**
  (`src/serve.js`, CLI `colophon serve` flags `--validator`,
  `--facturx-validator`, `--pdfx-validator`): job `options` now accept contract `profile` values,
  `pdfa4`/`pdfa4Conformance`/`tagged2` claims, `attachments`, and einvoice
  inputs, with admission validation (`400`) for bad profiles, claims,
  attachments, conflicting contract options, and client-supplied validator
  paths (`validatorPath`, `facturxValidatorPath`, `pdfxValidatorPath`,
  `mustangPath`). Validator commands are configured on the server (flags,
  environment, or `createServeServer` options), passed to the same fail-closed
  gates as the CLI/library, and redacted from public reports/errors. Job
  reports now record `profile`, the applied `standards` tails,
  `standardsValidation`, `claims`, and a compact `verdict`, and failed-gate
  jobs keep their report available through `GET /v1/jobs/:id`. Tests:
  `test/serve.test.mjs`; docs/SERVE/CLI/API/ARCHITECTURE/SECURITY/DEPLOYMENT/
  TESTING/PROGRESS/ROADMAP updated.
- **Local UI saved templates screen** (`colophon-ui`, `src/ui/server.js`,
  `src/ui/batch.js`): token-gated `/templates` session-store routes save named
  HTML templates with their default profile and page budget, list them newest
  first with byte sizes and first-lines previews, retrieve one, and delete
  them. The Saved templates screen has the brand header and connection status,
  Save current template (capturing the batch setup), search, a single-column
  card list with document icon, name, profile badge, page-budget summary, size
  hint, Use in batch / Preview / Delete actions, expandable HTML preview,
  distinct empty/loading/error states, and narrow rows collapsing to two lines
  with actions in a bottom row; Use in batch fills the batch setup with the
  template, profile, and budget. Tests: `test/ui-templates.test.mjs`;
  docs/API/CLI/CONCEPTS/ARCHITECTURE/SECURITY/TESTING/PROGRESS/ROADMAP updated.
- **Local UI history JSON export** (`colophon-ui`, `src/ui/server.js`): the
  History screen adds an Export JSON action that downloads the current
  All/Passed/Failed filter and search view through the token-gated
  `GET /history/export` route as `colophon-history.json` (source, profile,
  status, pages, bytes, timestamps, receipt id, verification summary, and
  artifact URLs), with deterministic filename and body for the same view and a
  400 for invalid filters. Tests: `test/ui-history.test.mjs`;
  docs/API/CLI/CONCEPTS/TESTING/PROGRESS/ROADMAP updated.
- **Local UI clear history and retry failed actions** (`colophon-ui`,
  `src/ui/server.js`, `src/ui/batch.js`): the History screen adds a Retry failed
  action that re-runs every failed single conversion sequentially and
  re-queues every failed batch record through `POST /history/retry-failed`,
  plus a Clear history button with an in-page confirmation panel that clears
  all session history entries, batches, and their PDF/receipt/proof copies via
  `DELETE /history`. Buttons disable when there is nothing to do, and
  empty/loading/error states update through both actions. Tests:
  `test/ui-history.test.mjs`, `test/ui-batch.test.mjs`; docs/API/CLI/CONCEPTS/
  TESTING/PROGRESS/ROADMAP updated.
- **Local UI proof sheet downloads** (`colophon-ui`, `src/ui/server.js`,
  `src/ui/batch.js`): single conversions and batch records now generate
  deterministic one-page proof sheet PDFs beside their session receipts, served
  through token-gated `/history/:id/proof` and
  `/batch/:id/records/:n/proof` routes with `proofUrl`/`hasProof` metadata, and
  the History and batch screens expose Proof sheet actions (disabled when no
  receipt exists). Retry and failure cleanup remove stale proof files. Tests:
  `test/ui-history.test.mjs`, `test/ui-batch.test.mjs`; docs/API/CLI/CONCEPTS/
  ARCHITECTURE/SECURITY/RECEIPT/TESTING/PROGRESS/ROADMAP updated.
- **Local UI conversion history screen** (`colophon-ui`, `src/ui/server.js`):
  session-store history routes (`GET /history`, `GET /history/:id/pdf`,
  `GET /history/:id/receipt`, `POST /history/:id/retry`) backed by completed
  single conversions and finished batch records, newest first, with source
  name, profile badge, page count, verification status pill, and Open PDF /
  View receipt / Retry actions. Rows expand to show the verification summary and
  output size; All/Passed/Failed filters, search, and distinct
  empty/loading/error states are included, and narrow-screen rows collapse to
  two lines with actions in a bottom row. Single conversions write
  deterministic receipts beside their session history PDF copy, retries update
  entries in place, and snapshots expose URLs/counts rather than paths. Tests:
  `test/ui-history.test.mjs`; docs/API/CLI/CONCEPTS/ARCHITECTURE/SECURITY/
  TESTING/PROGRESS/ROADMAP updated.
- **HTTP job progress over SSE** (`src/serve.js`): authenticated,
  tenant-isolated `GET /v1/jobs/:id/events` sends the current public job status
  and retained progress immediately, then streams `status`, `progress`, and
  terminal `done`/`failed` events until completion or disconnect; DELETE, TTL
  expiry, and server shutdown emit `closed` and end the stream. Open streams are
  bounded per tenant (`maxEventStreamsPerTenant`, default 4; `429` over the
  bound), a disconnect frees its slot, and event payloads use the public job
  view and stored progress event names only (no server validator/workdir
  paths). Tests: `test/serve.test.mjs`; docs/SERVE/API/DEPLOYMENT/SECURITY/
  TESTING/PROGRESS/ROADMAP updated.
- **HTTP job receipts and proof sheets** (`src/serve.js`, `src/serve-state.js`):
  finished jobs now serve their deterministic receipt JSON at
  `GET /v1/jobs/:id/receipt` and one-page proof sheet at
  `GET /v1/jobs/:id/proof`, including failed-verification jobs. Both routes are
  authenticated and tenant-isolated (404 for another tenant), artifacts follow
  the job TTL/`DELETE` lifetime and restore with durable state, server
  validator/workdir paths are redacted before the proof is built, and job
  reports record `artifacts` SHA-256/byte hashes plus the existing
  claim/verdict data. Job responses include `receiptUrl`/`proofUrl`; `/pdf`
  remains `409` for failed jobs. Tests: `test/serve.test.mjs`,
  `test/serve-state.test.mjs`; docs/SERVE/API/DEPLOYMENT/SECURITY/RECEIPT/
  TESTING/PROGRESS/ROADMAP updated.
- **Running footer placeholders** (`src/flow.js`, `src/pipeline.js`, CLI
  `--page-footer <text>`, library `pageFooter`): the flow-only bottom-margin
  footer now accepts the same `{page}`, `{pages}`, and `{title}` placeholders as
  the running header (`{title}` resolves from `title` or the source `<title>`;
  `{page}`/`{pages}` become print-engine page counters). Empty values, non-flow
  use, and library misuse fail clearly; the resolved footer template is
  recorded in the result, JSON report, receipt, and proof sheet, and footer
  options enter the content digest and bundle/serve allowlists. Tests:
  `test/w3.test.mjs`, `test/cli-contracts.test.mjs`, `test/cache-key.test.mjs`,
  `test/receipt.test.mjs`, `test/serve.test.mjs`; docs/CLI/API/RECEIPT/SERVE/
  TESTING/DETERMINISM/ARCHITECTURE/ROADMAP updated.
- **Running page headers** (`src/flow.js`, `src/pipeline.js`, CLI
  `--page-header <text>` / `--skip-first-page-header`, library `pageHeader` /
  `pageHeaderSkipFirst`): flow-only top-margin header rendered by the print
  engine through `@top-left` margin boxes, with `{page}` and `{pages}` CSS page
  counters and `{title}` resolved from `title` or the source `<title>`. The
  skip-first option suppresses the header on page 1 with `@page :first`; misuse
  (non-flow, empty/missing value, skip without a header) is a usage error.
  The resolved header template and skip flag are recorded in the result, JSON
  report, receipt, and proof sheet, and opt into the content digest; header
  options are allowlisted for bundles and serve jobs. Tests:
  `test/w3.test.mjs`, `test/cli-contracts.test.mjs`, `test/cache-key.test.mjs`,
  `test/receipt.test.mjs`; docs/CLI/API/CONCEPTS/RECEIPT/SERVE/TESTING/
  DETERMINISM/ROADMAP updated.
- **PDF/A-4e 3D engineering models from source HTML** (`src/pdf2.js`,
  `src/pipeline.js`): on the `archive4e` / `--pdfa4e` path, elements carrying
  `data-engineering-model` (for example
  `<figure data-engineering-model="models/pump.u3d">`) resolve a local `.u3d`
  or `.prc` file confined to the source document's real directory (symlinks
  included; unsupported formats, missing/empty/oversized files, path escapes
  and non-local inputs without captured data are rejected) and embed it as a
  PDF 3D annotation: a `/Type /3D` stream (`Subtype` `U3D`/`PRC`), a
  `/Subtype /3D` annotation with `/3DD`, Rect, Print flag, appearance stream,
  and an Associated File carrying `/AFRelationship /Source` (also added to the
  EmbeddedFiles name tree and catalog `/AF`). The existing 4e preflight now
  verifies each 3D annotation's `/3DD` stream and `/AF` Source relationship,
  and the fail-closed veraPDF `4e` gate remains unchanged. Capture bundles
  inline resolved model bytes into the snapshot for deterministic replay;
  model names/descriptions/bytes enter the content digest when present.
  Covered by pure and browser-backed tests in `test/pdf2.test.mjs`; docs/CLI/
  API/STANDARDS/PROFILES/CONCEPTS/ARCHITECTURE/TESTING/ROADMAP updated.
- **Offline receipt verification** (`src/receipt.js`, CLI `colophon
  verify-receipt <receipt.json> --pdf <file>`, library
  `verifyReceipt(receipt, pdfBytes)`): recomputes the PDF SHA-256 and byte
  count and the content-derived receipt id, and validates the schema version,
  status consistency, standards claim fields (including PDF/A-4/4f/4e claim,
  flavour, and conformance), and standards validation claim consistency
  without rendering or running an external validator. Returns a structured
  `{ ok, receiptId, expectedReceiptId, pdfSha256, status, checks, errors }`
  record; mismatches print clear diagnostics and exit 1, missing files or
  arguments exit 2. Tests: `test/receipt.test.mjs`; docs/CLI/API/RECEIPT/
  TESTING/CONCEPTS/ROADMAP/PROGRESS updated.
- **PDF/A-4e engineering profile** (`src/pdf2.js`, `src/tagged.js`,
  `src/validator.js`, `src/profiles.js`, `src/receipt.js`, CLI `--pdfa4e`,
  profile `archive4e`, `pdfa4Conformance: '4e'`): adds PDF/A-4e identification
  (`pdfaid:part 4`, `rev 2020`, `conformance E`), embedded-font preflight,
  engineering-file Associated Files with the required `AFRelationship` plus
  F/UF/EF/MIME subtype, 3D stream U3D/PRC and Annex B annotation-type
  preflight, and a fail-closed veraPDF `4e` gate. The result, receipt
  (`standards.pdfa4.claim`/`conformance`/`flavour`, `checks[id=pdfa4]`, and
  `standardsValidation`), proof sheet, and JSON report record the claim and
  validator verdict. `--pdfa4e` refuses incompatible PDF/A-2b, PDF/UA-1,
  print/e-invoice and conflicting 4f claims; `archive4e`/`--pdfa4e` may combine
  with `--tagged2` when both gates pass. Engineering CLI attachments use
  `/AFRelationship /Source`. Tests: `test/pdf2.test.mjs`,
  `test/profiles.test.mjs`, `test/cli-contracts.test.mjs`,
  `test/cache-key.test.mjs`; docs/CLI/API/PROFILES/STANDARDS/RECEIPT/TESTING/
  DETERMINISM/CONCEPTS/ARCHITECTURE updated.
- **Factur-X XML authoring from invoice data** (`src/invoice.js`, CLI
  `colophon invoice <data.json|data.html>` and conversion `--invoice-data
  <file>`, library `invoiceData` option plus `buildCrossIndustryInvoiceXml`,
  `normalizeInvoiceData`, `parseInvoiceJson`, `parseInvoiceHtml`,
  `loadInvoiceData`): JSON objects or HTML `data-invoice` attributes and a
  `data-invoice-lines` table author a CII `CrossIndustryInvoice` XML document at
  the `MINIMUM` or `EN 16931` profile level. Required seller, buyer, line, tax
  and total fields are validated with clear field-path errors, line totals/VAT
  groups/header totals are computed with deterministic cent rounding, supplied
  `lineTotal`/`taxes`/`totals` assertions are checked, and XML escaping is
  applied. Generated XML passes through the existing einvoice profile (inferred
  conformance/guideline recorded in result and receipt, including
  `standards.einvoice.xmlGuideline`); `invoiceData` enters `hashInput()` and
  the bundle option allowlist. Tests: `test/invoice.test.mjs`; docs/CLI/API/
  PROFILES/STANDARDS/RECEIPT/DETERMINISM/BUNDLE/TESTING updated.
- **Prepress imposition for print** (`src/print.js`, CLI `--impose
  <COLSxROWS|booklet>` and `--gutter <inches>`, library `impose`/`gutter`):
  fixed N-up grids (sides 1..4, row-major from top-left; blank slots recorded)
  and saddle-stitch booklet spreads (source page count must be a multiple of 4,
  enforced with `foldedSheets = pages / 4`, `sheets = pages / 2`, front/back
  page order). Source pages are placed 1:1 at trim size as Form XObjects on
  press sheets; each press sheet preserves coherent MediaBox, BleedBox, and
  TrimBox geometry with configurable gutter, bleed, existing sheet crop marks,
  and per-placement crop ticks. Spot-color rewriting reaches imposed forms,
  preflight validates plan arithmetic/order and press-sheet boxes, and the
  plan is recorded in `result.print.imposition`, the receipt
  (`standards.print.imposition` + `imposition` check), proof sheet checks, and
  JSON reports. Imposition enters `hashInput()` and the bundle option
  allowlist. Tests: `test/imposition.test.mjs`, `test/cache-key.test.mjs`;
  docs/CLI/API/PROFILES/STANDARDS/RECEIPT/DETERMINISM/BUNDLE/TESTING updated.
- **Local UI batch conversion screen** (`colophon-ui`, `src/ui/server.js`,
  `src/ui/batch.js`): a full-screen batch view with template and optional
  CSV/JSON drop zones, profile chips, an optional page budget, and a records
  list showing page thumbnails, record labels, queued/converting/passed/failed
  pills, page count, receipt status, and Open PDF / View receipt / Retry
  actions. Distinct empty, loading and error states; sticky bottom summary bar
  with pass/fail/skip counts and Download all as a deterministic ZIP; narrow
  screens stack the setup cards and collapse rows to two lines. Token-gated
  `/batch` routes reuse the `src/records.js` parsers for fail-loud validation
  and run one record per `convertMany()` job on the existing
  `createJobQueue()` worker pool (no new layout engine); without a data file the
  template converts once as-is. Tests: `test/ui-batch.test.mjs`; docs/API/
  ARCHITECTURE/CONCEPTS/DEPLOYMENT/TESTING/CLI/README updated.
- **Variable-data batch conversion** (`src/records.js`, CLI `colophon batch
  <template> --data <file>`, library `convertRecords(templatePath, dataPath,
  options)`): renders one HTML template once per record from a `.csv` (header
  row, quoted fields, escaped quotes, embedded commas/newlines) or `.json`
  (array of flat objects) data file through one warm browser. `{{field}}`
  placeholders are substituted with HTML-escaped values; every placeholder must
  exist on every record. Outputs are deterministically named
  `<template>-001.pdf`...; per-record receipts are always built into the
  machine-readable `colophon-variable-batch` summary (`--json`) and can be
  written with `--receipt <dir>` / `receiptDir`; `--proof` writes a proof sheet
  beside each PDF. All conversion options (profiles, flow, `--max-pages`/fit,
  verification) apply per record. Malformed data, missing fields, unsupported
  file types and more than 500 records fail loudly before any browser work.
  Tests: `test/records.test.mjs`; docs/API/CLI/ARCHITECTURE/TESTING updated and
  the CLI/docs checks require `colophon batch` and `--data`.
- **Print and e-invoice profiles** (`src/print.js`, `src/einvoice.js`, CLI
  `--print`, `--pdfx <X-4|X-6>`, `--bleed`, `--crop-marks`/`--no-crop-marks`,
  `--icc-profile`, repeatable `--spot-color`, `--einvoice`,
  `--einvoice-xml`, `--einvoice-conformance`, `--facturx-validator`,
  `--pdfx-validator`; profiles `print`, `einvoice`): the `print` profile writes
  PDF/X-4 (or PDF/X-6 with a `%PDF-2.0` header) output with a validated ICC
  profile and `GTS_PDFX` output intent, deterministic PDF/X XMP
  (`pdfxid:GTS_PDFXVersion`, `pdf:Trapped`, title), expanded MediaBox and
  TrimBox/BleedBox/CropBox, background-matched RGB bleed fill and DeviceCMYK
  crop marks, exact-RGB Separation
  spot-color rewriting, and a structural preflight whose errors fail
  verification and whose warnings (DeviceRGB content, transparency, unused spot
  colors, CMYK intent with RGB content) are recorded in the result and receipt.
  An optional external PDF/X validator (`--pdfx-validator` /
  `COLOPHON_PDFX_VALIDATOR`) is fail-closed when configured. The `einvoice`
  profile embeds a CII `CrossIndustryInvoice` XML (max 16 MiB, conformance
  inferred from the guideline URN or overridden) as `factur-x.xml` with
  `/AFRelationship /Alternative` and MIME `application/xml` on the PDF/A-3b
  archival path, writes PDF/A-3b + Factur-X extension-schema XMP and an sRGB
  `GTS_PDFA1` intent, and is gated fail-closed by **both** veraPDF flavour
  `3b` and Mustangproject (`--facturx-validator` / `COLOPHON_MUSTANG`, `.jar`
  via `java -jar`); results are recorded in `result.print`/`result.einvoice`,
  top-level `preflight`, `standardsValidation` (including
  `additionalValidators` and `preflightOnly`), receipts, proof sheets, and JSON
  reports. Bundles allowlist print/einvoice options and XML/ICC/spot data but
  not validator paths. The Paged Media Acid Test corpus is now `1.1.0` with
  active `standards-pdfx4` and `standards-facturx` cases (honest skip for
  einvoice when a required validator is missing) and a pinned Factur-X
  validator probe. Tests: `test/print-einvoice.test.mjs`; profiles, digest,
  acid, docs, exports, and types updated.
- **Contract profiles** (`src/profiles.js`, `--profile`): `web`, `document`
  (`flow` + page numbers), `accessible` (`flow` + `tagged`), and `archive`
  (`flow` + `pdfa`). Profiles compose with presets; explicit flags win;
  conflicts fail loudly. `accessible` and `archive` remain separate because the
  pinned PDF 1.7 validator model rejects both identifications in one XMP packet.
  The PDF 2.0 pack adds `archive4` (`flow` + `pdfa4`) and `accessible2`
  (`flow` + `tagged2`) below.
- **Page budgets** (`--max-pages` / `maxPages`, `applyPageBudget()`): an
  over-budget render now fails verification with
  `verification.pageBudget = { max, pages, ok }`; the CLI exits non-zero and
  explains the budget. Requires verification (rejected with `--no-verify`).
  Budgets now run a bounded, explicit fit plan (`src/fit.js`): readable shrink
  ladder (1 → 0.98 → 0.96 → 0.94 → 0.92 → 0.9 floor), flow reflow for
  section-layout documents, and an optional alternate template/slot
  (`fit.alternateTemplate` / `fit.slot`, CLI `--fit-template` /
  `--fit-slot`). The result/receipt/proof sheet record the chosen strategy and
  scale; per-section overflow reasons are listed when nothing fits, and the
  plan never shrinks unboundedly.
- **PDF 2.0 standards pack** (`src/pdf2.js`, `src/validator.js`, `--pdfa4`,
  `--pdfa4f`, `--tagged2`, repeatable `--attach`, `--validator`; profiles
  `archive4`, `accessible2`): adds a `%PDF-2.0` output path, PDF/A-4 and
  PDF/A-4f (pdfaid part 4/rev 2020, conformance F for 4f, sRGB OutputIntent,
  embedded-font and embedded-file rules), PDF/UA-2 (pdfuaid part 2/rev 2024,
  single Document root in the PDF 2.0 namespace, FENote notes, MathML and
  attachment Associated Files with AFRelationship/F/UF/EF/Params, structure
  destinations on internal links, OpenAction, and outline items), and the
  combined PDF/A-4 + PDF/UA-2 claim. The external veraPDF gate (`4`/`4f`/`ua2`)
  is fail-closed and records validator name/version, compliance counts, and
  exact failed-rule findings in the result, receipt (`standardsValidation`,
  checks `pdfa4`/`tagged2`/`standards-validation`), proof sheet, and JSON
  report; missing, invalid, or non-compliant validation fails verification and
  exits 1 while still writing the artifact. Bundles store claims and attachment
  data but deliberately not `validatorPath`; replay re-runs the gate with the
  replay environment's validator. Tests: `test/pdf2.test.mjs`.
- **Paged Media Acid Test** (`src/acid-corpus.js`, `src/acid.js`, `colophon
  acid`, `docs/ACID.md`): a public, versioned 30-case corpus (schema
  `colophon-paged-media-acid`, deterministic hash, `--list`/`--emit` corpus
  files + `manifest.json`; bundled OFL variable and Devanagari fonts under
  `assets/fonts/`) covering modern CSS (Grid/Flex/container queries/shadow
  DOM/variable fonts/canvas), paged media (margin boxes, named pages,
  footnotes, cross-references, TOC convergence, columns, widows/orphans),
  international text (RTL/bidi, CJK, vertical writing, Indic shaping),
  standards (PDF/UA-1, PDF/A-2b, PDF/UA-2, PDF/A-4 plus planned PDF/X and
  Factur-X skips), security (SSRF private/metadata blocks, 4.2 MB zip-bomb
  decompression, hostile fonts), and scale (long documents, big tables).
  `runAcid()` converts through one warm browser and builds per-engine/profile
  scorecards with a pinned environment (Colophon/Node/OS/Playwright/Chromium/
  validator) and exact pass/fail/skip reasons. Known Chromium/Colophon gaps
  are reported as failures marked `knownGap`, failing the default exit code
  only for unexpected failures (`--strict` promotes known-gap failures);
  validator-gated profiles skip honestly without veraPDF; planned
  `print`/`einvoice` cases skip until milestone 6. CLI flags: `--list`,
  `--emit`, `--case`, `--category`, `--engine`, `--profile`, `--limit`,
  `--validator`, `-o/--out`, `--scorecard-dir`, `--markdown`, `--strict`,
  `--json`, `--quiet`. CI emits the corpus, runs the suite, appends
  `SCORECARD.md` to the job summary, and uploads the scorecard artifact. Docs:
  `docs/ACID.md`, CLI/API/TESTING/ARCHITECTURE/STANDARDS/SECURITY/README/etc.;
  types and library exports included. Tests: `test/acid.test.mjs`.
- **Page-layout inspector and trace export** (`src/inspector.js`, `colophon
  preview --trace <file>`, local UI Page inspector tab): upgrades `colophon
  preview` and `colophon-ui` with an inspector built from the existing
  clean-template measurement pass (no new layout engine): page and margin boxes,
  break decisions, source-to-page mapping, overflow and clipping overlays,
  predicted tag/reading-order view, and lint findings linked to the DOM nodes
  that cause them. Export the model as a JSON layout trace (`colophon-layout-trace`
  schema) via `--trace`, `GET /trace` (preview and UI), or library
  `buildLayoutTrace()` / `writeLayoutTrace()`; `convert({ inspector: true })`
  collects it on `result.inspector`. Tests: `test/inspector.test.mjs`.
- **Deterministic render receipts** (`src/receipt.js`, `--receipt <path>`):
  JSON schema 1.0 with product/engine identity, input label/content hash, exact
  output SHA-256/bytes/pages, profile/layout, standards tails, quality rollup,
  checks, warnings, raw verification, fixed-epoch `renderedAt`, and a
  content-derived `receiptId` (`rcpt_` + 24 hex). Single inputs write the exact
  path; batches write `<master>.receipt.json` into a directory. Written even
  when verification fails.
- **Proof sheets** (`--proof`): a separate deterministic one-page A4 PDF built
  from the receipt with pdf-lib built-in fonts and fixed metadata. Never
  appended to the artifact, so page budgets, layout, and conformance claims are
  untouched. It carries an explicit scope note: Colophon's own checks, not a
  third-party validation certificate.
- **Capture bundles and replay** (`src/bundle.js`, `colophon bundle`,
  `colophon replay`, `bundle()`, `replay()`, `--bundle-out`,
  `--allow-engine-mismatch`): a single `.colophon.json` bundle holds the
  post-script DOM snapshot (scripts stripped, local sibling images inlined,
  original base URL pinned), every allowed HTTP(S) response (status, sanitized
  headers, base64 body; redirects recorded individually), normalized render
  options, content hash, Colophon/Playwright/Chromium pins, and expected PDF
  hash/bytes/pages/receipt id. Replay validates the unkeyed integrity hash and
  engine pins, serves captured responses only (misses fail closed as “not in
  bundle”; no live network), restores the original content hash for `/ID` and
  keyword, and verifies PDF bytes, pages and receipt id. `result.bundle` and
  receipt `bundle` fields record provenance/matches; `--allow-engine-mismatch`
  renders drifting runtimes while reporting `ok:false`. Test coverage:
  `test/bundle.test.mjs` (pure tamper/engine tests + Chromium HTTP capture/offline
  replay and local-image deletion round trips).
- **Brand module** (`src/brand.js`): one source of truth for product name,
  package, version, PDF Producer, receipt schema version, and the
  `COLOPHON_*` → legacy `TYMPAN_*` environment fallback (new name wins).
- **Compatibility layer**: `bin/tympan.js` and `bin/tympan-ui.js` are import
  shims for the renamed `bin/colophon.js` / `bin/colophon-ui.js`; package bins
  expose `colophon`, `colophon-ui`, and legacy aliases; `TYMPAN_*` env vars
  remain read.
- **Documentation system** under `docs/` with truth labels, a docs map,
  concepts, architecture, CLI/API references, profile and receipt specs,
  determinism, standards, accessibility, security, testing, deployment,
  troubleshooting, migration, roadmap, releasing, FAQ, glossary, and ADRs.
  Added [docs/BUNDLE.md](docs/BUNDLE.md), [docs/COMPETITORS.md](docs/COMPETITORS.md)
  (sourced research, 2026-12-26), and the live [docs/PROGRESS.md](docs/PROGRESS.md)
  tracker. `scripts/check-docs.mjs`, `npm run docs:check`, and
  `test/docs.test.mjs` check required docs, internal links, CLI/doc agreement,
  and the rename boundary.
- **Tests:** `test/profiles.test.mjs` (pure profile/composition rules),
  `test/receipt.test.mjs` (receipt identity/checks/warnings, page budgets,
  deterministic proof PDFs, failed receipts, non-ASCII safety),
  `test/bundle.test.mjs` (bundle format/tamper/engine mismatch + round trips),
  `test/cli-contracts.test.mjs` (CLI usage/conflict contracts), and
  `test/docs.test.mjs` (docs drift).

### Changed
- **Package and command rename:** npm `tympan` → `colophon-pdf` (bare
  `colophon` is already taken on npm); command `tympan` → `colophon`;
  `tympan-ui` → `colophon-ui`. Repository metadata and docs target
  `Blvckpanda/Colophon`.
- **PDF rendering identity:** Producer `tympan <ver>` → `colophon <ver>`,
  keyword `tympan:<hash>` → `colophon:<hash>`, `/ID` derivation prefix
  `tympan-id` → `colophon-id`. Output bytes differ from 0.9.x once; determinism
  within 0.10.0 is preserved.
- **Content hash inputs:** finishing flags (`tagged`, `pdfa`, `minify`,
  `watermark`) now enter `hashInput()` when set, so distinct finishing runs do
  not share an identity.
- **Default paths:** golden baselines `.tympan/golden` → `.colophon/golden`;
  stdin scratch `.tympan-stdin-*` → `.colophon-stdin-*`.
- **Server/brand surfaces:** auth realm `colophon`, new env names in help and
  docs, updated CLI/UI/preview/lint/bytes/golden messages, package/README/
  CONTRIBUTING/SPEC/AGENTS rewritten for Colophon. `src/serve.js` allows
  `maxPages` as a job option; standards flags, contract profiles, and
  receipts/proofs are not exposed over HTTP yet.
- **Repository layout:** primary CLIs moved to `bin/colophon.js` and
  `bin/colophon-ui.js`; `.gitignore` now ignores both `.colophon/` and legacy
  `.tympan/`.
- **Packaging fix:** `assets/icc/` (the vendored sRGB profile used by `--pdfa`)
  is now included in npm `files` and copied by the Dockerfile; previously a
  published/container install could fail to find the profile at runtime.
- **Content identity fix:** `hashInput()` now includes `footerFromTitle`
  (book/contract running footers) and finishing flags when set, so distinct
  runs cannot share an input digest.
- **Release/docs research:** release workflow now runs Node 24 (npm trusted
  publishing requires Node ≥ 22.14.0 + npm ≥ 11.5.1) and has a separate
  verification gate before publishing; `docs/RELEASING.md` and `PUBLISHING.md`
  record the package-must-exist bootstrap rule, the 2-day first-publish window,
  immutable trusted-publisher connections, and token-expiry guidance.
  `docs/VISION.md` competitor claims corrected from dated sources in
  `docs/COMPETITORS.md`. Old Tympan images, landing assets, and
  `capture-assets.mjs` moved under `docs/archive/tympan-assets/` (archived, not
  active). Receipt verification output paths are now normalized to basenames for
  path-independent receipts.

### Fixed
- **Bundle replay is safe against untrusted bundle options.** `replay()` now
  reads only an allowlisted set of pure render options instead of spreading
  stored options into `convert()`; `executablePath`, `browser`, output paths,
  network policy, and `_`-prefixed keys (including an engine-pin bypass) can no
  longer be injected by a crafted bundle.
- **Local image inlining is confined to the source directory and disabled for
  untrusted inputs.** `resolveLocalAssets()` resolves real paths and refuses
  `..`/symlink escapes; replay, `colophon serve`, URL inputs, and pasted UI HTML
  no longer read arbitrary `file://` images. Fixed the inline byte counter to
  measure the decoded buffer, not the data-URI prefix.
- **Top-level `http(s)` URLs are no longer exempt from the request gate.**
  `requestGate()` only grants the top-level navigation exemption to local
  `file://` sources, so a submitted URL can no longer bypass `--offline` or the
  private/metadata address check in `colophon serve`.
- **`npx -y colophon-pdf ...` now resolves.** Added the `colophon-pdf` bin alias
  to `package.json`/lockfile (previously only `colophon`, `colophon-ui`, and
  legacy shims existed, so npm could not choose an executable for the package
  name). The Docker image now passes `--host 0.0.0.0`; `colophon serve` gained
  `--host` / `COLOPHON_SERVE_HOST`.
- **CI and release gates actually execute Chromium-backed tests.** Chromium is
  installed before `npm test`, and the release workflow runs tests, docs check,
  and smoke in a separate `verify` job before publishing. The clean-checkout
  corpus dependency is generated by `pretest`; the receipt test loads the proof
  PDF with `updateMetadata: false`; bundle path tests are cross-platform.
- **Proof sheet and JSON report defects.** Fixed missing spacing before check
  details, the contradictory "all checks passed" detail on a failed page budget,
  false `...` truncation on wrapped paths, absolute local path leakage in CLI
  labels, and mislabeled `CONTENT HASH`; `replay --json` top-level `ok` now
  includes `bundle.ok`. Removed duplicate CLI failure lines and disabled
  `profile` in HTTP job options so the documented standards boundary is true.
- **TypeScript surface synced.** `types/index.d.ts` now declares the default
  `convert` export and the previously missing runtime exports (tagged/verify/
  template/security/serve-state helpers, etc.), fixes `probe` to accept
  `RegExp`, removes the duplicate `contentWidth`, and is guarded by
  `test/types.test.mjs`.

### Added in the 0.9 line (included in 0.10.0)
- `scripts/corpus.mjs --modes section,flow,tagged,pdfa`: the corpus benchmark
  now measures every mode the tree ships in ONE run — same corpus, geometry
  and warm browser — and `docs/BENCHMARKS.md` carries the four-mode table plus
  per-archetype mean fill. First measurement (tree at `8ef3fc3`, 2026-11-08,
  52 generated documents, hash `50181de9c90324ed`, zero failures): section
  340 pages / 41% mean fill / 329 under the 70% target / 6.7 MB; `--flow`
  149 pages / 65% / 0 under target / 2.4 MB; `--flow --tagged` the same layout
  at 4.4 MB (the structure tree costs +83% bytes); `--flow --pdfa` the same
  layout at 2.5 MB. The doc states corpus size, flags, date and the commit
  measured, and the summary says plainly where flow wins (deck/resume/
  newsletter/cjk, 59-76% against 16-30%) and where it loses (form/quote/
  invoice/table-heavy, the short single-sheet archetypes). `docs/benchmarks.json`
  carries all four modes' per-document rows.
- `tympan serve --state-dir` turns three documented spike gaps into durable,
  single-machine seams, with zero new dependencies (a directory of JSON files,
  every write atomic via tmp+rename). Keys are stored as sha256 digests in
  `tenants.json` — the plaintext never reaches disk — with `tympan serve keys
  add|list|revoke` (list shows fingerprints; a revocation refuses the next
  request because the store is re-read per call). The job journal under
  `jobs/` re-queues incomplete work after a restart: queued and running rows
  are converted by the next process (at-least-once), rows whose HTML payload
  or result PDF is gone fail with that reason instead of hanging ("payload
  lost on restart" / "result lost on restart"), and finished jobs are served
  from `payloads/`. Metering counts every tenant always — submitted, succeeded
  and failed jobs, pages, bytes, convert milliseconds — persisted in
  `meter.json` and reported on `GET /v1/me`, with `DELETE` releasing bytes
  without rewriting accounting. Without `--state-dir` nothing touches disk:
  the spike behaves exactly as before. SPEC §6 records why a database, broker
  and object storage were deliberately not chosen, docs/SERVE.md names the
  restart semantics and what remains for a paid tier. Tests: an accepted job
  finishes on the next process (HTML payload included), lost payloads/results
  fail with the reason, keys persist and revoke (CLI included), the meter
  counts failures and survives restart; 8 new tests.
- `--pdfa`, with `--flow`: PDF/A-2b-shaped archive output, carried by real
  data and zero new dependencies. The catalog gets a GTS_PDFA1 OutputIntent
  bound to the 456-byte CC0 sRGB v2 characterization embedded verbatim from
  `assets/icc/sRGB-v2-micro.icc` (provenance and checksum in its README),
  and the deterministic XMP pairs `pdfaid:part 2 / conformance B` with the
  fixed dates and producer. Measured, not asserted: fully compliant under
  veraPDF 1.30.3 PDF/A-2b on both artifacts tried (144 of 144 rules, 1350 of
  1350 checks; 144 of 144 rules, 1059 of 1059 checks). One measured
  constraint shapes the surface: this validator build's PDF/A-2 XMP model
  rejects the pdfuaid identification schema even when declared the way its
  own metadata fixer declares it, so one packet carries one claim — a
  `--pdfa` packet has no pdfuaid entry, and `--tagged --pdfa` is refused at
  flag level with the reason in SPEC §6.
- `--tagged`, with `--flow`: the tagged, standards-shaped print. One print per
  document is what lets the engine's structure tag tree (`/StructTreeRoot`,
  marked content, real heading/list/link semantics) survive whole, so the
  flag is flow-only; the pipeline's deterministic tail adds what the engine
  does not own — `/Lang` from the page's `html lang` (deleted, never filled
  with the printing machine's locale, when the source names none),
  `ViewerPreferences /DisplayDocTitle true`, and an XMP packet with fixed
  dates, the tympan producer and the PDF/UA-1 identifier (written as
  `pdfuaid:part`, the schema property validators read), and every visible
  link annotation carries its own URI as its alternate description (PDF/UA-1
  7.18). Deck mode refuses
  the flag: its pages are merged from one print per section and share no
  structure tree. The suite verifies structurally via `inspectTagged`, and
  the output is checked against a real validator (veraPDF 1.30.3, PDF/UA-1:
  105 of 106 rules pass; the one failure is the engine's unmarked page-fill
  and clip ops — see SPEC §6).

## [0.9.0] - 2026-11-04

### Added
- **`tympan bytes` — the size instrument SPEC §4 Phase 2 hangs on.** Converts
  with the same flags (one warm browser, batches and globs included) and
  audits the PRODUCED PDF's bytes: images, embedded font programs, content
  streams (the paint list), forms/shadings, metadata, other, and structure
  (xref, dicts, trailer) — each bucket with its byte share and its largest
  object, images carrying their /Width x /Height. Pure scanner (`src/bytes.js`,
  zero-dep, per-object positional so binary stream data is never re-parsed),
  `--json` shape matches lint's. No decompression, no judging: the shares are
  what an optimization call must cite — Phase 2's exit criterion is a measured
  size reduction vs baseline, and this is the baseline instrument (first
  measured call: article-medium 80.2 KB → 82% fonts, the glyph-subset story
  `--flow` already wins 3.2x on).
- **`--minify` — the file-rewrite size pass SPEC §4 Phase 2 names.** Same
  document, fewer bytes: dictionaries pack into deterministic compressed
  object streams (32 objects / 4096-byte batches), the whole xref becomes
  one compressed `/Type /XRef` stream (PDF 1.5, `/W [1 4 2]`, contiguous
  range), unfiltered streams gain `/FlateDecode` (level 9; `/Length1`
  untouched — it describes the font program, not the stream), and everything
  else is copied verbatim with its original object number — no renumbering,
  ever. Integrity is asserted before writing (every `/N G R` must resolve,
  otherwise the pass refuses); encrypted and incrementally-updated files
  are refused loudly. Deterministic byte-for-byte. Measured with the bytes
  instrument on the prose corpus (article-medium, section mode): 82,148 →
  76,461 bytes (7%) with pdf-lib page count and pdfjs text extraction
  byte-identical on the rewritten file. `tympan bytes` buckets the new
  plumbing (ObjStm + XRef streams) as `other` so a minified report never
  reads as "more content". Result carries `minify` stats; a refusal
  degrades to the unminified file rather than failing a good conversion.
- **`--watermark` — Stamping, the semantics half of SPEC §4's Phase 2
  "watermark, stamping" item.** The pass draws centred, 45-degree, bold
  grey 15% text across EVERY page of the finished document — placement and
  font size are pure functions of page size and the font's own advance
  widths, stamped on both artifacts (master and email variant) with
  geometry that is identical everywhere and produces deterministic bytes
  (pdf-lib re-serializes with fixed metadata, `useObjectStreams: false` so
  the minify pass that runs right after works on the file form it is
  proven on). Semantics, not plumbing: a stamping failure aborts the
  conversion loudly instead of degrading silently, and a blank watermark
  is rejected before the browser launches. Result carries `stamp` (pages
  + text drawn); pdfjs confirms the text is in every page's extractable
  layer, through the e-mail variant and the stamp+minify composition.
- **`tympan lint --a11y` — the accessibility half of lint (SPEC §4's Phase 2
  item).** Opt-in: the audit costs a second body walk on the load visit, so
  it reads `auditA11y` on the conversion options and runs only when asked.
  Findings from `src/a11y.js` (unit-testable pure rules + one in-page
  collector): `a11y-html-lang` (WCAG 3.1.1), `a11y-img-alt` (1.1.1 — a
  missing attribute; `alt=""` stays correct for decorative),
  `a11y-form-label` (4.1.2), `a11y-contrast` (1.4.3 — the text color
  composited with alpha over its nearest opaque ancestor background, 4.5:1
  floor, 3:1 for large type), `a11y-heading-order` (1.3.1), plus notes for
  zero-or-several h1, no headings, generic link text ("click here" with no
  aria-label) and headerless data tables. All warnings/notes — they never
  fail a run by default; `--strict` promotes them like lint's own. The
  rules run on the SAME source audit trip and carry capped lists with real
  totals, so a 400-image document cannot flood a log.

- **`--split` — the split half of SPEC §4's Phase 2 "merge/split/compose"
  item.** The finished master is rewritten as one artifact per sheet, written
  beside it in page order (`<out>-p01.pdf`, ...) in a stable, digit-count-padded
  naming scheme. Parts are copied with pdf-lib's `copyPages` (resources ride
  along byte-identical), inherit the document's info fields, and take the
  deterministic metadata tail from `finalize.js` (fixed dates, same Producer).
  The pass runs LAST — after stamp and minify — so a part is exactly what the
  reader gets from the master, in the compact form the minify pass produced,
  and re-splitting the same master moves not a byte. Result carries `split`
  (parts + files); pdfjs confirms each part holds exactly one page — its own,
  never the next one's.

### Security
- **`tympan ui` is gated: a per-session token on every route, a loopback Host
  allowlist, and JSON-only POST bodies.** The local preview server used to
  accept anything that reached the port, so a hostile web page could
  no-preflight a `POST /convert` at it (or rebind DNS to it) and read back the
  rendered PDF of a local file. The server now mints a per-session token
  (24 random bytes; accept `options.token` in tests) and requires it on every
  route — `GET /`, `GET /events`, `GET /pdf`, `POST /convert`, `POST /watch` —
  carried in the query string because `EventSource` and the PDF `iframe`
  cannot send custom headers (timing-safe compare). A request's `Host` must
  resolve to `127.0.0.1`/`localhost`/`::1` on the actually-bound port, so a
  forged `Host` (evil.example) or a DNS-rebound name is refused (403) even
  with a valid token, and trailing-dot forms are normalized. POST bodies that
  are not `application/json` are refused with 415 before parsing — nothing a
  no-preflight POST can ship. The bin prints the tokenized URL; the page
  carries its own key in its client code. Pinned by `test/hardening.test.mjs`.
- **The release workflow cannot leak a publish credential, and its supply
  chain is pinned.** `release.yml` upgraded to: every action pinned to a full
  commit SHA (version noted in an adjacent comment, so an audit reads the
  intent), the trusted-publishing npm upgrade pinned to an exact version
  (`npm@11.21.1`, above the 11.5.1 OIDC floor) instead of an unpinned
  `@latest`, and the GitHub Release split into its own job WITHOUT
  `id-token: write` — a compromised release action can now create a release
  but cannot mint an npm publish credential. The publish job holds
  `id-token: write` and nothing else; the tarball travels to the release as
  an artifact, so pack and release cannot drift.

### Fixed
- **A screen-`min-height:100vh` cover threw `SPILL PAGES` that no shrink could
  answer.** Chromium re-resolves `vh` against the print layout viewport
  (paper ÷ scale), so every shrink step raised the very height it was trying
  to fit — the loop burned all six retries at scale 0.55 with 608px of content
  and threw (found 2026-11-02 on a Harbor-Gardens-style AI deck). The fix is
  dimensional: before any measurement or print, blocks whose stylesheets
  declare a `vh` unit on `height`/`min-height` and lay out at ≥ 95% of the
  load viewport are rewritten to the sheet's own text-area height in CSS px —
  an absolute value the print pass cannot re-inflate — so the cover fills the
  sheet it is printed on. Counts ride the judged page record (`vhClamped`) and
  the flow result; `measureSections` clamps identically so preview numbers and
  the layout-auto chooser describe the same sheets the print will make. Pinned
  by `test/spill.test.mjs`.
- **A footer nested inside the last section printed twice.** The pull-out
  merger grabbed any `<footer>` with a bare `querySelector` — including one
  inside a section — and `mergeFooter()` then appended a copy of the band into
  the same section's html, so the flow body carried the footer text twice
  (stranded sheet at ~1% fill before it). The `<footer>` selectors are now
  direct-child scoped (`main > footer`, `body > footer`): a footer inside a
  section is content, not a trailing band. Pinned by `test/flow.test.mjs`.
- **Every page was silently scaled to 0.902, and the cause was our own
  measurement.** `resolveGeometry()` laid the document out at 774px (a constant)
  while A4 minus the default side margins is a 698px column, and
  `measureBlockInPage()` took `documentElement.scrollWidth` — which can never be
  smaller than the viewport tympan itself created. So a 700px document measured
  774px and Chromium scaled every page to fit, rendering type 10% smaller than
  authored. Geometry now carries `columnW` (the printable column) and `loadW`
  (the width the source is rendered at while measuring), `contentW` is clamped
  to `columnW`, and the width is measured on the content box. New
  `--content-width <px>` (also `contentWidth` in the API and `serve` options)
  can narrow the measure; nothing can widen it past the paper. Measured on the
  Kitch deliverables: width scale 0.902 → 1.000, mean fill +12.5%, +15.3% and
  +19.0% on the three documents, page counts unchanged —
  [docs/BENCHMARKS.md](docs/BENCHMARKS.md), "Real deliverables".
- **A document's own print CSS ran at print time, while `tympan lint` said it
  was ignored.** The clean template copied the source's first `<style>` verbatim,
  so `@media print` rules applied; a fixture with a print-only
  `min-height: 2000px` failed with `SPILL PAGES` even after six shrink retries.
  `buildCleanTemplate()` now reads the source's styles through the CSSOM and
  drops `@page` rules and print-only media blocks (keeping the non-print queries
  of a mixed list), and copies every head `<style>` in document order instead of
  only the first. Pinned by `test/layout-width.test.mjs`.
- **`--json` dropped the flow facts the result carries.** `layoutChoice`,
  `fillPolicy`, `toc`, `outline` and `pageFooter` were set on the result (and
  declared in the types) but never serialized, so `--layout auto` could not
  state WHY it picked a mode — the plan's own gate — and `--fill tight`'s
  ladder was invisible to CI. All five now travel in the report (null in
  section mode or when the switch is off, so "switch off" and "field missing"
  stay distinguishable); pinned in `test/phase1.test.mjs`.
- **A flow-mode page was judged by the section-mode target.** `underfilled`
  was computed for every page record against `--target-fill` (70%), so a flow
  document reported phantom page numbers in `underfilledPages` even though flow
  pages are filled by Chromium, not by one-section-per-sheet arithmetic. Flow
  records now carry `underfilled: null` (the tri-state mirrors
  `keptTogether`'s "unjudged in this mode") and the rollup's
  `underfilledPages` stays empty; section mode keeps the boolean and every
  number it ever reported. Every caller that knows the mode passes it
  explicitly — the pipeline's flow branch and `tympan lint`'s records — while
  the inference fallback stays for callers who genuinely don't. Type:
  `underfilled: boolean | null`. Sparse flow pages are still reported, by the
  flow-specific `flow-near-empty` rule with its own 10% floor.
- **A request with a malformed Host header crashed the whole `tympan serve`
  process.** `new URL(...)` outside the parse guard threw before the handler
  ran, so one malformed request (a hostile scan or a broken client) took the
  server — and every queued job — down with it. Host and request-target
  parsing are now inside the guarded path and answer 400; the process
  survives and keeps answering. Pinned by `test/hardening.test.mjs`.
- **Two competing configurations could print the same input digest.** The
  flow-options line in `hashInput()` sat INSIDE the block comment above it,
  so `--flow`, `--page-numbers` and the fill presets never reached the
  deterministic-input hash and the PDF's `tympan:<hash>` keyword was the same
  for outputs that differed. The line lives outside the comment now (with a
  note saying it must stay there), flow options still hash only when flow is
  on so section-mode bytes do not move, and every option that can change
  output bytes is hashed. Pinned by `test/cache-key.test.mjs`.
- **A malformed %-sequence in a preview sheet name crashed the server.**
  `decodeURIComponent` on the request path was unguarded, so one bad request
  answered with an unhandled rejection instead of a status. It is now
  guarded and the malformed name answers 400 (`src/preview.js`).
- **A null `--target-fill` silently disabled lint's underfilled rule.**
  `Number(null)` is 0 and finite, so a null target slipped past the default
  as "target 0" and nothing was ever flagged underfilled. An explicit 0 still
  turns the rule off — the documented behavior for a deliberately sparse
  deck — and only an explicit one does. Pinned by `test/hardening.test.mjs`.

### Added
- **`tympan serve` — the hosted slice, as a spike with production-shaped seams.**
  An HTTP API over the same converter: per-tenant API keys (timing-safe compare,
  empty key store = no access), a bounded FIFO queue with a worker pool and a
  per-tenant ceiling, TTL retention with early `DELETE`, request size caps, and
  `/healthz` for a load balancer. Two decisions make it an API rather than an
  SSRF proxy, both pinned by tests: a caller sends `html` or `url` and **never a
  server path**, and `offline`/`allowNet` are the SERVER's policy, dropped from
  any submitted job. A job that converts but fails verification is reported
  failed. `Dockerfile` is based on the Playwright image at the exact pinned
  engine version; [docs/SERVE.md](docs/SERVE.md) states plainly what is real and
  what a paid tier still needs ([src/serve.js](src/serve.js)).
- **A corpus benchmark, with published numbers.** `scripts/corpus/generate.mjs`
  builds 52 documents from 13 archetypes (article, report, invoice, résumé,
  deck, wide-table ledger, form, quote, newsletter, RTL, CJK, dark theme,
  viewport-sized hero) deterministically; `scripts/corpus.mjs` measures every one
  and writes [docs/BENCHMARKS.md](docs/BENCHMARKS.md) plus
  [docs/benchmarks.json](docs/benchmarks.json) — page count, mean/minimum fill,
  size, render time and lint findings per document, with the engine pin, corpus
  hash and platform, and a `--compare` mode for drift between releases. The
  current run: 52 documents, 340 pages, 15.7 MB, mean page fill 41%, 97% of
  pages under the 70% target, 0 pages wider than the column, median 2.0s per
  document (38% mean fill before the layout-width fix, with the same page
  count). A test fails if the committed numbers stop matching the generator,
  and a checked-in appendix keeps the hand-measured real deliverables in the
  published file across regenerations.
- **`tympan lint` — diagnostics that name the page, not the average.** Converts
  with the same flags and rules over the measurements the pipeline already
  takes: per-page fill, stranded headings, split keep-together blocks, images
  that never loaded (`broken-asset`, an error), blocked requests with their
  reason, the source document's own print CSS (read through the CSSOM), and
  fixed-position or viewport-sized blocks. `--strict` promotes warnings to
  failures; `--target-fill` moves the line (0 disables it, for a deliberately
  sparse deck); `--json` prints findings. It never rasterizes — every finding
  comes from a DOM measurement or a computed geometry value — and a sparse page
  is a finding, not a defect, because covers and full-bleed figures are meant to
  be sparse. Library: `lintDocument`, `summarizeLint`, `lintExitCode`,
  `formatLintReport`, `failureReport` ([src/lint.js](src/lint.js)).
- **`column-narrower-than-layout`, plus the note that replaces it.** The rule
  names the defect it was written for — a layout wider than the column, so
  Chromium scales every page (measured at 0.902 on our own deliverables) — and
  now acts as an invariant check, because geometry resolution caps the layout at
  the column. The cap itself is reported once per document as
  `content-width-clamped`, with the wider-measure remedies named.
- **`tympan test --diff` — a side-by-side review image per differing page.**
  Three panels at the comparison's own grid (baseline | current | current with
  the differing cells marked), magnified with nearest-neighbour scaling so one
  visible block is one compared cell. Written to `<golden>/diff/<input>/pNNN.png`
  (library: `diff`/`diffDir`), and the report says where on the sheet the change
  is (`diffBands`: "change is 12-38% down the sheet") — which separates a
  whole-page reflow from one moved block. A review image is never a reason to
  fail: if composing one fails, the comparison result stands.
- **The source audit travels with the result.** `convert()` now returns
  `audit` (print CSS counts, fixed/viewport-sized blocks, images that failed to
  load per page, blocked requests with reasons) and `--json` serializes it, so CI
  can gate on a lost image without a second run of the pipeline.

### Added
- **`tympan preview` — see where the cut will fall, before converting.** Serves
  a local page (127.0.0.1 only, no dependencies) with one paper-sized sheet per
  detected section: the section rendered at the print column width and scaled by
  the factor the printer will apply, the usable text area drawn to scale, a line
  where the content will stop, corner tags for the fill percentage and shrink
  factor, a badge when a sheet ends on its own heading, and the lint findings in
  the sidebar. The file is polled: save it and the page re-measures. The
  measurement runs the printer's own clean template, waits and
  `measureBlockInPage` — not a parallel implementation — and a test pins the
  agreement (preview fill vs converted fill, every page). Library:
  `buildPreviewReport`, `createPreviewServer`, `previewPage`, `sheetSizePx`
  ([src/preview.js](src/preview.js)). CLI: `tympan preview <input> [--port n]`,
  with every convert flag (geometry, margins, orientation, selector, offline)
  applying so the preview matches the conversion you are about to run.
- **Shared measurement module** ([src/measure.js](src/measure.js)): the in-page
  block measurement (height, real content width, last block kind, failed images)
  moved out of `printSection`, so the printer and the preview measure with one
  function instead of two copies of the same scan.

### Changed
- **A shrink is now attributed.** `scaleApplied` said a page shrank, but not
  why, so one document-wide width mismatch read as nine per-page warnings on the
  Kitch deck. Page records gain `widthScale` and `scaledFor` (`height` | `width`
  | `none`); `quality.shrunkPages` counts height-bound shrinks only, and the new
  `quality.overflowPages` carries the width-bound ones. The CLI quality line
  follows ("2 page(s) shrunk to fit; 7 page(s) wider than the column").

### Fixed
- **`--format letter` printed into an A4-shaped box.** `resolveGeometry`
  hard-coded the inches (8.27×11.69) for every format, so a letter document was
  laid out by Chromium on an A4 page and then merged onto a 612×792pt letter
  sheet — an inconsistency that survived because the two ratios are nearly
  identical. Inches are now derived from the chosen format's points (72/inch):
  letter is 8.5×11in, A4 is unchanged (8.27×11.69in), so the default path's
  output bytes do not move. Found by the preview's sheet-size test.

## [0.8.0] - 2026-10-21

### Added
- **`--flow`, one print per document (W2).** Chromium paginates the whole body
  once with injected paged-media rules (headings keep with their text,
  `orphans`/`widows` 2, `break-inside: avoid` on figures/tables/pre/blockquotes);
  `scale` stays 1 because the layout flows instead of shrinking. Opt-in:
  section mode remains the default and existing output bytes do not move —
  including the input digest (flow options hash only when flow is on).
  Measured on the Kitch documents (fill read from the produced PDF in BOTH
  modes, bytes/wall included; see
  [docs/BENCHMARKS.md](docs/BENCHMARKS.md)): 03-subscription-plans prints 10
  sheets at 64% as 8 sheets at 81% (424 KB → 132 KB, 6.6s → 2.2s); pot-counter
  collapses 4 sparse sheets into 2 real ones. The deterministic tail is shared
  between the producers in `finalize.js` (fixed Producer/dates, input-hash
  `/ID`, `tympan:<hash>` keyword), so byte-identity holds in both modes.
- **`--layout auto` — the chooser from the plan.** Every section is measured
  first (the numbers `printSection` starts from); flow is picked only when
  one-section-per-page would waste more sheet area than `targetFill` allows or
  a section starts shrinking below 0.95. The result carries the pick AND the
  arithmetic (`layoutChoice`); deck keeps running where it is already right
  (pot-counter measures full sheets).
- **Local sibling images survive the request gate (W1 finding).** The gate
  blocks `file://` reads by design, which blanked `<img src="logo.png">`. Node
  reads the file and inlines it as a data URI before detection — nothing is
  unblocked, and an asset that does not exist stays broken and reported.
  Bounds: image extensions only, 8 MB cap, regular files only.
- **`--toc` — a generated Contents page with real sheet numbers.** Section
  mode settles the numbers by arithmetic (every section prints as exactly one
  sheet); flow mode maps every section to the sheet its heading lands on via
  the PDF's own text layer and converges the numbering when the TOC's own
  block shifts it (bounded at 3 passes, stability reported).
- **Real outline destinations in flow mode.** `--outline` used to be
  rejected in flow mode because nothing could map a section to a page; the
  text-layer mapping writes bookmarks that point where the reader really
  lands (monotone search, forward-falling fallback, ids ignored so they can
  never match the wrong page).
- **`--page-footer <text>` — a running footer via Chrome 131+ margin boxes.**
  Static text (Blink has no string-set), printed by the engine next to the
  `n / total` counter and extractable from the PDF; the book/contract presets
  resolve it from the document `<title>`.
- **`--fill balanced|tight|loose` (flow only).** balanced is native flow;
  tight tries a BOUNDED uniform micro-scale ladder (1, 0.98, 0.97 — the
  plan's floor) and keeps the fewest-pages winner, reported in `fillPolicy`;
  loose extends keep-together to `li, dd, dt` and accepts gaps. Unbounded
  shrink-to-fill remains rejected. `--layout`, `--toc`, `--page-footer` and
  `--preset` join the HTTP API's allowed options.
- **`--preset deck|report|book|invoice|contract`.** Documented bundles (`deck`
  = today's deck behaviour; report = flow + page numbers; book = report + TOC
  + title running footer + book margins; invoice = tightened side margins in
  the section engine; contract = flow + page numbers + title footer).
  Explicit flags win over every preset default, in the CLI and the API.
- **Fill baselines are first-class in `tympan test`.** A baseline records each
  page's fill (measured from the produced PDF, not the DOM) in
  `<goldenDir>/<input>/fills.json`; a page dropping below its floor fails
  (`FILL_TOLERANCE` 5% relative). Existing baselines adopt theirs on first
  compare instead of failing out of the box.

### Changed
- **Merge dedup, measured honestly.** Per-section prints DO duplicate
  resources; a content-hash collapse of byte-identical streams
  (`dedupeIdenticalStreams` in `finalize.js`, applied to both modes) removes
  56 objects / 6 KB on the measured deck. The full 28→5 font-program collapse
  the plan promised CANNOT be done at the merge: subsets of the same face per
  section print have distinct glyph sets, so name-level merging would corrupt
  extraction — the byte win the plan measured (2.9x) is what `--flow`'s
  single print achieves (3.2x measured).

## [0.7.0] - 2026-10-15

### Added
- **Batch input: several documents, one warm browser.** `tympan a.html b.html`
  (or `tympan "docs/*.html" -o dist/`) converts every input through a single
  Chromium launch instead of one launch per file. Each document reports its own
  ok/error, a failure does not abandon the rest of the batch, and the exit code
  is non-zero when any input failed. Library: `convertMany(inputs, { perInput })`;
  report: `buildBatchJsonReport` (`{ ok, count, failed, results[] }`, each entry
  the same shape as the single-document `--json`).
- **Quoted glob patterns.** `tympan "docs/**/*.html"` expands in-CLI (`*`, `?`,
  `[...]`, `**`) — Windows shells and quoted arguments pass patterns through
  unexpanded, so `tympan "docs/*.html"` used to look for a file literally named
  `*.html`. Dependency-free matcher ([src/glob.js](src/glob.js)), sorted output so
  batch order never depends on `readdir()`, duplicates collapsed, and a pattern
  that matches nothing is an **error** rather than a silent skip.
- **stdin (`-`) and stdout (`-o -`).** `cat brief.html | tympan - -o brief.pdf`
  reads the document from stdin (materialized in the working directory, so
  relative images and stylesheets resolve exactly as they would for a file in the
  shell's directory); `tympan brief.html -o - > brief.pdf` streams the PDF to
  stdout without writing anything behind the user. `--json` and `-o -` refuse to
  share stdout, and `--email` has no file name to hang `-email.pdf` off of.
- **`tympan test` — pixel-golden regression.** Converts each input, turns every
  rendered page into a 96px-wide RGB fingerprint and compares it with a recorded
  baseline in `.tympan/golden/` (a viewable PNG per page): `--update` records,
  `--tolerance` sets how much difference is still "the same page" (default 2% of
  cells), `-o <dir>` keeps the generated PDFs so a diff can be reviewed.
  Catches what text extraction cannot — a dropped background, a collapsed grid, a
  figure that stopped rendering. A shrunken document fails (`stale baseline`), and
  a geometry change is reported as such instead of being squashed to fit.
  Rasterization runs pdfjs (already a dependency) inside Chromium: no new package,
  no HTTP server, no port to clean up.
- `--flag=value`, `--` to end flag parsing, and unknown options now fail loudly
  instead of being ignored.

### Fixed
- **`--allow-net <host>` no longer swallows the input.** Its value was left
  unconsumed, so `tympan --allow-net 127.0.0.1 deck.html` tried to convert
  `127.0.0.1` and silently ignored the real file.
- **URL inputs survive the CLI's file check.** A URL was resolved as a path
  (`.../http:/host/doc.html`) and rejected as "input not found" before the
  pipeline ever saw it: the v0.6 URL input worked from the library only. A
  URL-shaped argument is now also never glob-expanded (a query string's `?`
  would have read as a wildcard).
- **stdin's default output is `stdin.pdf`**, not a name borrowed from the
  scratch file the user never typed.
- A `file://` argument now says the scheme is unsupported and to pass a path,
  instead of reporting a missing file.

### Changed
- `bin/tympan.js` is an orchestration script again: flag/value parsing moved to
  [src/argv.js](src/argv.js) and pattern expansion to [src/glob.js](src/glob.js),
  both pure and unit-tested. `--json` reports (and a `-o -` PDF) are written with
  a flushed stdout, so `process.exit()` can no longer truncate a piped write.

## [0.6.0] - 2026-09-29

### Added
- **`--wait-for <selector>`** (library: `waitFor`, `waitTimeout`): wait for a
  CSS selector the document author controls before printing — charts drawn
  by JS, lazily mounted sections. Runs after the fonts and image waits;
  timeout surfaces a clear error so CI fails loudly. Pinned by a mount test
  (content rendered 600ms after load must appear in the PDF) and a
  timeout test.
- **`--json`** (CLI): a stable machine-readable report on stdout — detection
  strategy/sections/prelude, output paths, verification per output, blocked
  request count, `background`, `contentMaxWidth`. Progress stays on stderr;
  the report is the only stdout content. Serializer is a pure function
  ([src/report.js](src/report.js)), unit-tested.
- **`tympan doctor [--json]`**: environment and engine check — Node version,
  exact playwright pin vs installed version, Chromium discovery
  (`TYMPAN_CHROMIUM`), ffmpeg (informational). Non-zero exit when a required
  check fails, so setup scripts and CI can gate on it.
- **URL input**: `convert('https://example.com/report.html')` and
  `tympan https://…` now work end to end (output name derived from the URL
  path; the URL participates in the determinism hash). Completes the spec's
  "file, URL, stdin, glob" input story one step further.
- file:// leak E2E: a converted page (top-level http **or** file) can never
  leak local file content into the PDF. Documents the layering honestly:
  Chromium pre-blocks page-initiated `file://` subresources before userland
  route handlers run; the gate's `file://` branch (unit-pinned) is
  defense-in-depth, while the gate's network blocking is proven live.

## [0.5.0] - 2026-09-29

### Changed
- **Portrait is the default orientation** (A4 portrait, 595×842pt). Web
  documents are written top-down; portrait is the sheet they mean. Landscape
  stays one flag away for slide decks: `--orientation landscape` (or the UI
  toggle). This is the visible flip of the release — re-run old commands and
  expect tall pages.
- **The output looks like your document.** Fidelity fixes driven by a real
  dark-themed creative brief that converted to a washed-out landscape PDF:
  - The source's **page background** (computed `html`/`body` color, or its
    gradient) is measured and carried into the clean template, and each final
    page is painted with the solid base color under the content — margins
    included. `--background <css>` (library: `background`) overrides.
  - **Pre-section content becomes page 1.** Hero/cover markup before the first
    detected section (and the trailing footer band on the last page) is now
    part of the output; previously the hero was silently dropped. Detection
    distinguishes content from scroll chrome (nav bars, banners) by geometry.
  - The **load viewport comes from the source's own content width** (clamped
    700–1100px) instead of a hardcoded landscape width, so `clamp()` headings
    and grid columns reflow the way the author saw them.
  - Runtime-injected **body-level `<style>` tags** now survive section
    extraction (only the first head style was carried before).
  - Print scale now fits the **width** too: sections wider than the text area
    shrink instead of being silently right-clipped.
- **Deterministic output, proven:** identical input + options produce
  **byte-identical PDFs** under the pinned engine. Fixed metadata epoch,
  input-derived trailer `/ID`, and a `tympan:<hash>` Keywords entry over the
  source bytes and output-affecting options. Verified by a twice-convert
  sha256 test on fixtures and on a real 8-page document.
- **Secure by default** (the spec's second wedge): untrusted documents cannot
  read local files (non-top-level `file://` requests are blocked) or reach
  private/link-local networks — including cloud-metadata endpoints
  (169.254.169.254, fd00:ec2::254). Every block is counted and reported
  (`blockedRequests` in the result, `blocked` progress events). Escapes are
  explicit: `--offline` blocks all network, `--allow-net <host>` permits
  named hosts (repeatable, wins over the blocklist).
- **PDF Producer is now `tympan <version>`** — pdf-lib's save-time overwrite
  is bypassed (`updateMetadata: false`), so the trailer no longer credits the
  wrong tool. Author/Subject/Creator metadata wired through CLI
  (`--author/--subject/--creator`) and library.
- `git rm`'d the committed 190 KB base64 image fixture: photo-like fixtures
  are generated at test time into gitignored `test/out/`
  ([scripts/gen-image-fixture.mjs](scripts/gen-image-fixture.mjs)) — the
  committed pattern also could not discriminate the email-variant shrink.

### Fixed
- **The email pass no longer clobbers the master.** The per-pass workfile was
  renamed to a constant in the determinism pass, so with `email: true` the
  second pass overwrote the first and both outputs were the email variant
  (the email-size "tie" in tests was this bug wearing a trenchcoat).
- Real-deck acceptance page-count expectation now accounts for the prelude
  page.

### Added
- Demo GIF of the live UI flow ([archived copy](docs/archive/tympan-assets/demo.gif)); social
  card and UI shot re-shot under the v0.5 fidelity story.
- CLI: `--background`, `--offline`, `--allow-net`, `--subject`, `--creator`;
  UI: orientation + background controls. Library docs updated in
  [types/index.d.ts](types/index.d.ts).
- Fidelity/determinism/security regression suite
  ([test/fidelity.test.mjs](test/fidelity.test.mjs)) on a dark-portrait
  structural fixture ([test/fixtures/brief-dark.html](test/fixtures/brief-dark.html)).

### Removed
- The old landscape default (see above) — the one intentional breaking
  change; everything else is additive.

## [0.4.2] - 2026-09-29

### Changed
- **Publishing is now fully token-free.** The repository carries no npm
  secret at all: the release workflow authenticates via npm trusted
  publishing (OIDC from GitHub Actions; the package's Trusted Publisher
  entry names this repo and `release.yml`, and the workflow carries
  `id-token: write`). Provenance is signed automatically. The temporary
  `NPM_TOKEN` fallback from 0.4.1 is gone — from the workflow env and
  from the repository secrets — so if authentication ever breaks, the
  publish fails loudly instead of silently skipping.

## [0.4.1] - 2026-09-29

### Changed
- **The package is now unscoped: `npm install tympan`.** The name `tympan`
  was always the spec's first choice (SPEC §9) and free on the registry;
  the `@blvckpanda/` scope was purely defensive after npm's typosquat
  filter rejected the earlier working name at publish time. Scoped names
  skip that filter, so the scope existed to get *a* name out — with the
  final name verified free, the package ships as plain **`tympan`**. The
  scoped package `@blvckpanda/tympan@0.4.0` remains published as a stable
  alias; it will be deprecated once the unscoped line is proven.
- The release workflow's publish step is no longer skipped when
  `NPM_TOKEN` is absent (the `if:` guard removed): under npm trusted
  publishing the workflow authenticates via OIDC and needs no npm token
  secret at all. `NPM_TOKEN` remains set only as a fallback while the
  trusted publisher is re-pointed at the unscoped package; it is deleted
  in 0.4.2.

## [0.4.0] - 2026-09-29

### Changed
- **Renamed the project to tympan** — the padded sheet on a printing press
  that presses the paper against the type (SPEC §9). The package publishes
  as **`@blvckpanda/tympan`** (scoped names skip npm's typosquat similarity
  filter entirely — the lesson from the `aipdf` → `jspdf` rejection); the
  installed commands are `tympan` and `tympan-ui`; the repo is
  github.com/Blvckpanda/Tympan. The Chromium override environment variable
  is now `TYMPAN_CHROMIUM`; the acceptance runner's are `TYMPAN_REAL_DECK`
  / `TYMPAN_REAL_PROBE`.
- **Adopted the product spec as [SPEC.md](SPEC.md)** — verbatim, plus an
  "Adoption decisions" section recording every deviation and why:
  blocklist-over-allowlist security defaults, the exact-pinned Playwright
  engine contract, JavaScript through v1, the honest byte-determinism
  claim, and section-per-page as the default strategy. README positioning
  now leads with the spec's wedge: deterministic, secure, fast.
- The `playwright` dependency is exact-pinned (`1.63.0`, no caret): a
  floating engine is a rendering change in disguise.

### Fixed
- **Text probes no longer fail on extraction whitespace.** pdfjs joins text
  items with unstable gaps ("solo   developer"), so any multi-word `--probe`
  could miss text that is visibly on the last page. Probes are now
  case-insensitive and whitespace-flexible: every space in the probe matches
  any whitespace run in the extracted text. String probes also match
  *literally* now (metacharacters escaped) — they are text to find, not
  patterns to compile; pass an explicit RegExp for regex semantics.

### Added
- **Regression test for the shrink-to-fit spill fix.** A tall-text fixture
  with a late-applying webfont (injected after `fonts.ready` and the
  height measurement, but before the print — the exact race that produced
  sliver second pages before v0.3.3) must still convert to exactly one
  page per section: boundary-height and oversized variants, plus an
  end-to-end three-section run. Pins the closed print→count→shrink loop so
  this bug class cannot return silently.

## [0.2.0] - 2026-09-28

### Fixed
- **Hyperlinks now survive the merge.** The pipeline previously embedded each
  printed page as an XObject (pdf-lib `embedPage`), which silently dropped all
  link annotations; pages are now copied directly (`copyPages`) and rescaled,
  keeping every link clickable. Covered by an annotation-asserting test.

### Added
- `outline` option / `--outline` flag: PDF bookmarks panel with one entry per
  section (titles from each section's first heading or data/aria labels).
- Metadata options `title` / `author` / `subject` (CLI: `--title`, `--author`);
  title defaults to the source document's `<title>`.
- Per-section titles flow through detection for outline naming.

### Known limitation
- The Producer field remains pdf-lib's (its `save()` hardcodes it); other
  metadata fields persist normally.

## [0.3.3] - 2026-09-29

### Changed
- ** Renamed the project to platen** (the press plate that meets the paper).
  npm's typosquat protection rejected the unscoped `aipdf` at publish time
  (too similar to `jspdf`), so the package ships as **`@blvckpanda/platen`**;
  the installed command is `platen` (`platen-ui` for the preview UI), and the
  repo lives at github.com/Blvckpanda/Platen. The Chromium override environment
  variable is now `PLATEN_CHROMIUM`; the acceptance runner's are
  `PLATEN_REAL_DECK` / `PLATEN_REAL_PROBE`.

### Fixed
- **Shrink-to-fit now actually holds its one page.** Open-loop scaling measured
  the section once and printed at the exact boundary scale; late font swaps
  (e.g. webfonts applied after measurement) and Chromium's print rounding
  spilled moderately-tall sections onto a sliver second page. Printing is now
  verified per section and the scale shrinks 10% per retry until the section
  fits — the one-page-per-section guarantee is enforced by the output, not the
  estimate.

### Added
- First npm publication: `npm install @blvckpanda/platen` / `npx @blvckpanda/platen` now installs from
  the registry. `package.json` gains `repository`, `homepage`, and `bugs`
  pointing at the GitHub repo (required for npm provenance).
- README: Release workflow badge, npm version + license badges, and a
  Screenshots section (social card, `platen ui` in action).
- `smoke:real` accepts any deck via `PLATEN_REAL_DECK` / `PLATEN_REAL_PROBE`.

## [0.3.1] - 2026-09-28

### Changed
- The real-deck acceptance runner (`npm run smoke:real`) is fully decoupled
  from any specific project: the deck path and probe text come from
  environment variables instead of hardcoded paths.

## [0.3.0] - 2026-09-28

### Added
- `--probe <text>` CLI flag: text that must appear on the last page (hit exits
  0, miss exits 1, missing value exits 2).
- `platen ui` (`bin/platen-ui.js`, `npm run ui`): zero-dependency local preview
  server — paste HTML or watch a file, per-section progress over SSE, result in
  the browser's native PDF viewer, live reload on save.
- Image-heavy email-variant test that runs on Linux CI (deterministic
  three-image 2000x1200 fixture, regenerable via
  `scripts/gen-image-fixture.mjs`).
- Release automation: `.github/workflows/release.yml` publishes on `v*` tags
  with provenance and attaches the tarball to a GitHub Release; the publish
  step skips cleanly while the `NPM_TOKEN` secret is unset.
- Launch assets: 1280x640 social card, animated before/after GIF, SHOW_HN
  draft; README upgraded with CI badge, quickstart, and an honest Limitations
  section.
- `PUBLISHING.md` and `CONTRIBUTING.md`.

## Historical (kept verbatim) — the original launch staircase

The working list as it stood before the first public release line, never dated
as releases shipped. Every item below landed in the versions that followed
(the library API, the section-detection ladder, the clean-document pipeline,
the email variant, self-verification, release automation, the launch assets
are all in the shipped package), so this is history, not open work. The
entries are unchanged.

### Added
- `convert(input, options)` library API and `platen` CLI (in progress).
- Generic section detection: explicit selector → `section.page-section` →
  `[data-page]` / `[data-slide]` → `<section>`/`<article>` children of the main
  container → whole-document fallback, with a reported strategy + confidence.
- Clean-document cloning pipeline that defeats runtime-injected print CSS
  (`break-before/after: page`, `100vh` clamps, `@page` caps).
- Guaranteed one-section-per-page output with automatic shrink-to-fit scaling
  and centered vector merging (selectable text preserved).
- Email-optimized variant: in-DOM image downscaling (canvas JPEG) followed by
  section re-extraction, so the smaller variant actually embeds the smaller
  images.
- Self-verification: page count vs section count, zero spill pages, and
  arbitrary text probes on the last page.
