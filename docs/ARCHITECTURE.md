# Architecture

This page maps the system as implemented in **Colophon 0.10.0**. Source files
are the source of truth; this document explains their responsibilities and the
invariants that bind them.

## 1. System shape

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ Interfaces                                                              │
│  bin/colophon.js (CLI) · src/index.js (library) · src/serve.js (HTTP)   │
│  src/preview.js (local preview) · src/ui/server.js (local UI)           │
└─────────────────────────────────┬───────────────────────────────────────┘
                                  │ options, inputs
                                  ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ Orchestration — src/pipeline.js                                          │
│  presets → profiles → layout choice → per-engine work → finalization     │
│  → verification → page budget → result                                   │
└───────┬─────────────────┬─────────────────┬─────────────────┬───────────┘
        │                 │                 │                 │
        ▼                 ▼                 ▼                 ▼
  Clean document    Section engine    Flow engine       Instruments
  template.js       pipeline.js       flow.js           lint.js · a11y.js
  detect.js         shrink loop       auto.js           bytes.js · minify.js
  assets.js         email.js          toc.js            golden.js · stamp.js
  security.js                         presets.js         split.js
                                      profiles.js
        │                 │                 │                 │
        └─────────────────┴────────┬────────┴─────────────────┘
                                   ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ PDF finishing & standards — finalize.js · tagged.js · pdf2.js · validator │
│  fixed metadata · content /ID · keyword · Producer · outline             │
│  PDF/UA-1 and PDF/A-2b tails · PDF 2.0 pack + fail-closed validator gate │
└─────────────────────────────────┬───────────────────────────────────────┘
                                  ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ Proof — src/receipt.js                                                   │
