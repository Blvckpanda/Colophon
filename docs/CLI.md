# CLI reference

Colophon's primary command is `colophon`. The legacy `tympan` command remains
available as an alias during the rename window. This page is the canonical CLI
reference; it reflects `bin/colophon.js` in version 0.10.0.

```bash
colophon <input...> [options]        # convert
colophon bundle <input> [options]    # convert + capture a replay bundle
colophon replay <bundle> [options]   # reproduce a bundle offline and verify it
colophon acid [options]              # Paged Media Acid Test corpus + scorecards
colophon doctor [--json]             # environment / engine check
colophon serve [options]             # HTTP API
colophon preview <input> [options]   # local sheet preview
colophon lint <input...> [options]   # layout + optional a11y findings
colophon bytes <input...> [options]  # produced-PDF size audit
colophon test <input...> [options]   # pixel-golden regression
colophon batch <template> --data <file> [options]  # one PDF per CSV/JSON record
```

Run `colophon --help` for the generated usage text. For options that change
behavior across commands, see the relevant section below.

## Inputs and outputs

Inputs may be:

- a local HTML file path;
- an `http(s)` URL (the security gate applies);
- a quoted glob (`"docs/*.html"`, `"docs/**/*.html"`) — a pattern matching
  nothing is an error, never a silent skip;
- `-` to read the document from stdin. Relative references resolve in the
  current directory.

Outputs:

- By default, each input writes `<input>.pdf` beside itself. A URL uses its last
  path segment or `colophon-output` as the base name.
- `-o, --out <path>` names a file for one input, or a directory for several
  inputs or a path ending in a separator. Directories are created.
- `-o -` writes one PDF to stdout (single input, no `--json`, no `--proof`;
  `--receipt <file>` is allowed).
- Several inputs run through one warm browser, sequentially. A failing input is
  reported without abandoning the others; the exit code is non-zero if any
  input fails.

Exit codes:

| Code | Meaning |
|---|---|
| `0` | Success (and verification passed, when enabled); for `acid`, no unexpected failure |
| `1` | Conversion, verification, lint (`--strict`), test, acid (unexpected failure, fatal prerequisite, or `--strict` failure), or serve startup failure |
| `2` | Bad invocation: unknown flag, missing value, contradictory options, missing input, bad acid filter |

Progress and human-readable messages go to **stderr**. `--json` writes the
machine-readable report as the only **stdout** content.

## Conversion options

