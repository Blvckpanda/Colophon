# Concepts

This page defines the mental model behind Colophon. It is deliberately narrower
than a general "HTML-to-PDF" guide: every term below maps to something in this
repository or to a labelled roadmap item.

## 1. The print compiler model

A converter answers "can this HTML become a PDF?" A compiler answers "which PDF
is required, and what proves it is correct?"

Colophon compiles in five stages:

1. **Capture** the source in a browser engine and build a clean document.
2. **Lay out** the document with one of two explicit layout engines.
3. **Finish** the PDF with deterministic metadata, and optionally a standards
   tail or print-production pass.
4. **Verify** the finished artifact (and measure its quality).
5. **Attest** the result with a render receipt and an optional proof sheet.

Not every stage is equally deep today. [ROADMAP.md](ROADMAP.md) records the gaps;
[STANDARDS.md](STANDARDS.md) records exactly which standards claims are made.

## 2. Source, snapshot, and clean template

**Source** — a local HTML file, an `http(s)` URL, stdin (`-`), or a quoted glob
of files. Local sibling images are read by Node and inlined as data URIs; other
`file://` subresources are blocked by the security gate.

**Clean template** — the source's screen composition with runtime print CSS
removed (`@media print` and `@page` rules stripped at the CSSOM). This is what
defeats AI-generated or app-injected print CSS that would otherwise fragment
pages unpredictably. The template carries the source's own page background and
content width, but none of the application runtime.

**Prelude and footer** — content before the first detected section becomes a
cover/prelude page (unless the whole document is one section); a trailing
footer band is merged into the last section. Scroll chrome (navigation bars,
banners) is not page content.

**Readiness** — before measuring, Colophon waits for fonts, all images to
settle, an optional `--wait-for` selector, and any local-asset inlining. There is
no fixed sleep in the normal path. `--wait-timeout` bounds the selector wait.

> Shipped (0.10.0). The implementation lives in `src/pipeline.js`,
> `src/template.js`, `src/detect.js`, `src/assets.js`, and `src/security.js`.

## 3. Layout engines

Colophon has two layout engines. They answer different document shapes and
prove different invariants.

### 3.1 Section (sheet) layout — the default

One detected section prints on exactly one sheet. If a section is too tall or
too wide for the text area, the printer prints, counts the pages, and shrinks
only as much as needed until the one-sheet invariant holds. A cover/prelude is
a sheet; a footer band joins the final sheet.

This engine is right for designed, full-bleed, slide-shaped documents where a
section is already a page. It is also the engine of the closed-loop guarantee:
print → inspect → shrink → print again.

- Flag: default, or `--layout deck`
- Result field: `layout: "section"`
- What verification proves: pages produced, expected page count, optional last-page probe, plus per-page quality measurements.

### 3.2 Flow layout

The whole body prints once in a single document and Chromium paginates it using
CSS fragmentation. Pages fill because content flows rather than because type
shrinks. Page numbers, running headers and footers, TOC generation, and
document outlines are supported.

This engine is right for prose: reports, books, contracts, policies, and long
documents whose sections are topics, not sheets.

- Flag: `--flow`, or `--layout flow`
- Result field: `layout: "flow"`
- What verification proves: pages produced, no blank page, no clipped page
  content, DOM overflow not wider than the column, optional last-page probe.
- What it reports as **unmeasured**: whether a `break-inside: avoid` block
  landed whole. Chromium does not expose that mapping, so the result records
  `keepTogether.measured: false` rather than pretending it is clean.

### 3.3 Auto layout

`--layout auto` measures every section first and picks flow when section layout
would waste more sheet area than `targetFill` allows or when any section starts
shrinking below 0.95. The result records both the pick and the arithmetic in
`layoutChoice`.

### 3.4 A note on the older "deck" name

The section engine was originally named `deck` because it was built for slide
decks. The flag value `--layout deck`, the preset `deck`, and the result value
`"deck"` in older reports remain for compatibility. In prose, "sheet layout"
and "section layout" mean the same engine. The implementation value is still
`layout: "section"` in current results.

## 4. Presets and profiles