│  buildReceipt() → JSON · buildProofSheetPdf() → separate one-page PDF    │
└─────────────────────────────────────────────────────────────────────────┘
```

## 2. Module ownership

| Path | Owns | Never does |
|---|---|---|
| `src/brand.js` | Product name, package/version, Producer, receipt schema version, env compatibility | Any I/O beyond reading `package.json` |
| `src/profiles.js` | Contract profile table and merge logic | Touch layout or standards code |
| `src/presets.js` | Document-furniture preset table and merge logic | Add standards flags |
| `src/pipeline.js` | `convert()`, `convertMany()`, geometry, section engine, flow dispatch, output routing, page-budget hookup | In-page DOM logic outside serialized helpers |
| `src/template.js` | Clean-document builder, background/width measurement, width clamps, viewport-sized-block rewrite | Node-scope access |
| `src/detect.js` | Section-detection ladder and prelude capture (in-page functions) | Node-scope access |
| `src/flow.js` | Flow print document, print call, PDF analysis, flow verification, page mapping, flow outline | Pretend keep-together is measurable |
| `src/auto.js` | Pure layout picker arithmetic | Launch a browser |
| `src/email.js` | Image downscale and footer merge | Flow mode |
| `src/security.js` | Request gate decisions and Playwright routing | Decide policy from client input in serve |
| `src/assets.js` | Inline allowed local sibling images as data URIs | Unblock `file://` resources |
| `src/browser.js` | Chromium discovery (`COLOPHON_CHROMIUM` / legacy / Playwright cache) and launch options | Download browsers |
| `src/tagged.js` | XMP builder, tagged output inspection, PDF/A-2b tail, PDF/UA-1 identifier, PDF 2.0 XMP selection | Decide whether an artifact passes an external validator |
| `src/pdf2.js` | PDF 2.0 pack: source feature collection (in-page), attachment/embedded-file rules, structure namespace/Document root, FENote notes, MathML Associated Files, structure destinations, structural preflight | Trust a validator verdict or mutate layout |
| `src/print.js` | Print profile (PDF/X-4/X-6): option validation, ICC header validation, GTS_PDFX output intent, PDF/X XMP, bleed/trim/crop boxes, DeviceCMYK crop marks, spot-color Separation rewrite, prepress imposition (fixed N-up grids, saddle-stitch booklets, gutter, pagination/signature math, placement plan), structural preflight | Claim PDF/X compliance without the preflight/validator gate |
| `src/einvoice.js` | E-invoice profile (Factur-X/ZUGFeRD): CII XML validation and conformance inference, PDF/A-3b + Factur-X extension-schema XMP, embedded Alternative XML tail, structural preflight | Trust unvalidated XML or skip the external gates |
| `src/invoice.js` | Factur-X CII XML authoring from JSON or HTML invoice data at `MINIMUM`/`EN 16931`: data-attribute/table parsing, required seller/buyer/line/tax/total validation, deterministic totals/VAT arithmetic, XML escaping/rendering | Launch a browser, skip validation, or emit XML outside the two supported levels |
| `src/validator.js` | Fail-closed external validator gates: veraPDF runner (version check, per-flavour validation, exact XML findings), Mustangproject Factur-X runner/parser, optional external PDF/X validator, availability probes | Claim compliance without a validator pass |
| `src/finalize.js` | Deterministic metadata, content `/ID`, outline writer, stream dedupe, final save | Depend on wall-clock time |
| `src/verify.js` | Probe matcher, output verification, page-budget enforcement | Mutate documents |
| `src/fit.js` | Pure page-budget fit planning: bounded shrink ladder, reflow candidate, alternate template/slot validation, selection, overflow reasons | Render or launch a browser |
| `src/metrics.js` | Per-page fill/shrink judgment and quality rollup | Judge flow pages with section rules |
| `src/lint.js` | Source audit, rule evaluation, reports, exit code | Rasterize |
| `src/a11y.js` | Source accessibility audit and findings | Certify WCAG conformance |
| `src/bytes.js` | Produced-PDF byte buckets and report | Decompress payloads |
| `src/minify.js` | Deterministic PDF rewrite pass | Touch page content or text |
| `src/stamp.js` | Deterministic watermark pass | Silently skip a page |
| `src/split.js` | Per-sheet artifacts from the finished master | Re-render pages |
| `src/golden.js` | Page fingerprints, baseline compare, raster harness, diff images | Need a server or port |
| `src/inspector.js` | Page-layout inspector model and trace: in-page element/box collection, page/margin boxes, break decisions, source-to-page mapping, overflow/clipping overlays, predicted tags/reading order, linked findings | Measure differently from the printer or add a layout engine |
| `src/preview.js` | Sheet preview HTML, page inspector UI, and local measurement server (sheets and `/trace`) | Promise the initial shrink estimate is final |
| `src/ui/server.js` | Token-gated local UI: single convert + inspector/trace, batch conversion screen and routes, conversion history screen and routes, saved templates and template editor screens and routes, SSE stream | Listen on non-loopback addresses |
| `src/ui/batch.js` | Local UI batch jobs: request validation via the records parsers, queued per-record `convertMany()` on `createJobQueue()`, per-record receipts, stored ZIP downloads with deterministic artifact manifests | Add a layout engine or expose server paths in snapshots |
| `src/serve.js` | HTTP API, per-tenant jobs, queue, TTL, auth, metering, durable state wiring, contract/PDF 2.0 job options with server-owned validator paths | Accept server paths or client validator commands |
| `src/serve-state.js` | Durable key store, job journal, meter (atomic JSON files) | Provide multi-machine coordination |
| `src/toc.js` | Deterministic Contents HTML/CSS and page estimate | Decide page numbers itself |
| `src/receipt.js` | Receipt construction, receipt JSON write, proof-sheet PDF, proof write | Modify the master PDF |
| `src/bundle.js` | Capture bundles: snapshot/network capture glue, format v1, integrity hash, engine-pin check, offline replay verification | Trust an unvalidated bundle or hit the network during replay |
| `src/records.js` | Variable-data batch conversion: CSV/JSON parsing and validation, `{{field}}` HTML-escaped substitution, record cap, deterministic per-record output naming, per-record receipts/proofs, machine summary | Launch a browser before validating data or let data choose output paths |
| `src/acid-corpus.js` | Public versioned Paged Media Acid Test corpus: deterministic case definitions/checks, manifest/hash, corpus emission, embedded OFL font data | Fetch network resources or pretend a pinned-engine gap passes |
| `src/acid.js` | Acid Test runner and scorecard: one-warm-browser per-engine/profile runs, pinned environment, honest pass/fail/skip reasons, JSON/Markdown scorecards, exit policy | Hide known gaps, invent measurements, or bypass `convert()` |
| `src/doctor.js` | Environment checks (Node, pin, install, Chromium, ffmpeg) | Convert documents |
| `src/report.js` | Stable `--json` report serialization | Derive facts not present in the result |
| `src/argv.js` | Pure flag parsing | Perform I/O |
| `src/glob.js` | Glob expansion and URL-shaped input handling | Resolve URLs as filesystem paths |
| `bin/colophon.js` | CLI orchestration, usage, exit codes, side-artifact writing | Contain pipeline behavior |
| `bin/colophon-ui.js` | `colophon-ui` entry point | Host conversion instead of the local server |