| Option | Default | Description |
|---|---|---|
| `--selector <css>` | auto-detect | Explicit CSS selector for sections |
| `--format <a4\|letter>` | `a4` | Page format |
| `--orientation <portrait\|landscape>` | `portrait` | Page orientation |
| `--margin <N\|T,R,B,L>` | `0.4,0.5,0.4,0.5` | Margins in inches |
| `--content-width <px>` | printable column | Layout width; can narrow, cannot widen past the column |
| `--background <css>` | source background | Page background color |
| `--teaser <n>` | all sections | Convert only the first N sections |
| `--layout <deck\|flow\|auto>` | `deck` | Section engine (`deck`), flow engine, or measure-then-choose |
| `--flow` | off | Alias for `--layout flow` |
| `--fill <balanced\|tight\|loose>` | `balanced` | Flow-only fill policy; `tight` tries the bounded 1 / 0.98 / 0.97 ladder |
| `--page-numbers` | off | Flow-only `n / total` page numbers in the bottom margin |
| `--toc` | off | Generate a Contents page with sheet numbers |
| `--page-footer <text>` | none | Flow-only static running footer in the bottom margin |
| `--preset <deck\|report\|book\|invoice\|contract>` | none | Document-furniture defaults; explicit flags win |
| `--profile <web\|document\|accessible\|archive\|archive4\|accessible2\|print\|einvoice>` | `web` | Contract profile; see [PROFILES.md](PROFILES.md) |
| `--max-pages <n>` | none | Page budget: fit a bounded plan (readable shrink ladder to 90%, reflow to flow, optional alternate template) and fail verification only if still over N pages; requires verification |
| `--fit-template <file>` | none | With `--max-pages`: alternate HTML template used as the last-resort fit strategy. Must contain the slot marker exactly once |
| `--fit-slot <text>` | `<!-- colophon-slot -->` | With `--fit-template`: the slot marker text replaced by the document content |
| `--email` | off | Also emit an image-downscaled `-email.pdf` variant (section mode only) |
| `--outline` | off | Add PDF bookmarks (section mode at print time; flow mode mapped from the text layer) |
| `--tagged` | off | Flow-only tagged tail (PDF/UA-1-shaped; see [STANDARDS.md](STANDARDS.md)) |
| `--pdfa` | off | Flow-only PDF/A-2b-shaped tail (sRGB OutputIntent + pdfaid XMP) |
| `--pdfa4` | off | Flow-only PDF 2.0 path + PDF/A-4 claim (PDF/A-4f when attachments are supplied); requires a passing veraPDF `4`/`4f` gate |
| `--pdfa4f` | off | Claim PDF/A-4f explicitly (embedded files), with the same fail-closed `4f` gate |
| `--tagged2` | off | Flow-only PDF 2.0 tagged path + PDF/UA-2 claim; requires a passing veraPDF `ua2` gate |
| `--attach <file>` | none | With `--pdfa4` or `--tagged2`: embed a file as an Associated File (repeatable). Under `--pdfa4`, attachments select PDF/A-4f |
| `--validator <path>` | `verapdf` | veraPDF-compatible CLI used by the PDF 2.0 and einvoice (`3b`) gates (default: `COLOPHON_VERAPDF` or `verapdf` on PATH) |
| `--print` | off | Flow-only PDF/X print output (same as `--profile print`): `GTS_PDFX` output intent, bleed/trim/crop marks, built-in preflight |
| `--pdfx <X-4\|X-6>` | `X-4` with print | PDF/X standard; `X-6` writes a `%PDF-2.0` header |
| `--bleed <inches>` | `0.125` with print | Bleed per side in inches (`0` to `2`); expands MediaBox and sets BleedBox/TrimBox |
| `--crop-marks` / `--no-crop-marks` | marks on with print | Draw or omit the DeviceCMYK crop marks outside the bleed area |
| `--icc-profile <file>` | vendored sRGB | Custom ICC output profile (validated header: `acsp`, RGB/CMYK/GRAY); embedded in the output intent |
| `--spot-color <Name:c,m,y,k:#rrggbb>` | none | Map an exact RGB color to a PDF Separation spot color (repeatable; CMYK channels 0..1 or 0..100). Matching `rg`/`RG` operators are rewritten; unused colors are preflight warnings |
| `--einvoice` | off | Flow-only Factur-X/ZUGFeRD e-invoice on the PDF/A-3b archival path (same as `--profile einvoice`); requires `--einvoice-xml` |
| `--einvoice-xml <file>` | none | CII `CrossIndustryInvoice` XML file embedded as the invoice attachment (`factur-x.xml`, `/AFRelationship /Alternative`). Conformance is inferred from the guideline URN |
| `--einvoice-conformance <level>` | inferred | Override the Factur-X level: `MINIMUM`, `BASIC WL`, `BASIC`, `EN 16931`, `EXTENDED`, `XRECHNUNG` |
| `--facturx-validator <path>` | `mustang` | Mustangproject-compatible Factur-X validator (default: `COLOPHON_MUSTANG` or `mustang` on PATH; `.jar` runs with `java -jar`, `.mjs`/`.js` with `node`) |
| `--pdfx-validator <path>` | unset | Optional external PDF/X validator invoked as `<cmd> --validate <file> --standard <PDF/X-4\|PDF/X-6>` (default: `COLOPHON_PDFX_VALIDATOR`); exit 0 = pass, fail-closed when configured. Built-in preflight always runs |
| `--minify` | off | Deterministic PDF rewrite: object streams, xref stream, unfiltered-stream flate; refuses encrypted/incremental inputs |
| `--watermark <text>` | none | Deterministic centered 45° grey watermark on every page; failure aborts the conversion |
| `--split` | off | Write `<out>-p01.pdf`, `-p02`, ... beside the master after stamping/minifying |
| `--title <text>` | source `<title>` | PDF metadata title |
| `--author <text>` | none | PDF metadata author |
| `--subject <text>` | none | PDF metadata subject |
| `--creator <text>` | none | PDF metadata creator |
| `--wait-for <css>` | none | Wait for a selector before measuring/printing |
| `--wait-timeout <ms>` | `10000` | Timeout for `--wait-for` |
| `--probe <text>` | none | Text that must appear on the last page (case-insensitive, whitespace-flexible) |
| `--no-verify` | off | Skip the verification pass; incompatible with `--max-pages` |
| `--offline` | off | Block every network request |
| `--allow-net <host>` | none | Permit this host despite the private-network blocklist (repeatable) |
| `--json` | off | Machine-readable report on stdout |
| `--quiet` | off | Suppress per-section progress lines |
| `-h`, `--help` | — | Show usage |