These are different layers and must not be confused.

**Preset** — document furniture. Selects a bundle of layout defaults:
`deck`, `report`, `book`, `invoice`, `contract`. Presets do not promise a PDF
standard.

**Profile** — a contract about the PDF:
`web`, `document`, `accessible`, `archive`, `archive4`, `archive4e`,
`accessible2`, `print`, `einvoice`.
Profiles set only the flags that define the contract and compose with presets.
Explicit flags always win.

| Profile | Defaults | Current promise |
|---|---|---|
| `web` | none | Default conversion, no standards claim |
| `document` | `flow`, `pageNumbers` | Flowing document with page numbers |
| `accessible` | `flow`, `tagged` | Tagged output with deterministic `/Lang`, title-bar preference, XMP, PDF/UA-1 identifier |
| `archive` | `flow`, `pdfa` | PDF/A-2b-shaped output with sRGB OutputIntent and pdfaid XMP |
| `archive4` | `flow`, `pdfa4` | PDF 2.0 PDF/A-4 / 4f output, validated by veraPDF (fail-closed) |
| `archive4e` | `flow`, `pdfa4`, `pdfa4Conformance: '4e'` | PDF 2.0 PDF/A-4e engineering output (conformance E, engineering-file Associated Files with `AFRelationship`, source `data-engineering-model` `.u3d`/`.prc` 3D annotations, 3D/annotation rules), validated by veraPDF flavour `4e` (fail-closed) |
| `accessible2` | `flow`, `tagged2` | PDF 2.0 PDF/UA-2 output (Document namespace, notes, Associated Files, structure destinations, MathML), validated by veraPDF (fail-closed) |
| `print` | `flow`, `print`, `pdfx: 'X-4'`, `bleed: 0.125`, `cropMarks: true` | PDF/X-4/X-6 print output: GTS_PDFX output intent with validated ICC, bleed/trim/crop boxes, DeviceCMYK crop marks, spot-color Separation rewrite, optional prepress imposition (N-up grids/booklets, gutter, plans), structural preflight, optional external PDF/X validator |
| `einvoice` | `flow`, `einvoice` | Factur-X/ZUGFeRD on the PDF/A-3b archival path: embedded CII XML (supplied XML or authored from structured JSON/HTML invoice data at `MINIMUM` or `EN 16931`) with `/AFRelationship /Alternative`, Factur-X extension-schema XMP, preflight, and mandatory veraPDF `3b` + Mustangproject gates |

`accessible` and `archive` are separate profiles because the pinned PDF 1.7
validator model rejects a single XMP packet carrying both the PDF/A-2
identification and the PDF/UA-1 identifier (measured; see
[STANDARDS.md](STANDARDS.md)). The PDF 2.0 pair (`archive4`/`archive4e` +
`tagged2`) may combine, and passes only when both validator runs pass.

> Shipped (0.10.0): `src/profiles.js`, `--profile`.

## 5. Verification

Verification is not a single boolean; it is a set of checks whose meaning
depends on the layout engine.

- **Section mode:** every output file has the expected page count; optional
  probe text appears on the last page; no spill pages (enforced by the shrink
  loop throwing on failure).
- **Flow mode:** at least one page; no blank pages; no clipped pages; content
  is not wider than the column; optional probe; stranded headings and
  keep-together measurements are reported with their limits.
- **Page budget:** when `maxPages` / `--max-pages N` is set, Colophon runs a
  bounded fit plan after the first render: a readable shrink ladder (floor
  0.9), reflow into flow layout, and an optional alternate template/slot. It
  records the chosen strategy, scale, attempts, and per-section overflow
  reasons in `result.fitPlan`, the receipt, and the proof sheet. If nothing
  fits, verification fails and the result still names why the budget could not
  be met. The budget is never met by unbounded shrinking.
- **Quality:** fill ratio, shrink factor, underfilled pages, stranded headings,
  split keep-together blocks. Quality is reported, not silently corrected.

A conversion that fails verification exits non-zero from the CLI and is marked
failed in a batch report. A receipt is still written when requested: failed
receipts are the ones a developer needs most.