## 3. Conversion pipeline

### 3.1 Options settling

In `convert(inputPath, raw)`:

1. If `raw.preset` is set, `applyPreset()` folds preset defaults under explicit
   options.
2. `applyProfile(options.profile, options)` folds the contract defaults under
   explicit options. Explicit values win because the merge is a nullish chain.
3. Print and e-invoice validation runs before any browser launch: option/XML/
   ICC/spot-color validation and claim conflicts (`print` vs `pdfa`/`tagged`/
   `attachments`/`einvoice`; `einvoice` vs `pdfa`/`tagged`/`attachments`) throw,
   and both profiles require flow. `invoiceData` is validated and converted to
   CII XML by `src/invoice.js` before the einvoice contract is checked.
4. Existing validations run: PDF 1.7 `pdfa` + `tagged` refusal, PDF 2.0
   claim conflicts (`pdfa4`/`tagged2` composition, attachment rules, explicit
   `4f` conformance), output directory existence, empty watermark refusal.
5. Output paths are resolved. The CLI's own directory/stdout routing sits above
   this in `bin/colophon.js`.

### 3.2 Load and extract

`loadAndExtract()` opens one page at the computed load width and URL/file:
- arms the request gate (`armRequestPolicy`);
- navigates with `networkidle` and a timeout;
- waits for `document.fonts.ready` and every image to be `complete`;
- waits for `--wait-for` if set;
- inlines allowed local sibling images as data URIs, then re-settles if any
  were inlined;
- measures background and content width;
- evaluates the serialized clean-template builder and section detector;
- captures the prelude, footer band, `<title>`, source `lang`, and source
  audit;
- runs the accessibility audit only when requested (`--a11y`);
- closes the page.

### 3.3 Layout branching

- **Flow** (`useFlow`): build a flow document with page numbers/footer/header/fill CSS
  (header and footer `{title}` placeholders are resolved in Node, `{page}`/`{pages}`
  become print-engine counters, and the optional skip-first rule suppresses the header),
  print it once (or try the bounded tight candidates 1, 0.98, 0.97; with
  `maxPages`, run the bounded fit plan: baseline → readable shrink ladder down
  to 0.9 → optional alternate template), analyze the resulting PDF pages,
  optionally run TOC convergence passes (bounded at three), map outline targets
  from the PDF text layer, finalize in place (including the PDF 2.0 standards
  tail when requested), run finishing passes, verify with `verifyFlow()`, and
  apply any page budget (`result.fitPlan` records strategy, scale, attempts,
  and overflow reasons). For `pdfa4`/`tagged2`, the finished artifact is then
  checked by the structural preflight, destinations patch, and the external
  validator gate; the result records `standardsValidation` and verification
  fails if the gate fails.
- **Section**: print the master (and optional email variant) through the clean
  template, one print per section with shrink-to-fit until the invariant holds,
  merge centered with pdf-lib, apply the deterministic tail, optional stamp /
  minify / split, verify with `verifyOutputs()`, and apply any page budget. A
  budget below the section count triggers the reflow candidate into flow layout
  (unless `email` is set, in which case the fit plan records the skipped
  reflow). `src/fit.js` owns the candidate arithmetic and overflow reasons.

`layout: auto` measures all sections before branch selection and records its
decision in `layoutChoice`; the chosen branch is still section or flow.

### 3.4 Result

Both branches return a rich result: `master`, optional `email`, detection,
geometry, background, blocked requests, `contentHash`, `profile`, `layout`,
`layoutChoice`, per-page quality records, `quality`, `audit`, verification
(including `pageBudget` when set), `fitPlan` when `maxPages` was set,
`pdfa4`/`tagged2` when those claims ran, `standardsValidation` when the PDF 2.0
validator gate ran, `inspector` when `inspector: true` (section layout), and
the pass-specific records (`toc`, `outline`, `fillPolicy`, `minify`, `stamp`,
`split`, `tagged`, `pdfa`).