### Receipts and proof sheets

| Option | Description |
|---|---|
| `--receipt <path>` | Write a deterministic JSON render receipt. With one input, the exact path is written (parent directories are created). With several inputs, `<path>` must be an existing directory or end in a separator; each receipt is `<master-basename>.receipt.json` inside it. Allowed with `--json` and with `-o -` for a single input. |
| `--proof` | Write `<master-without-.pdf>-proof.pdf` beside each artifact that produced a master. It is a separate PDF and never alters the master. Not combinable with `-o -`. With several inputs, one proof sheet is written per conversion result (including a failed verification). |

A receipt is written **even when verification fails**; that is the record a
developer needs. A proof sheet is also written for a failed verification as
long as conversion produced a master. See [RECEIPT.md](RECEIPT.md).

### Bundles and replay

| Option | Description |
|---|---|
| `colophon bundle <input> [-o <pdf>] [--bundle-out <path>]` | Runs a normal conversion, writes its PDF, and writes a self-contained capture bundle (`bundleOut`, default `<name>.colophon.json` next to a local input; URL/stdin inputs use the current directory, `stdin.colophon.json` for stdin). Accepts normal conversion options and `--receipt` / `--proof`. Cannot write the PDF to stdout (`-o -`). |
| `colophon replay <bundle> [-o <pdf>]` | Loads a bundle, validates its integrity and engine pin, renders offline from the snapshot + captured responses, and verifies PDF hash, byte length, page count and receipt id against the bundle. Default output replaces the bundle's `.json` suffix with `.pdf` (`doc.colophon.json` → `doc.colophon.pdf`). Accepts `--receipt`, `--proof`, `--json`. Rendering options come from the bundle; CLI conversion flags are not overrides. |
| `--bundle-out <path>` | With `bundle`: bundle JSON path. |
| `--allow-engine-mismatch` | With `replay`: render even when Colophon/Playwright/Chromium differ from the captured pin; the mismatch is reported and `result.bundle.ok` is false. Without it, a mismatch exits non-zero before rendering. |

`bundle` exits 1 if conversion fails verification (the bundle is still
written) and 2 on bad invocation. `replay` exits 1 when verification fails or
the bundle does not reproduce its expected PDF bytes / receipt id, 2 on bad
invocation. See [BUNDLE.md](BUNDLE.md) for the format, guarantees and limits.

### Profile and conflict rules

- `document`, `accessible`, `archive`, `archive4`, `accessible2`, `print`, and
  `einvoice` set `flow: true`. They do not combine with `--layout deck`; that
  exits 2 with a clear error.
- `accessible` and `archive` cannot be combined: the pinned PDF 1.7 validator
  build rejects one XMP packet carrying both the PDF/A-2 and PDF/UA-1
  identifications. Passing `--tagged` with `--pdfa` (or `--profile archive
  --tagged`) exits 2.
- The PDF 2.0 claims mix only with each other: `--pdfa4` + `--tagged2` is
  allowed and both veraPDF flavours must pass; `--pdfa` + `--pdfa4`,
  `--tagged` + `--tagged2`, `--pdfa4` + `--tagged`, and `--pdfa` + `--tagged2`
  exit 2.
- `--attach` requires `--pdfa4` or `--tagged2` (or `--profile archive4` /
  `accessible2`), and `--pdfa4` with attachments claims PDF/A-4f unless
  `--pdfa4f` is explicit. The validator gate fails closed: missing/invalid
  validator or non-compliance makes verification fail and exits 1.
- `--email` is section-mode only; flow profiles (`document`, `accessible`,
  `archive`, `archive4`, `accessible2`) conflict with `--email` unless the
  user overrides the flags.