> Shipped (0.10.0): `src/fit.js` (bounded plans), `applyPageBudget()` in
> `src/verify.js`, `maxPages` / `--max-pages`.

## 6. Findings, audit, and size

Three instruments exist so decisions are made from evidence:

- **`colophon lint`** converts with the same options and reports layout and
  source findings (for example `page-underfilled`, `stranded-heading`,
  `broken-asset`, `print-css-in-source`). `--a11y` adds accessibility findings
  on the source: missing language, missing alt text, unlabeled controls,
  contrast, heading outline, generic links, headerless tables.
- **`colophon bytes`** audits the produced PDF's bytes by category (images,
  fonts, content, forms, metadata, structure). It does not judge; it names
  where the weight is.
- **`colophon test`** rasterizes every page into a small fingerprint and
  compares it with a recorded baseline. With `--diff`, differing pages get a
  side-by-side review image.

> Shipped (0.10.0). See [CLI.md](CLI.md) and [TESTING.md](TESTING.md).

### 6.1 Paged Media Acid Test

The **Paged Media Acid Test** is the public, versioned corpus and scorecard
runner (`colophon acid`). Its 30 deterministic case definitions cover modern
CSS (Grid/Flex/container queries/shadow DOM/variable fonts/canvas), paged media
(margin boxes, named pages, footnotes, cross-references, TOC convergence,
columns, widows/orphans), international text (RTL/bidi, CJK, vertical writing,
Indic shaping), standards (PDF/UA, PDF/A, PDF/X, Factur-X), security (SSRF, zip
bombs, hostile fonts), and scale (long documents, big tables). Runs are grouped
into per-engine/profile scorecards with a pinned environment snapshot and exact
pass/fail/skip reasons.

A **known gap** is a check marked as a documented Chromium/Colophon limitation:
it still reports `fail` on the scorecard, but does not make the default exit
code non-zero; `--strict` promotes it. Validator-gated profiles (`archive4`,
`accessible2`, `einvoice`) skip with a reason when no usable validator is
configured (einvoice needs both veraPDF and Mustangproject); `print` runs its
built-in preflight and an external PDF/X validator only when configured.
The corpus can be inspected or published with `colophon acid --emit <dir>`;
CI emits it, runs the suite, appends the Markdown scorecard to the job summary,
and uploads the scorecard as an artifact.

> Implemented in the 0.10.0 line (verification status in
> [PROGRESS.md](PROGRESS.md)): `src/acid-corpus.js`, `src/acid.js`,
> `assets/fonts/`, `docs/ACID.md`. See [ACID.md](ACID.md).

## 7. Determinism and the deterministic tail

Every PDF passes through one deterministic finalizer:

- fixed creation and modification timestamps (`2000-01-01T00:00:00Z`);
- a content-derived document `/ID` built from the source bytes plus
  output-affecting options;
- a `colophon:<hash>` keyword carrying the content digest;
- a fixed Producer string (`colophon <version>`).

The exact scope of the promise — same OS/font stack, same pinned engine,
unchanged assets, stable input — is defined in [DETERMINISM.md](DETERMINISM.md).
Upgrading the engine is a rendering change, not a silent improvement.

## 8. Standards tails

A standards tail is applied only to a finished flow print, where one print
means one structure tree and one finished document:

- **Tagged** (`--tagged`): keeps Chromium's structure tag tree, adds
  `/ViewerPreferences /DisplayDocTitle`, sets `/Lang` from the source `<html
  lang>` (deleting the engine's locale fallback when absent), and writes a
  deterministic XMP packet carrying the PDF/UA-1 identifier and alternate link
  descriptions.
- **PDF/A-2b** (`--pdfa`): adds a `GTS_PDFA1` OutputIntent bound to the
  vendored 456-byte sRGB profile and a deterministic XMP packet with
  `pdfaid:part 2`, `conformance B`.
- **PDF 2.0 pack** (`--pdfa4`/`--pdfa4f`/`--pdfa4e` / `--tagged2`, profiles
  `archive4`/`archive4e` / `accessible2`): writes `%PDF-2.0`; PDF/A-4/4f/4e XMP
  (`part 4`, `rev 2020`, `conformance F` for 4f / `E` for 4e), OutputIntent,
  embedded-font preflight, embedded-file rules, and for 4e engineering-file
  Associated Files with `AFRelationship`, source `data-engineering-model`
  `.u3d`/`.prc` files embedded as 3D annotations (`/Type /3D` stream, `/3DD`,
  appearance stream, `/AF` Source), 3D stream U3D/PRC and Annex B
  annotation checks; or PDF/UA-2 XMP (`pdfuaid:part 2`, `rev 2024`), a single
  Document root in the PDF 2.0 namespace, `FENote` notes, Associated Files
  (MathML where the source provides it), and structure destinations (`/SD`).
  An external veraPDF gate is **fail-closed** and its name, version, and exact
  findings land in the receipt; combined PDF/A-4/4e + PDF/UA-2 claims pass only
  when both validator runs pass.
- **Print (PDF/X)** (`--profile print` / `--print`, `--pdfx X-4|X-6`): writes
  PDF/X XMP (`pdfxid:GTS_PDFXVersion`, `pdf:Trapped`, title), a `GTS_PDFX`
  output intent bound to a validated ICC profile (vendored sRGB or
  `--icc-profile`), expanded MediaBox with TrimBox/BleedBox/CropBox, DeviceCMYK
  crop marks, background-matched RGB bleed fill, optional Separation spot-color resources with
  exact-RGB content rewriting, and optional prepress imposition (`--impose`,
  `--gutter`: fixed N-up grids or saddle-stitch booklets placing trim-size pages
  on press sheets with per-page crop ticks). Built-in preflight errors fail verification;
  warnings (DeviceRGB content, transparency, unused spot colors, CMYK intent
  with RGB content) are recorded. An optional external PDF/X validator is
  fail-closed when configured.
- **E-invoice (Factur-X)** (`--profile einvoice --einvoice-xml <file>` or
  `--invoice-data <file>`): on the
  PDF/A-3b archival path, embeds the CII XML as `factur-x.xml` with
  `/AFRelationship /Alternative`, writes PDF/A-3b + Factur-X extension-schema
  XMP and an sRGB `GTS_PDFA1` intent, and runs both veraPDF `3b` and
  Mustangproject Factur-X validation fail-closed. Structured JSON or HTML
  invoice data can author the CII XML at `MINIMUM` or `EN 16931` with required
  seller, buyer, line, tax and total validation; the inferred conformance and
  guideline are recorded in the result and receipt.

The measured validator results and the honest limits are in
[STANDARDS.md](STANDARDS.md). Print preflight, PDF/A-4e claim and verdict, and
both e-invoice validator results are recorded in results, receipts, and proof
sheets.

## 9. Render receipt and proof sheet

A **render receipt** is the deterministic JSON record of a conversion. It
contains:

- product and engine identity;
- input label and content hash;
- output file basename, exact SHA-256, byte size, and page count;
- profile, layout, quality rollup, and standards tails applied;
- checks (verification, page budget, fit plan when set, standards tails,
  validator gate for the PDF 2.0 pack);
- warnings (blocked requests, broken images, accessibility findings, quality
  flags);
- the raw verification object;
- a deterministic timestamp (the fixed epoch, unless `meta.renderedAt` is set
  explicitly).

A **proof sheet** is a separate one-page A4 PDF built from the receipt. It is
never appended to the artifact, so it cannot disturb page budgets, printed
design, or conformance claims. It states its own scope plainly: it records
Colophon's checks, not a third-party conformance certificate.

`colophon verify-receipt <receipt.json> --pdf <file>` and the pure
`verifyReceipt(receipt, pdfBytes)` helper verify a receipt offline against the
PDF bytes: they recompute the PDF SHA-256/byte count and receipt id and check
the schema version, status, standards claim fields, and standards validation
record.

> Shipped (0.10.0): `src/receipt.js`, `--receipt`, `--proof`,
> `colophon verify-receipt`. See [RECEIPT.md](RECEIPT.md).

### 9.1 Capture bundle and replay

A **capture bundle** is the input side of the same idea: one JSON file holding
the post-script source snapshot (with local images already inlined and the
original base URL pinned), every allowed HTTP(S) response the conversion used,
the normalized render options, content hash, engine pins, and the expected PDF
hash / receipt id. `colophon replay` validates the bundle's integrity hash and
engine pin, serves captured responses only (misses fail closed as “not in
bundle”), and checks that the new PDF bytes, page count, and receipt id match.
A tampered bundle or engine mismatch is refused unless explicitly allowed, and
the result records the mismatch.

> Shipped in the 0.10.0 line: `src/bundle.js`, `--bundle-out`,
> `--allow-engine-mismatch`, `colophon bundle`, `colophon replay`. See
> [BUNDLE.md](BUNDLE.md).

### 9.2 Page-layout inspector and trace

`colophon preview` and the local UI both carry a **page-layout inspector** built
on the same clean-template measurement pass as printing: it does not re-lay out
the document. It shows page and margin boxes, break decisions (section start,
shrink/scale reason, content end, next-section break), source-to-page mapping,
overflow and clipping overlays, a predicted tag / reading-order view, and lint
findings linked to the DOM nodes that cause them. The preview page overlays the
boxes on its sheets and offers an "Export trace" link; the local UI exposes the
same model on its Page inspector tab.

A **layout trace** (`schema: colophon-layout-trace`) is the exportable JSON
record of that model: geometry, boxes, pages with breaks/elements/overlays,
reading order, source-to-page mapping, linked findings, and summary counts.
Export it with `colophon preview <input> --trace <file>` or `GET /trace` from
either local server. It is a diagnostic artifact, not a render receipt or a
certificate; its tag view is the predicted source mapping, while the finished
PDF's structure tree is Chromium's at print time. The inspector currently
models the section-layout sheet previews.

> Shipped in the 0.10.0 line: `src/inspector.js`, `colophon preview --trace`,
> preview/UI inspector views, `/trace` and `/inspector` local routes. See
> [CLI.md](CLI.md) and [API.md](API.md).

### 9.3 Local UI batch conversion screen

`colophon-ui` adds a full-screen variable-data batch view behind its token-gated
local server: template and optional CSV/JSON drop zones, profile chips and a
page budget, a records list with page thumbnails, queued/converting/passed/failed
pills, page and receipt status, and Open PDF / View receipt / Proof sheet / Retry
actions, distinct empty/loading/error states, and a sticky summary bar with
pass/fail/skip counts and ZIP Download all (each ready record's PDF with its
receipt JSON and proof sheet PDF beside it; PDF-only fallback and failed records
omitted; a deterministic `manifest.json` last with template/options, included
record metadata, and artifact bytes/SHA-256 hashes). Each record row can expand
a Details panel showing its verification summary, output size, pages/checks,
receipt status/id, proof sheet availability, and error. The
browser uploads file contents; the server
validates with the same `src/records.js` parsers and runs each record through
`convertMany()` on one warm browser via the existing `createJobQueue()` worker
pool. No new layout engine is introduced.

> Implemented in the 0.10.0 line (verification pending): `src/ui/server.js`,
> `src/ui/batch.js`, `test/ui-batch.test.mjs`; see [API.md](API.md) for the
> local batch routes.

### 9.4 Local UI conversion history screen

`colophon-ui` keeps an in-session conversion history of completed single
conversions and finished batch records, newest first, backed by the local
server's session store and token-gated `/history` routes. The History screen
shows a full-width header with product mark and connection status, All / Passed
/ Failed filter chips and a search field, then a single-column card list where
each row has a document icon, source name, profile badge, relative time, page
count, verification status pill, and Open PDF / View receipt / Proof sheet /
Retry actions. Rows expand to show the verification summary and output size.
Empty, loading, and error states are distinct, and on narrow screens each row
collapses to two lines with the actions in a bottom row. Single conversions and
batch records write deterministic receipts and proof sheets beside their
session history PDF copies so View receipt and Proof sheet work; a Retry failed
action re-runs every failed single conversion and failed batch record, a Clear
history button with an in-page confirmation removes all session history entries
and their PDF/receipt/proof copies, and Export JSON downloads the current
filtered/search view as a deterministic `colophon-history.json`. No new layout
engine is introduced.

> Implemented in the 0.10.0 line (verification pending): `src/ui/server.js`,
> `test/ui-history.test.mjs`; see [API.md](API.md) for the local history routes.

### 9.5 Local UI saved templates screen

`colophon-ui` adds a Saved templates screen backed by the session store and
token-gated `/templates` routes. Save current template captures the HTML
template, profile, and page budget currently loaded in the batch setup under a
name; the screen lists saved templates newest first with a document icon,
template name, profile badge, page-budget summary, size hint, and Use in batch /
Edit / Preview / Delete actions, expanding each row to preview the first lines
of HTML. New template and Edit open the full Template editor screen, which has a
two-column workspace with a large monospace HTML editor and live character/line
count on the left and name, profile, and page-budget settings on the right,
inline validation errors, Save template and Cancel actions, a saved-status
message, distinct loading/load-error states, and narrow stacking with a sticky
bottom save/cancel bar; the editor also scans the HTML live for `{{field}}`
placeholders and lists unique field names with occurrence counts plus inline
warnings for empty or malformed placeholder names. Use in batch forwards the
current editor HTML, name, profile, and page budget to the batch setup through
the existing loading hook without saving first, closes the editor, and focuses
Batch conversion. The editor also keeps a Revision history panel listing up to
five previous versions with timestamps and a Restore action that updates the
template through `PUT /templates/:id` while keeping the current version in
history; deleting a template clears its revisions. Saving a draft creates through
`POST /templates`, while
editing updates in place through `PUT /templates/:id` with save validation,
preserving the id, creation timestamp, and list position while updating
`updatedAt`, byte size, preview, and the visible list. Import JSON validates
every template from a local templates JSON file, adds valid entries in file
order above existing templates, and reports failed entries loudly; Export JSON
downloads all saved templates with names, profiles, page budgets, and HTML as a
deterministic `colophon-templates.json`. Use in batch fills the batch setup with
the saved template, profile, and budget through the existing loading hook.
Empty, loading, and error states are distinct, and on narrow screens rows
collapse to two lines with the actions in a bottom row. Templates live in
session memory; no new layout engine is introduced.

> Implemented in the 0.10.0 line (verification pending): `src/ui/server.js`,
> `test/ui-templates.test.mjs`; see [API.md](API.md) for the local template
> routes.

## 10. Security and trust boundaries

The working rule is: **an HTML document is untrusted input, even when a human
picked it.** The request gate blocks non-top-level `file://` reads and
private/link-local/metadata network targets by default. `--offline` blocks all
network access; `--allow-net <host>` permits selected hosts. The HTTP service
accepts `html` or `url`, never server file paths, and the server — not the
client — owns the network policy and validator commands. Contract profiles,
PDF 2.0 claims, and attachments may be requested as job options; validator
paths supplied by clients are rejected, and job reports record the standards
claims and verdicts.

See [SECURITY.md](SECURITY.md) for the full model and its current limits.

## 11. Concept-to-implementation map

| Concept | Status | Canonical implementation |
|---|---|---|
| Clean template / print-CSS defeat | Shipped | `src/template.js`, `src/pipeline.js` |
| Section (sheet) layout + closed-loop shrink | Shipped | `src/pipeline.js` |
| Flow layout, auto chooser, fill policy | Shipped | `src/flow.js`, `src/auto.js` |
| TOC, running header/footer, outline | Shipped | `src/toc.js`, `src/flow.js`, `src/finalize.js` |
| Presets | Shipped | `src/presets.js` |
| Contract profiles | Shipped (0.10.0) | `src/profiles.js` |
| Page-budget fitting (bounded shrink/reflow/alternate-template) | Shipped (0.10.0 line) | `src/fit.js`, `src/pipeline.js`, `src/verify.js` |
| Tagged output (PDF/UA-1-shaped) | Shipped, measured | `src/tagged.js` |
| PDF/A-2b output | Shipped, measured | `src/tagged.js`, `assets/icc/` |
| Verification / quality metrics | Shipped | `src/verify.js`, `src/metrics.js` |
| Capture bundle + offline replay | Shipped (0.10.0 line) | `src/bundle.js` |
| Lint and accessibility audit | Shipped | `src/lint.js`, `src/a11y.js` |
| Size audit, minify, stamp, split | Shipped | `src/bytes.js`, `src/minify.js`, `src/stamp.js`, `src/split.js` |
| Visual golden regression | Shipped | `src/golden.js` |
| Preview and local UI | Shipped | `src/preview.js`, `src/inspector.js`, `src/ui/server.js` |
| Local UI batch conversion screen | Implemented (0.10.0 line; verification pending) | `src/ui/server.js`, `src/ui/batch.js`, `test/ui-batch.test.mjs` |
| Local UI conversion history screen | Implemented (0.10.0 line; verification pending) | `src/ui/server.js`, `test/ui-history.test.mjs` |
| Local UI saved templates screen | Implemented (0.10.0 line; verification pending) | `src/ui/server.js`, `test/ui-templates.test.mjs` |
| Local UI template editor screen | Implemented (0.10.0 line; verification pending) | `src/ui/server.js`, `test/ui-templates.test.mjs` |
| Page-layout inspector + trace | Shipped (0.10.0 line) | `src/inspector.js`, `src/preview.js`, `src/ui/server.js` |
| HTTP service + durable single-machine state | Shipped (spike with seams) | `src/serve.js`, `src/serve-state.js` |
| Render receipt + proof sheet | Shipped (0.10.0) | `src/receipt.js` |
| Deterministic metadata | Shipped | `src/finalize.js` |
| Security request gate | Shipped | `src/security.js`, `src/assets.js` |
| PDF/A-4/4f/4e and PDF/UA-2 (validator-gated) | Shipped (0.10.0 line) | `src/pdf2.js`, `src/validator.js`, `src/tagged.js` |
| Print (PDF/X-4/X-6) and e-invoice (Factur-X/PDF/A-3b) profiles | Implemented (0.10.0 line; verification pending) | `src/print.js`, `src/einvoice.js`, `src/validator.js` |
| Factur-X XML authoring from invoice data (MINIMUM/EN 16931) | Implemented (0.10.0 line; verification pending) | `src/invoice.js`, `test/invoice.test.mjs` |
| Prepress imposition (N-up grids, saddle-stitch booklets) | Implemented (0.10.0 line; verification pending) | `src/print.js`, `test/imposition.test.mjs` |
| Variable-data batch conversion (CSV/JSON records) | Implemented (0.10.0 line; verification pending) | `src/records.js` |
| Capture bundle and replay | Shipped (0.10.0 line) | [BUNDLE.md](BUNDLE.md) |
| Paged Media Acid Test | Implemented (0.10.0 line; verification pending) | `src/acid-corpus.js`, `src/acid.js`, [ACID.md](ACID.md) |

## 12. Boundaries to keep stating

- Colophon is a pipeline around Chromium, not a new browser engine. Its value
  is in what it controls and proves around the engine.
- Chromium's tag tree is Chromium's. Colophon does not synthesize tags a
  document does not have.
- `--tagged` is a flow-only tail; section mode merges one print per section, so
  its pages share no single structure tree.
- `--tagged` and `--pdfa` cannot be combined at the pinned validator build; the
  refusal is deliberate and measured, not a missing switch.
- A content-only-in-print-CSS design will lose that content: Colophon prints
  the screen composition with print CSS stripped by design. The Acid Test
  reports this (and other pinned-Chromium limits such as shadow DOM, canvas
  bitmaps, footnotes and cross-references) as honest known-gap failures; see
  [ACID.md](ACID.md).
- Determinism is scoped to a pinned runtime; a live URL is a moving input.
- PDF/A and PDF/UA claims depend on the source's content and fonts too; exotic
  color spaces, JPEG 2000, or unembedded fonts can produce validator findings
  even when the tail is correct. Always validate the actual artifact for
  high-stakes use; the receipt records Colophon's checks, not a third-party
  certificate.