`buildJsonReport()` serializes a stable subset for `--json`.

## 4. The deterministic tail

`src/finalize.js` is the single place every finished PDF becomes deterministic:

- `FIXED_DATE` — `2000-01-01T00:00:00Z` for Info and XMP dates.
- `PRODUCER` — from `src/brand.js` (`colophon <version>`).
- `/ID` — SHA-256 over `colophon-id\0` plus the content hash.
- keyword — `colophon:<contentHash>` when a content hash exists.
- metadata field order is load-bearing: changing it changes output bytes.
- `updateMetadata: false` stops pdf-lib from re-stamping wall-clock dates.

`hashInput()` hashes source bytes (or the URL string for remote inputs) plus
output-affecting options. Exact scope and caveats are in
[DETERMINISM.md](DETERMINISM.md).

## 5. Standards tails

`applyStandardsTail()` in `src/tagged.js` runs on flow output only:

- `tagged`: `/ViewerPreferences /DisplayDocTitle`, `/Lang` from the printed
  document (deleting the engine fallback when absent), deterministic XMP with
  the PDF/UA-1 identifier and link alternate descriptions.
- `pdfa`: `GTS_PDFA1` OutputIntent bound to `assets/icc/sRGB-v2-micro.icc`
  (456 bytes, CC0, vendored verbatim), and pdfaid XMP. One packet carries one
  PDF 1.7 claim; `tagged` and `pdfa` are refused together.
- `pdfa4`/`tagged2`: the PDF 2.0 pack. `tagged.js` writes the deterministic
  XMP identification (including pdfaid:conformance `E` for 4e); `pdf2.js`
  attaches files with the F/UF/AFRelationship/EF/Params rules, embeds MathML
  Associated Files, normalises the structure tree to one Document root in
  `http://iso.org/pdf2/ssn` with `FENote` notes, adds `/SD` structure
  destinations to internal links, OpenAction and outline items, and for 4e
  embeds source `data-engineering-model` `.u3d`/`.prc` references (resolved by
  `pipeline.js` against the local source directory, or from captured snapshot
  data on replay) as `/Subtype /3D` annotations with a `/Type /3D` stream,
  `/3DD`, Print flag, appearance Form XObject and `/AF` FileSpec carrying
  `/AFRelationship /Source`. For 4e it inspects engineering content (3D stream
  U3D/PRC subtypes, Annex B annotation types, 3D annotation `/3DD` and `/AF`
  Source, valid Associated File relationships). `finalize.js` rewrites the
  header to `%PDF-2.0` and runs the structural preflight; `validator.js` runs
  veraPDF flavours `4`/`4f`/`4e`/`ua2` fail-closed and the pipeline records
  name/version/findings in `result.standardsValidation`. Combined
  `pdfa4`/`pdfa4e` + `tagged2` requires both validator runs to pass.
- `print`: `src/print.js` writes the deterministic PDF/X XMP
  (`pdfxid:GTS_PDFXVersion`, `pdf:Trapped`, title), the `GTS_PDFX` output
  intent with the embedded ICC profile, expanded MediaBox with TrimBox/BleedBox/
  CropBox, background-matched RGB bleed fill, DeviceCMYK crop marks, and
  optional Separation spot-color resources/content rewrites. Optional prepress
  imposition (`impose`/`gutter`) runs first: `planImposition()` computes the
  fixed N-up or saddle-stitch sheet math and page order; source pages become
  Form XObjects drawn 1:1 on press sheets; per-placement crop ticks, coherent
  sheet boxes, plan validation in preflight, and `result.print.imposition` /
  receipt record follow. `finalize.js`
  writes `%PDF-1.6` (X-4, ISO 15930-7) or `%PDF-2.0` (X-6) and records the
  structural preflight; the pipeline runs an optional external PDF/X validator
  fail-closed and records both in
  `result.standardsValidation` (`preflightOnly` when no external validator ran).