- `--layout auto` cannot be combined with a flow-forcing profile (`document`,
  `accessible`, `archive`, `archive4`, `accessible2`, `print`, `einvoice`); the
  CLI exits 2 instead of letting auto pick a layout the profile cannot use.
- `--max-pages` requires verification; `--no-verify --max-pages` exits 2.
- `--fit-template` requires `--max-pages`; `--fit-slot` requires
  `--fit-template`. Both are validated before any browser launch.
- A page budget triggers a bounded fit plan: shrink ladder down to 0.9, flow
  reflow, then the alternate template when supplied. `--email` keeps section
  layout, so the plan records reflow as skipped and fails the budget if the
  section count still exceeds it. The chosen strategy/scale is recorded in the
  result, receipt, and proof sheet; per-section overflow reasons are listed
  when nothing fits.
- `--fill` only accepts non-`balanced` values in flow mode.
- `--tagged`, `--pdfa`, `--pdfa4`, and `--tagged2` without flow exit 2.
- `--validator` sets the veraPDF-compatible CLI for PDF 2.0 claims and the
  einvoice `3b` gate; the gate records the validator name/version and exact
  findings in the receipt. A missing binary or failed validation exits 1
  (fail-closed).
- `--print` / `--pdfx` / `--bleed` / `--icc-profile` / `--spot-color` /
  `--crop-marks` / `--no-crop-marks` (or `--profile print`) require `--flow`.
  Print cannot combine with `pdfa`, `pdfa4`, `tagged`, `tagged2`, `attachments`
  or `einvoice`. The built-in preflight always runs and fails verification on
  errors; when `--pdfx-validator` (or `COLOPHON_PDFX_VALIDATOR`) is configured,
  its failure is fail-closed too.
- `--einvoice` / `--einvoice-xml` (or `--profile einvoice`) require `--flow`,
  a CII `CrossIndustryInvoice` XML file (max 16 MiB) whose conformance level is
  inferable from the guideline URN or named explicitly with
  `--einvoice-conformance`. Einvoice cannot combine with `print`/`pdfx`,
  `pdfa`, `pdfa4`, `tagged`, `tagged2` or `attachments`. veraPDF flavour `3b`
  (default `--validator`) and Mustangproject (`--facturx-validator` /
  `COLOPHON_MUSTANG`) are both mandatory and fail-closed; a missing validator
  fails verification with the artifact kept for diagnosis.

### Examples

```bash
# Default section conversion
colophon brief.html
colophon "invoices/*.html" -o dist/

# Flow / document / profile paths
colophon report.html --flow --page-numbers --outline
colophon book.html --preset book
colophon policy.html --preset contract --profile accessible
colophon records.html --profile archive -o dist/

# Receipts, proof sheets, page budget (bounded fit plan)
colophon statement.html --flow --max-pages 2 --receipt out/statement.receipt.json --proof
colophon statement.html --max-pages 2 --fit-template compact.html --fit-slot '<!-- colophon-slot -->' --json
colophon "docs/*.html" -o dist/ --receipt receipts/ --proof

# PDF 2.0 standards pack (validator-gated fail-closed)
colophon report.html --profile archive4 --attach data.xml --validator /opt/verapdf/verapdf
colophon report.html --profile accessible2 -o out/report-ua2.pdf
colophon report.html --profile archive4 --tagged2 -o out/report-a4ua2.pdf

# Print (PDF/X-4/X-6) and e-invoice (Factur-X on PDF/A-3b)
colophon brochure.html --profile print --pdfx X-6 --bleed 0.125 --spot-color Brand:0,1,0,0:#ff0000 -o out/brochure.pdf
colophon invoice.html --profile einvoice --einvoice-xml invoice.xml --facturx-validator /opt/mustang/mustang.jar -o out/invoice.pdf

# Capture bundle and deterministic replay
colophon bundle brief.html -o dist/brief.pdf --bundle-out dist/brief.colophon.json
colophon replay dist/brief.colophon.json -o replay/brief.pdf --receipt replay/brief.receipt.json --proof
colophon replay dist/brief.colophon.json --json

# Diagnostics and preview
colophon lint report.html --strict --a11y
colophon preview report.html
colophon bytes report.html --flow --json
colophon test "reports/*.html" --update

# Paged Media Acid Test
colophon acid --list
colophon acid --emit dist/acid-corpus
colophon acid --scorecard-dir acid-scorecard
colophon acid --case css-grid,paged-toc-convergence --engine flow --json
```