- `einvoice`: `src/einvoice.js` embeds the CII XML via `addEmbeddedFile`
  (`/AFRelationship /Alternative`, `.xml` name), writes PDF/A-3b + Factur-X
  extension-schema XMP and the sRGB `GTS_PDFA1` intent, and runs its structural
  preflight. `src/invoice.js` can author that CII XML from JSON or HTML invoice
  data at `MINIMUM` or `EN 16931` (seller/buyer/line/tax/total validation,
  deterministic totals/VAT arithmetic); the inferred conformance and guideline
  are recorded in the result and receipt. The pipeline also runs veraPDF flavour
  `3b` and Mustangproject Factur-X validation, both mandatory and fail-closed,
  recording the Factur-X result in `standardsValidation.additionalValidators`.

`src/serve.js` accepts contract profiles, PDF 2.0 claims, attachments, and the
einvoice inputs in job options (validated before queueing, with the fail-closed
standards gates run on the server). Validator paths are server-owned:
`validatorPath` / `facturxValidatorPath` / `pdfxValidatorPath` supplied by a
client are rejected 400, while `createServeServer` and `colophon serve`
configure the commands. Job reports carry the applied standards tails and the
validator claim/verdict record, including on failed-gate jobs. `fit` is not
exposed, and `maxPages` gets the bounded shrink/reflow fit plan.

## 6. Receipts, proof sheets, capture bundles

`src/receipt.js` is intentionally separate from the pipeline:

- `buildReceipt(result, meta)` reads the finished master, hashes it, summarizes
  the existing result/verification/quality/audit/a11y fields (including the
  fit plan when a budget was set, and the PDF 2.0 validator record when the
  gate ran) into checks and
  warnings, and returns a deterministic object with a content-derived
  `receiptId`. Section verification output paths are normalized to basenames.
- `writeReceipt()` writes JSON and creates parent directories.
- `buildProofSheetPdf(receipt)` draws a single A4 page with pdf-lib standard
  fonts and fixed metadata. It never touches the master.
- `writeProofSheet()` writes the proof PDF beside the artifact.

`src/bundle.js` implements the capture/replay pair on top of `convert()`:

- `bundle(input, options)` runs a normal conversion with an internal capture
  store attached to every request gate. `src/template.js#captureSnapshotInPage`
  captures the final DOM (scripts and meta-refresh removed, local images already
  inlined, resolved `<base>` inserted). `src/security.js` records each allowed
  HTTP(S) GET response once (sanitized headers + base64 body; navigation redirects
  kept as individual responses, subresource redirects followed) and serves it from the record for
  the rest of the run. The resulting snapshot, response map, normalized options,
  content hash, engine pins, and expected PDF/receipt identity are written as
  one JSON file; the bundle is tamper-evident via `bundleHash`.
- `replay(bundlePath, options)` validates the format + integrity hash, checks
  Colophon/Playwright versions before rendering and Chromium's
  `browser.version()` before printing, writes the snapshot to a temp file, and
  runs `convert()` with `_replay` (map-only request serving; misses fail closed
  as `not in bundle`) and `_contentHash` (original hash for `/ID` and keyword).
  It compares actual PDF hash, byte length, page count, and receipt id against
  the bundle, attaches `result.bundle`, and leaves the temp dir removed.

`bin/colophon.js` writes side artifacts in single, batch, bundle, replay, and
stdout branches. Receipts are written even when verification fails. In a batch,
`--receipt` must name a directory and files are named
`<master-basename>.receipt.json`; `--proof` writes `<master>-proof.pdf` beside
each conversion result that produced a master.

## 7. Interfaces

### CLI (`bin/colophon.js`)

Thin orchestration: parse flags, expand inputs, resolve output routing, call
`convert()` or `convertMany()`, write side artifacts, print progress to stderr,
serialize reports to stdout, exit 0/1/2. The legacy `bin/tympan.js` and legacy
UI entry shims simply import the new CLI files.

### Library (`src/index.js`)

Exports conversion, geometry, verification, lint/a11y, bytes, minify, tag,
stamp, split, preview/UI/serve helpers, presets, profiles, brand, receipts, and
golden tools. `types/index.d.ts` declares the public TypeScript surface.

### HTTP (`src/serve.js`)

Per-tenant API keys, a bounded FIFO queue, worker pool, TTL retention, request
size cap, job isolation, and optional durable state in a directory of JSON files
(keys hashed, journal, payloads, meter). The server owns the network policy:
clients send `html` or `url`, never paths; `offline` and `allowNet` are dropped
from client options. Contract profiles, PDF 2.0 claims, attachments, and
server-configured validator paths are accepted; client-supplied validator paths
are refused 400, and job reports retain the standards claim/verdict data even
when the gate fails.