## `colophon batch <template> --data <file>`

Variable-data batch conversion: converts one local HTML template once per record
from a CSV or JSON data file, writing one PDF per record through the same
pipeline as normal conversion. Every conversion option (`--profile`, `--flow`,
`--preset`, `--max-pages`, `--fit-template`, `--offline`, `--title`, ...)
applies independently to each record, so page-budget fitting and verification
run per PDF.

```bash
colophon batch invoice.html --data customers.csv -o dist/invoices --receipt receipts/ --json
colophon batch badge.html --data attendees.json -o badges/ --profile document --max-pages 1
```

| Option | Description |
|---|---|
| `--data <file>` | Required. `.csv` (first row is the header; quoted fields, escaped quotes and embedded newlines are supported) or `.json` (array of flat objects with string, number, boolean or null values). |
| `-o, --out <dir>` | Output directory (created if missing). Default: `<template>-records` beside the template. `-` (stdout) is rejected. |
| `--receipt <dir>` | Write `<pdf-basename>.receipt.json` for every record into `<dir>` (created if missing). Receipts are always built into the `--json` summary; this flag also writes them to disk. |
| `--proof` | Write a one-page proof sheet beside every record PDF. |
| `--json` | Machine-readable summary on stdout (schema `colophon-variable-batch`, version `1.0`), including each record's `ok`, PDF path, receipt object/path, page count, bytes, layout, content hash, verification result and `fitPlan`. Progress stays silent. |
| `--quiet` | Suppress per-record progress lines on stderr. |

Placeholders are `{{field}}` in the template (optional whitespace inside the
braces; field names use letters, digits, `_`, `.` or `-`, starting with a letter
or `_`). Every substituted value is HTML-escaped, so data cannot inject markup.
All placeholders must exist on every record or the run fails before launching a
browser. CSV/JSON blank lines are ignored; CSV header names must be unique and
non-empty; JSON records must be flat objects. Malformed data, a missing field,
or more than 500 records fails loudly before any browser work (exit 1 for data
errors; exit 2 for bad invocation/missing files). Output files are named
`<template-basename>-001.pdf`, `-002.pdf`, ... (zero-padded to at least three
digits), so a data field can never choose a path. Scratch HTML for each record is
written beside the template (so relative local assets resolve like a normal
conversion of the template) and removed after the run. A record whose
conversion or verification fails is reported in the summary and exit status 1;
the remaining records still convert.

## `colophon acid [options]`

Runs the public, versioned Paged Media Acid Test corpus
([ACID.md](ACID.md)) through one warm browser and publishes per-engine/profile
scorecards with a pinned environment and exact pass/fail/skip reasons. The
corpus is generated deterministically in `src/acid-corpus.js` (schema
`colophon-paged-media-acid`, versioned, hashed; bundled fonts are OFL and
shipped under `assets/fonts/`).

```bash
colophon acid                              # run all cases, summary on stderr
colophon acid --scorecard-dir acid-out     # write scorecard.json + SCORECARD.md
colophon acid --markdown acid.md --json    # Markdown file + JSON on stdout
colophon acid --profile einvoice --json    # validator-gated: skips without veraPDF + Mustangproject
colophon acid --emit corpus/ --list        # emit corpus files + manifest, then list
```