### Preview and local UI

`colophon preview` reuses the printer's measurement path to render one sheet per
detected section, bound to loopback, and serves `/trace` for the current
inspector trace. Its page-layout inspector (`src/inspector.js`) collects source
elements on the same clean-template page the printer measures and transforms
them—never re-laying out—into page and margin boxes, break decisions,
source-to-page mapping, overflow and clipping overlays, a predicted tag /
reading-order view, and lint findings linked to their DOM nodes. The preview
page overlays those boxes on the sheets and can export the trace; `--trace
<file>` writes it to disk on each refresh. `colophon-ui` is a token-gated
localhost page with file watching, conversion, a PDF pane, and the same
inspector model served at `/inspector` and `/trace`. It also hosts a
variable-data **batch screen**: template and optional CSV/JSON drop zones,
profile chips and an optional page budget, a records list with queued /
converting / passed / failed pills, page thumbnails, receipt status, and inline
Open PDF / View receipt / Proof sheet / Retry / Details actions, distinct empty/loading/error states,
and a sticky summary bar with pass/fail/skip counts and a ZIP Download all
containing each ready record's PDF, receipt JSON, and proof sheet PDF with a
PDF-only fallback and failed records omitted, plus a last `manifest.json` listing
template/options, included record metadata, and artifact bytes/SHA-256 hashes.
Each record's Details toggle expands an inline verification/output/receipt/proof
panel mirroring the History detail view without changing the row actions or
narrow two-line layout.
Requests hit token-gated `/batch` routes in `src/ui/server.js`; `src/ui/batch.js`
validates and renders records with the same `src/records.js` parsers, then runs
one record per `createJobQueue()` job through `convertMany()` on one warm
browser (no new layout engine) and writes PDFs, receipts, and proof sheets
only in the session work dir. Completed single conversions and finished batch records are recorded
in the session history and served through token-gated `/history` routes
(`GET /history`, `/history/:id/pdf`, `/history/:id/receipt`,
`/history/:id/proof`, `POST /history/:id/retry`); the History screen lists them
newest first with filters/search, expandable verification summary and output
size, and Open PDF / View receipt / Proof sheet / Retry actions, with no new
layout engine. Deterministic proof sheets are written beside session receipts
and served from batch/history proof routes. Saved templates live in session
memory behind token-gated `/templates` routes (`GET /templates`,
`POST /templates`, `GET /templates/:id`, `PUT /templates/:id`,
`PATCH /templates/:id`, `DELETE /templates/:id`, `GET /templates/export`,
`POST /templates/import`); Save current template captures the batch setup's
HTML, profile, and page budget, the Template editor screen drafts new templates
through `POST /templates` or edits saved ones in place through
`GET`/`PUT /templates/:id` with a monospace HTML editor, live counts, a live
`{{field}}` placeholder scan with occurrence counts and malformed/empty-name
warnings, settings, inline validation, saved status, a Use in batch handoff
through `colophonUi.loadBatchTemplate`, a Revision history panel (last five
previous versions with timestamps and Restore through the same `PUT` route while
keeping the current version), and loading/error states,
Export/Import JSON
round-trip all templates with validation and loud failure reporting, and Use in
batch loads one back into the batch setup through the existing loading hook,
with no new layout engine. The inspector currently
models the section-layout sheet previews; its tag view is the source reading
order with predicted PDF tags, not a second structure-tree writer.

## 8. Invariants and hard rules

1. **In-page functions are self-contained.** Functions passed to
   `page.evaluate` are serialized into the browser: no Node imports, no closure
   over Node values. Playwright `evaluate` takes one serializable argument;
   bundle parameters into an object.
2. **`pathToFileURL()` builds file URLs.** Never hand-concatenate file URLs.
3. **One browser per run, two ownership rules.** `convert()` closes what it
   launched; a caller-supplied `options.browser` outlives the call.
   `convertMany()` launches once and passes the warm browser down.
4. **URL-shaped arguments are never paths.** `isUrlInput()` keeps them out of
   `path.resolve` and glob matching.
5. **Playwright is exact-pinned.** No caret. Engine changes are deliberate
   releases with full gates and a changelog note.
6. **`pdfjs-dist` stays 3.11.174.** Newer builds throw in text extraction; it
   is loaded lazily through `createRequire` legacy build.
7. **No silent conformance.** `--tagged` and `--pdfa` are refused together;
   the PDF 2.0 pair (`pdfa4`/`pdfa4e` + `tagged2`) is allowed only when both external
   validations pass; unsupported flag/mode combinations exit with a usage
   error; validator residue is documented.
8. **A failed stamp fails the conversion.** An unstamped file that looks
   watermarked is worse than an error.
9. **Side artifacts never modify the master.** Receipts and proof sheets are
   separate files; proof sheets are never appended.
10. **Docs drift is a test failure.** `scripts/check-docs.mjs` and
    `test/docs.test.mjs` check required docs, links, and the rename boundary.

## 9. Why Chromium, not a home-grown layout engine

Chromium gives Colophon the modern web platform (CSS Grid/Flex, fonts, SVG,
canvas, JavaScript) and a print pipeline that already paginates. The hard-won
value is the pipeline around it: print-CSS defeat, section invariant closure,
flow measurements, standards tails, security gate, determinism, and proof.

The tradeoff is real: Chromium's paged-media coverage has gaps (running
strings, cross-references, footnotes) and its structure tree has limits. The
architecture keeps the layout and PDF finishing layers separate so those can be
extended or replaced without rewriting the capture, verification, security, or
receipt layers. See [ROADMAP.md](ROADMAP.md) and ADR-0002.

## 10. Extension guide

### Adding a CLI flag

1. Add it to `USAGE` and the `valued` / `boolean` / `repeatable` lists in
   `bin/colophon.js`.
2. Parse and validate it in `convertOptions()`. Usage errors exit 2.
3. Thread the option into `convert()`/`convertMany()`; put cross-flag
   validation there too if library callers need the same rule.
4. Add it to `types/index.d.ts`.
5. Add it to the relevant docs in `docs/` (usually [CLI.md](CLI.md) and
   [API.md](API.md)).
6. Add tests: pure option tests where possible, a browser-backed test for
   behavior, and a docs check if a new doc is required.

### Adding a profile

1. Add the entry to `PROFILES` in `src/profiles.js` with only contract flags.
2. Decide how it composes with presets and explicit flags.
3. Handle conflicts explicitly in both CLI and library validation.
4. Update `types/index.d.ts`, [PROFILES.md](PROFILES.md), [CLI.md](CLI.md), and
   tests (`test/profiles.test.mjs`).
5. Add receipt test coverage if it introduces a new standards tail/check.

### Adding a receipt check or field

1. Add the field in `buildReceipt()` from real result data only; no invented
   facts.
2. Decide whether the proof sheet should display it; keep the sheet's scope
   note truthful.
3. Bump `RECEIPT_SCHEMA_VERSION` in `src/brand.js` for breaking changes and
   update [RECEIPT.md](RECEIPT.md).
4. Add tests in `test/receipt.test.mjs`.

### Adding documentation

1. Add the file under `docs/` or update its canonical owner.
2. Add it to the map in [docs/README.md](README.md).
3. Update `scripts/check-docs.mjs` if it is required or has special link rules.
4. Run `npm run docs:check` and `npm test`.

## 11. Known debt and limits

- Section mode's one-page invariant and flow mode's different proof obligations
  are expressed in two separate result shapes; the JSON report normalizes them,
  but library consumers must read `layout` / `verification.mode`.
- The HTTP service is deliberately a single-machine spike with durable seams;
  multi-machine scheduling, plans, audit logs, and per-tenant fair-share are
  not implemented.
- `--tagged` and `--pdfa` cannot combine at the pinned PDF 1.7 validator
  build; the PDF 2.0 combined claim (`pdfa4`/`pdfa4e` + `tagged2`) is allowed
  only with both validator runs passing.
- Section mode's merged pages share no single structure tree; tagged output is
  flow-only.
- Reading-order authoring is still planned; the page-layout inspector, `lint`,
  `preview`, `--receipt`, and `colophon test --diff` are the evidence tools
  today.
- Receipt schema 1.0 is deterministic and unsigned. Signing/attestation layers
  (for example an external signature over the receipt JSON) are a roadmap
  consideration, not a shipped claim.