| Option | Description |
|---|---|
| `--list` | List corpus cases (`id`, category, engines, profile, hazards; `planned` marker when a case is planned) and exit without launching a browser. With `--json`, prints the corpus manifest (`schema`, `version`, `hash`, `cases`, `file` names). |
| `--emit <dir>` | Write the public corpus (`<id>.html` for every case plus `manifest.json`) into `<dir>` and exit without launching a browser. With `--json`, prints the manifest. |
| `--case <ids>` | Run only these exact case ids (comma-separated); unknown ids exit 2. |
| `--category <names>` | Run only these categories: `modern-css`, `paged-media`, `international`, `standards`, `security`, `scale` (comma-separated). |
| `--engine <names>` | Run only these engines: `section`, `flow` (comma-separated). |
| `--profile <names>` | Run only these profiles: `web`, `document`, `accessible`, `archive`, `archive4`, `accessible2`, `print`, `einvoice` (comma-separated). |
| `--limit <n>` | Run only the first N selected runs (positive integer). |
| `--validator <path>` | veraPDF-compatible CLI for the validator-gated `archive4`/`accessible2`/`einvoice` cases (default: `COLOPHON_VERAPDF` or `verapdf` on PATH). |
| `--facturx-validator <path>` | Mustangproject-compatible CLI for the `einvoice` case (default: `COLOPHON_MUSTANG` or `mustang` on PATH). |
| `--pdfx-validator <path>` | Optional external PDF/X validator for `print` cases. |
| `-o, --out <dir>` | Keep converted PDFs in `<dir>` for inspection (`-` is rejected; this is a directory). |
| `--scorecard-dir <dir>` | Write `scorecard.json` and `SCORECARD.md` into `<dir>` (created if needed). |
| `--markdown <file>` | Write the Markdown scorecard to `<file>`. |
| `--strict` | Make known-gap failures fail the exit code as well (skips remain skips). |
| `--json` | Machine-readable scorecard JSON on stdout (progress stays on stderr). |
| `--quiet` | Suppress per-run progress lines. |

**Exit codes:** default `0` unless there is an unexpected failure, a fatal
prerequisite error (Chromium unavailable or failed to launch), or `--strict`
with any failure; `1` for those; `2` for bad invocation or an unknown filter.
Known-gap failures are reported as `fail` with `knownGap: true` and a reason but
do not fail the default exit code. Skips — missing external prerequisites
(veraPDF for `archive4`/`accessible2`/`einvoice`, Mustangproject for
`einvoice`, or Chromium) — always carry a reason and do not fail the exit code
by themselves, except a missing/unlaunchable Chromium which is fatal (`1`)
while still producing an all-skip scorecard. A run with only pre-skipped cases
needs no Chromium and exits `0`.

`--scorecard-dir` JSON schema is `colophon-acid-scorecard` version `1.0`; the
environment block records Colophon, Node, platform/OS, Playwright pin/installed/
exact flag, Chromium executable basename and version, and validator name/version
or why it is unavailable. See [ACID.md](ACID.md) for the corpus catalog,
known gaps, scorecard fields, and CI integration. The canonical corpus coverage
table lives there, not here.

## `colophon doctor`

Checks Node (>= 20), the exact Playwright pin versus the installed package,
Chromium discovery, and optional ffmpeg. Required failures exit 1.

```bash
colophon doctor
colophon doctor --json
```

Chromium discovery order: `COLOPHON_CHROMIUM` (legacy `TYMPAN_CHROMIUM` is read
too), then the Playwright cache. The pin check requires `playwright` in
`package.json` to remain exact (no `^` or `~`).

## `colophon preview <input>`

Starts a loopback-only server with the page-layout inspector. Each detected
section gets a paper-sized sheet showing the section rendered at print width,
page and margin boxes, the printable text area, break decisions (section
boundary, scale reason, content end, next-section break), overflow and clipping
overlays, and the same findings `lint` would print. The side panel shows the
predicted tag/reading-order list, source-to-page mapping, break decisions, and
findings linked to the DOM nodes that cause them; selecting a finding,
reading-order row, box, or source-map entry highlights its DOM node and sheet
box. Saving the source re-measures it.

- Conversion options apply (including `--profile`, layout, background, margins).
- `--port <n>`: default `4319`; `0` picks a free port.
- `--trace <file>`: write the layout inspector trace (JSON) for the current
  measurement; it is refreshed whenever preview re-measures. The preview page
  also serves the current trace at `/trace` (the "Export trace" link).
- Binds to `127.0.0.1` only; no network is required.

The inspector rides the printer's existing clean-template measurement pass
(section layout), not a separate layout engine. Its tag view is the predicted
PDF structure tag and source reading order; the finished PDF's tag tree is
Chromium's at print time. The shrink shown is the printer's initial estimate.
The converter still proves the final page count by printing and counting.

## `colophon lint <input...>`

Converts with the same flags and reports findings about layout and source, with
per-page fill and geometry measurements. It never rasterizes.

- `--strict`: treat warnings and notes as failures.
- `--a11y`: add source accessibility rules (missing lang/alt/labels, contrast,
  heading outline, generic links, headerless tables).
- `--target-fill <0..1>`: fill floor for section layout (default `0.7`; `0`
  disables the rule).
- `-o, --out <dir>`: keep generated PDFs for review.
- `--json`: machine-readable findings on stdout.
- Exit code: 0 unless errors (or any finding under `--strict`), then 1.

Finding rules and severity semantics are documented in
[ACCESSIBILITY.md](ACCESSIBILITY.md) and [CONCEPTS.md](CONCEPTS.md).

## `colophon bytes <input...>`

Converts with the same flags and audits the produced PDF's on-disk bytes into
images, fonts, content, forms, metadata, other, and structure buckets. It
names where the weight is; it does not judge. `--json` emits the object listing.
Exit code 1 only if a conversion failed.

## `colophon test <input...>`

Pixel-golden regression:

- `--update`: record/refresh page baselines.
- `--golden <dir>`: baseline directory (default `.colophon/golden`).
- `--tolerance <0..1>`: allowed share of differing fingerprint cells (default `0.02`).
- `--diff`: write a side-by-side PNG (baseline | current | differing cells) for each differing page under `<golden>/diff/<input>/pNNN.png`.
- `-o, --out <dir>`: keep generated PDFs for review.
- `--json`: machine-readable report.

A shrinking document fails as a stale baseline; a geometry change is reported
as such. In CI, adopted-but-never-compared baselines fail the run so a green
build cannot hide missing golden coverage.

## `colophon serve`

Starts the HTTP API. See [SERVE.md](SERVE.md) for routes, job options, retention,
durable state, and deployment notes.

```bash
COLOPHON_KEYS="key_live_abc:acme" colophon serve --port 8080
colophon serve --state-dir /var/lib/colophon
colophon serve keys add key_live_abc:acme --state-dir /var/lib/colophon
colophon serve keys list --state-dir /var/lib/colophon
colophon serve keys revoke <key|hash-prefix> --state-dir /var/lib/colophon
```

Flags: `--host`, `--port`, `--concurrency`, `--offline`, `--state-dir`. `--host`
defaults to `127.0.0.1` (env `COLOPHON_SERVE_HOST`); the Docker image passes
`--host 0.0.0.0`. With no keys configured and no stored keys, the server refuses
to start.

## Environment variables

| Variable | Meaning |
|---|---|
| `COLOPHON_CHROMIUM` | Path to a Chrome/Chromium executable (legacy `TYMPAN_CHROMIUM` accepted) |
| `COLOPHON_VERAPDF` | veraPDF-compatible validator CLI for PDF 2.0 claims, the einvoice `3b` gate, and Acid Test standards cases (legacy `TYMPAN_VERAPDF` accepted) |
| `COLOPHON_MUSTANG` | Mustangproject-compatible Factur-X validator CLI/JAR for the einvoice profile and Acid Test (legacy `TYMPAN_MUSTANG` accepted) |
| `COLOPHON_PDFX_VALIDATOR` | Optional external PDF/X validator CLI for print output and Acid Test (legacy `TYMPAN_PDFX_VALIDATOR` accepted) |
| `COLOPHON_KEYS` | `key:tenant` pairs for `serve` (legacy `TYMPAN_KEYS` accepted) |
| `COLOPHON_SERVE_HOST` | Bind address for `serve` (default `127.0.0.1`; `--host` overrides) |
| `COLOPHON_SERVE_CONCURRENCY` | Jobs in flight (legacy `TYMPAN_SERVE_CONCURRENCY` accepted) |
| `COLOPHON_SERVE_STATE_DIR` | Durable state directory (legacy `TYMPAN_SERVE_STATE_DIR` accepted) |
| `COLOPHON_REAL_DECK` | Real deck path for `npm run smoke:real` (legacy accepted) |
| `COLOPHON_REAL_PROBE` | Probe text for `npm run smoke:real` (legacy accepted) |
| `CI` | Standard CI flag; enables the golden-baseline guard in `colophon test` |

The new `COLOPHON_*` name always wins when both are set. See
[MIGRATION.md](MIGRATION.md).
