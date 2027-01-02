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
colophon invoice <data.json|data.html> [options]  # author Factur-X CII XML
colophon verify-receipt <receipt.json> --pdf <file>  # verify a receipt offline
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
| `1` | Conversion, verification, lint (`--strict`), test, acid (unexpected failure, fatal prerequisite, or `--strict` failure), receipt verification mismatch, or serve startup failure |
| `2` | Bad invocation: unknown flag, missing value, contradictory options, missing input, missing required files, bad acid filter |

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
| `--page-footer <text>` | none | Flow-only running footer in the bottom margin; supports `{page}`, `{pages}`, and `{title}` placeholders (`{title}` uses `--title` or the source `<title>`; page placeholders are print-engine counters) |
| `--page-header <text>` | none | Flow-only running header in the top margin; supports `{page}`, `{pages}`, and `{title}` placeholders (`{title}` uses `--title` or the source `<title>`; page placeholders are print-engine counters) |
| `--skip-first-page-header` | off | With `--flow --page-header`: omit the running header on page 1 |
| `--preset <deck\|report\|book\|invoice\|contract>` | none | Document-furniture defaults; explicit flags win |
| `--profile <web\|document\|accessible\|archive\|archive4\|archive4e\|accessible2\|print\|einvoice>` | `web` | Contract profile; see [PROFILES.md](PROFILES.md) |
| `--max-pages <n>` | none | Page budget: fit a bounded plan (readable shrink ladder to 90%, reflow to flow, optional alternate template) and fail verification only if still over N pages; requires verification |
| `--fit-template <file>` | none | With `--max-pages`: alternate HTML template used as the last-resort fit strategy. Must contain the slot marker exactly once |
| `--fit-slot <text>` | `<!-- colophon-slot -->` | With `--fit-template`: the slot marker text replaced by the document content |
| `--email` | off | Also emit an image-downscaled `-email.pdf` variant (section mode only) |
| `--outline` | off | Add PDF bookmarks (section mode at print time; flow mode mapped from the text layer) |
| `--tagged` | off | Flow-only tagged tail (PDF/UA-1-shaped; see [STANDARDS.md](STANDARDS.md)) |
| `--pdfa` | off | Flow-only PDF/A-2b-shaped tail (sRGB OutputIntent + pdfaid XMP) |
| `--pdfa4` | off | Flow-only PDF 2.0 path + PDF/A-4 claim (PDF/A-4f when attachments are supplied); requires a passing veraPDF `4`/`4f` gate |
| `--pdfa4f` | off | Claim PDF/A-4f explicitly (embedded files), with the same fail-closed `4f` gate |
| `--pdfa4e` | off | Claim PDF/A-4e engineering conformance (`pdfaid:conformance E`, embedded fonts, engineering-file Associated Files with `AFRelationship`); source HTML `data-engineering-model` references to local `.u3d`/`.prc` files become 3D annotations with `/AFRelationship /Source`; requires a passing veraPDF `4e` gate |
| `--tagged2` | off | Flow-only PDF 2.0 tagged path + PDF/UA-2 claim; requires a passing veraPDF `ua2` gate |
| `--attach <file>` | none | With `--pdfa4`/`--pdfa4f`/`--pdfa4e` or `--tagged2`: embed a file as an Associated File (repeatable). Under `--pdfa4`, attachments select PDF/A-4f; under `--pdfa4e` CLI engineering files use `/AFRelationship /Source` |
| `--validator <path>` | `verapdf` | veraPDF-compatible CLI used by the PDF 2.0 and einvoice (`3b`) gates (default: `COLOPHON_VERAPDF` or `verapdf` on PATH) |
| `--print` | off | Flow-only PDF/X print output (same as `--profile print`): `GTS_PDFX` output intent, bleed/trim/crop marks, built-in preflight |
| `--pdfx <X-4\|X-6>` | `X-4` with print | PDF/X standard; `X-6` writes a `%PDF-2.0` header |
| `--bleed <inches>` | `0.125` with print | Bleed per side in inches (`0` to `2`); expands MediaBox and sets BleedBox/TrimBox |
| `--crop-marks` / `--no-crop-marks` | marks on with print | Draw or omit the DeviceCMYK crop marks outside the bleed area |
| `--icc-profile <file>` | vendored sRGB | Custom ICC output profile (validated header: `acsp`, RGB/CMYK/GRAY); embedded in the output intent |
| `--spot-color <Name:c,m,y,k:#rrggbb>` | none | Map an exact RGB color to a PDF Separation spot color (repeatable; CMYK channels 0..1 or 0..100). Matching `rg`/`RG` operators are rewritten; unused colors are preflight warnings |
| `--impose <COLSxROWS\|booklet>` | none | Flow-only print imposition: fixed N-up grid (`COLSxROWS`, sides 1..4, row-major from top-left) or `booklet` saddle-stitch spreads (source page count must be a multiple of 4). Places trim-size pages 1:1 on press sheets with configurable gutter and per-page crop ticks; bleed/trim/media boxes stay coherent on every press sheet |
| `--gutter <inches>` | `0.125` with `--impose` | Gutter between placed trim pages in inches (`0` to `2`); requires `--impose` |
| `--einvoice` | off | Flow-only Factur-X/ZUGFeRD e-invoice on the PDF/A-3b archival path (same as `--profile einvoice`); requires `--einvoice-xml` or `--invoice-data` |
| `--einvoice-xml <file>` | none | CII `CrossIndustryInvoice` XML file embedded as the invoice attachment (`factur-x.xml`, `/AFRelationship /Alternative`). Conformance is inferred from the guideline URN |
| `--invoice-data <file>` | none | With `--flow` einvoice output: structured invoice data (`.json` or `.html` with `data-invoice` attributes and a `data-invoice-lines` table) used to author the embedded CII XML at the `MINIMUM` or `EN 16931` level. Cannot combine with `--einvoice-xml`; validation runs before any browser work |
| `--einvoice-conformance <level>` | inferred | Override the Factur-X level: `MINIMUM`, `BASIC WL`, `BASIC`, `EN 16931`, `EXTENDED`, `XRECHNUNG`; generated invoice data supports `MINIMUM` and `EN 16931` |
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
| `--probe <text>` | none | Text that must appear on the last page (case-insensitive, whitespace-flexible, NFKC + RTL visual-order aware) |
| `--content-threshold <n>` | `1` | Minimum share (`0` to `1`) of the reader-visible letters and digits required in the PDF |
| `--page-timeout <ms>` | `120000` | Give up on a page whose scripts have not let it settle. `0` waits forever |
| `--no-content-check` | off | Skip the HTML-vs-PDF text completeness check |
| `--allow-missing-assets` | off | Report a missing local stylesheet or image without failing the run |
| `--show-hidden` | off | Also print sections the page hides, such as inactive tabs, and keep elements its print CSS would hide |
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

- `document`, `accessible`, `archive`, `archive4`, `archive4e`, `accessible2`, `print`, and
  `einvoice` set `flow: true`. They do not combine with `--layout deck`; that
  exits 2 with a clear error.
- `accessible` and `archive` cannot be combined: the pinned PDF 1.7 validator
  build rejects one XMP packet carrying both the PDF/A-2 and PDF/UA-1
  identifications. Passing `--tagged` with `--pdfa` (or `--profile archive
  --tagged`) exits 2.
- The PDF 2.0 claims mix only with each other: `--pdfa4`/`--pdfa4e` +
  `--tagged2` is allowed and both veraPDF flavours must pass; `--pdfa` +
  `--pdfa4`/`--pdfa4e`, `--tagged` + `--tagged2`, `--pdfa4`/`--pdfa4e` +
  `--tagged`, and `--pdfa` + `--tagged2` exit 2. `--pdfa4e` and `--pdfa4f`
  contradict each other (pick one conformance), and print/einvoice refuse the
  PDF/A-4 claims.
- `--attach` requires `--pdfa4`/`--pdfa4f`/`--pdfa4e` or `--tagged2` (or
  `--profile archive4` / `archive4e` / `accessible2`), and `--pdfa4` with
  attachments claims PDF/A-4f unless 4e (`--pdfa4e` / profile `archive4e`) is
  explicit. Under 4e, CLI attachments default to `/AFRelationship /Source` and
  the tail records `pdfaid:conformance E`; the validator gate fails closed:
  missing/invalid validator or non-compliance makes verification fail and exits 1.
- On the `--pdfa4e` / `--profile archive4e` path, an element carrying
  `data-engineering-model` (for example
  `<figure data-engineering-model="models/pump.u3d">`) embeds that local
  `.u3d` or `.prc` file as a PDF 3D annotation (`/Type /3D` stream,
  `/Subtype /3D` annotation with `/3DD`, an appearance stream, and an
  Associated File with `/AFRelationship /Source`). Model paths (relative, or
  absolute inside that directory) are confined to a local HTML input's real
  directory (including symlinks), and
  capped at 16 models / 64 MiB each; unsupported extensions, missing files and
  path escapes fail the conversion. URL and service inputs have no local source
  directory, while a capture bundle snapshot carries resolved model bytes for
  replay. The annotation's 3D stream and Associated File are checked by the
  built-in 4e preflight and the fail-closed veraPDF `4e` gate.
- `--page-header <text>` applies to `--flow` only, requires a non-empty value,
  and accepts `{page}`, `{pages}`, and `{title}` placeholders (`{title}`
  resolves from `--title` or the source `<title>`; `{page}`/`{pages}` become
  print-engine page counters in the top margin). `--skip-first-page-header`
  omits the header on page 1 and requires `--page-header`; both are usage
  errors (exit 2) when misused. The resolved header (with `{title}`
  substituted; `{page}`/`{pages}` retained as per-page tokens) and skip flag
  are recorded in the result, receipt, proof sheet, and JSON report.
- `--page-footer <text>` applies to `--flow` only, requires a non-empty value,
  and accepts the same `{page}`, `{pages}`, and `{title}` placeholders
  (`{title}` resolves from `--title` or the source `<title>`; `{page}`/`{pages}`
  become print-engine page counters in the bottom margin). The resolved footer
  (with `{title}` substituted; `{page}`/`{pages}` retained as per-page tokens)
  is recorded in the result, receipt, proof sheet, and JSON report; footer
  options enter the content digest and bundle/serve allowlists.
- `--email` is section-mode only; flow profiles (`document`, `accessible`,
  `archive`, `archive4`, `archive4e`, `accessible2`) conflict with `--email` unless the
  user overrides the flags.
- `--layout auto` cannot be combined with a flow-forcing profile (`document`,
  `accessible`, `archive`, `archive4`, `archive4e`, `accessible2`, `print`,
  `einvoice`); the CLI exits 2 instead of letting auto pick a layout the profile
  cannot use.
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
- `--tagged`, `--pdfa`, `--pdfa4`/`--pdfa4e`/`--pdfa4f`, and `--tagged2` without flow exit 2.
- `--validator` sets the veraPDF-compatible CLI for PDF 2.0 claims and the
  einvoice `3b` gate; the gate records the validator name/version and exact
  findings in the receipt. A missing binary or failed validation exits 1
  (fail-closed).
- `--print` / `--pdfx` / `--bleed` / `--icc-profile` / `--spot-color` /
  `--crop-marks` / `--no-crop-marks` / `--impose` / `--gutter` (or
  `--profile print`) require `--flow`.
- `--gutter` requires `--impose`; grid sides are `1..4`; a saddle-stitch
  `booklet` requires the rendered source page count to be a multiple of 4
  (otherwise conversion fails loudly), with `foldedSheets = pages / 4` and
  `sheets = pages / 2`.
- Imposition runs after Chromium pagination: `--max-pages` budgets the source
  layout pages before imposition, while the receipt/verification output page
  count reports press sheets and `sourcePages` preserves the pre-imposition
  count.
- Print cannot combine with `pdfa`, `pdfa4`/`pdfa4e`, `tagged`, `tagged2`, `attachments`
  or `einvoice`. The built-in preflight always runs and fails verification on
  errors; when `--pdfx-validator` (or `COLOPHON_PDFX_VALIDATOR`) is configured,
  its failure is fail-closed too.
- `--einvoice` / `--einvoice-xml` / `--invoice-data` (or `--profile einvoice`)
  require `--flow`, a CII `CrossIndustryInvoice` XML source (max 16 MiB: a named
  XML file or structured JSON/HTML invoice data authored at `MINIMUM` or
  `EN 16931`) whose conformance level is inferable from the guideline URN or
  named explicitly with `--einvoice-conformance`. Einvoice cannot combine with
  `print`/`pdfx`, `pdfa`, `pdfa4`/`pdfa4e`, `tagged`, `tagged2` or `attachments`.
  veraPDF flavour `3b` (default `--validator`) and Mustangproject
  (`--facturx-validator` / `COLOPHON_MUSTANG`) are both mandatory and
  fail-closed; a missing validator fails verification with the artifact kept
  for diagnosis.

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
colophon report.html --flow --page-header 'ACME {title} — {page} / {pages}' --skip-first-page-header -o out/report.pdf
colophon statement.html --flow --max-pages 2 --receipt out/statement.receipt.json --proof
colophon statement.html --max-pages 2 --fit-template compact.html --fit-slot '<!-- colophon-slot -->' --json
colophon "docs/*.html" -o dist/ --receipt receipts/ --proof

# PDF 2.0 standards pack (validator-gated fail-closed)
colophon report.html --profile archive4 --attach data.xml --validator /opt/verapdf/verapdf
colophon report.html --profile archive4e --attach model.step --validator /opt/verapdf/verapdf
colophon model.html --profile archive4e --validator /opt/verapdf/verapdf  # data-engineering-model="pump.u3d"
colophon report.html --profile accessible2 -o out/report-ua2.pdf
colophon report.html --profile archive4 --tagged2 -o out/report-a4ua2.pdf

# Print (PDF/X-4/X-6), imposition, and e-invoice (Factur-X on PDF/A-3b)
colophon brochure.html --profile print --pdfx X-6 --bleed 0.125 --spot-color Brand:0,1,0,0:#ff0000 -o out/brochure.pdf
colophon handout.html --profile print --impose 2x2 --gutter 0.125 -o out/handout.pdf
colophon booklet.html --profile print --impose booklet --gutter 0.125 -o out/booklet.pdf
colophon invoice.html --profile einvoice --einvoice-xml invoice.xml --facturx-validator /opt/mustang/mustang.jar -o out/invoice.pdf
colophon invoice.html --profile einvoice --invoice-data invoice.json --facturx-validator /opt/mustang/mustang.jar -o out/invoice.pdf
colophon invoice invoice.json --einvoice-conformance EN_16931 -o out/factur-x.xml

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

## `colophon invoice <data.json|data.html>`

Authors a Factur-X 1.0 CII `CrossIndustryInvoice` XML document from structured
invoice data at the `MINIMUM` or `EN 16931` profile level (default `EN 16931`)
without launching a browser. Required seller, buyer, line, tax and total fields
are validated before any XML is written; totals and VAT groups are computed
with deterministic cent rounding, and supplied `lineTotal`, `taxes` or `totals`
assertions must agree with that arithmetic.

```bash
colophon invoice invoice.json -o dist/factur-x.xml
colophon invoice invoice.html --einvoice-conformance MINIMUM > dist/factur-x.xml
```

- JSON input: `{ conformance?, invoice: { number, issueDate, currency,
  typeCode?, dueDate?, buyerReference? }, seller, buyer, lines, taxes?, totals? }`.
  Dates accept `YYYY-MM-DD` or `YYYYMMDD`; currency is a 3-letter ISO code;
  lines require `description`, `quantity`, `unitPrice`, `vatRate` (optional
  `unit`, `vatCategory`, `id`, `lineTotal`). `seller` requires `name`,
  two-letter `country`, and `vatId` or `taxId` (EN 16931: `vatId` or
  `legalId`); `buyer` requires `name` and `country`. Exemption reasons,
  `deliveryDate` and the per-category rules are in [API.md](API.md).
- HTML input: an element with `data-invoice` carries `data-number`,
  `data-issue-date` (or `data-date`), `data-currency`, optional `data-type-code`,
  `data-due-date`, `data-buyer-reference`, `data-conformance` and
  `data-total-net` / `data-total-tax` / `data-total-gross` / `data-total-due`.
  Seller/buyer fields use `[data-seller]` / `[data-buyer]` (or
  `data-party="seller|buyer"`) with `data-*` attributes or child
  `[data-field]` elements, or root `data-seller-*` / `data-buyer-*` attributes.
  Lines come from `<table data-invoice-lines>` whose header cells use
  `data-field` or recognizable column names (`Description`, `Qty`, `Unit`,
  `Unit price`, `VAT %`, ...) and body rows, or from `[data-invoice-line]`
  elements with data attributes. HTML entities are decoded.
- `-o, --out <file.xml>`: write the XML to a file instead of stdout.
- `--einvoice-conformance <level>`: `MINIMUM` or `EN 16931`; overrides the
  data's `conformance` field.
- Errors: exit 2 for missing arguments/files; exit 1 for malformed or invalid
  invoice data, with the field path in the message.

The same authoring is available to conversions with `--invoice-data <file>`
(flow-only, inside the existing einvoice profile). The generated guideline URN
is inferred by the e-invoice profile and recorded in the result and receipt
(`standards.einvoice.xmlConformance` / `xmlGuideline`).

## `colophon verify-receipt <receipt.json> --pdf <file>`

Verifies a deterministic render receipt against the PDF it describes without
rendering, using the pure library helper `verifyReceipt(receipt, pdfBytes)`.
It recomputes the PDF SHA-256 and byte count and the receipt id, and checks
the schema version, status, standards claim fields, and standards validation
record for consistency. It does not run an external PDF validator.

```bash
colophon verify-receipt dist/report.receipt.json --pdf dist/report.pdf
```

| Option | Description |
|---|---|
| `--pdf <file>` | Required. Local PDF file the receipt describes. |

On success the command exits `0` and prints the verified receipt id, status,
and PDF SHA-256 to stderr. A SHA-256/byte mismatch, a tampered receipt field or
id, an invalid status/schema, or an inconsistent standards claim prints each
mismatch to stderr and exits `1`. Missing arguments or files exit `2`. See
[RECEIPT.md](RECEIPT.md) for the receipt fields and check list.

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

## `colophon-ui`

Starts the token-gated local UI on loopback (default port `4173`) and prints the
tokenized URL. It keeps single conversion, the PDF pane, and the Page inspector
+ trace tabs, and adds a **Batch conversion** screen:

- template and optional CSV/JSON drop zones (without a data file, the template
  converts once as-is);
- profile chips and an optional page budget;
- record rows with a page thumbnail, record label, queued/converting/passed/failed
  pill, page count, receipt status, and Open PDF / View receipt / Proof sheet /
  Retry / Details actions;
- a Details toggle on each record row that expands an inline panel with the
  verification summary, output size, pages/checks, receipt status and id, proof
  sheet availability, and any error;
- distinct empty, loading, and error states;
- a sticky summary bar with pass/fail/skip counts and Download all (a ZIP with
  each ready record's PDF, receipt JSON, and proof sheet PDF beside it, with a
  PDF-only fallback when receipts or proofs are unavailable, plus a deterministic
  `manifest.json` last listing template/options, included record metadata, and
  every included artifact with byte size and SHA-256);
- responsive layout: setup cards stack and rows collapse to two lines on narrow
  screens.

It also includes a **History** screen listing recent local conversions newest
first from the session store, including completed single conversions and
finished batch records:

- full-width header with product mark and connection status, plus All / Passed /
  Failed filter chips and a search field;
- a single-column card list with document icon, source name, profile badge,
  relative time, page count, verification status pill, and Open PDF / View
  receipt / Proof sheet / Retry actions;
- expandable details showing the verification summary and output size;
- an Export JSON action that downloads the current filtered/search history view
  as `colophon-history.json` through the token-gated `/history/export` route;
- a Retry failed action that re-runs every failed conversion and failed batch
  record, and a Clear history button with an in-page confirmation that removes
  all session history entries and their PDF/receipt/proof copies;
- distinct empty, loading, and error states;
- narrow-screen rows that collapse to two lines with the actions in a bottom
  row.

The browser talks only to the token-gated `/history` routes (`GET /history`,
`GET /history/export`, `/history/:id/pdf`, `/history/:id/receipt`,
`/history/:id/proof`, `POST /history/:id/retry`, `DELETE /history`,
`POST /history/retry-failed`);
the single conversion path also writes a deterministic receipt and proof sheet
beside its session PDF for the View receipt and Proof sheet actions. No new
layout engine is introduced.

It also includes a **Saved templates** screen backed by token-gated
`/templates` session-store routes:

- a full-width header with product mark and connection status, a Save current
  template action that captures the template, profile, and page budget loaded
  in the batch setup, a New template action, and a search field;
- Import JSON and Export JSON actions in the toolbar: Import JSON reads a
  local JSON file, validates every template, adds valid entries in file order
  and reports failures loudly inline; Export JSON downloads all saved templates
  as `colophon-templates.json` with their names, profiles, page budgets, and
  HTML, or is disabled when there are none;
- a single-column card list where each row shows a document icon, template
  name, profile badge, page-budget summary, a size hint, and Use in batch /
  Edit / Preview / Delete actions; rows expand to preview the first lines of
  HTML;
- distinct empty, loading, and error states;
- narrow-screen rows that collapse to two lines with the actions in a bottom
  row.

It also includes a full-screen **Template editor** for editing a saved template
or drafting a new one through the existing `/templates` routes:

- a full-width header with product mark and connection status;
- a two-column workspace with a large monospace HTML editor and live
  character/line count on the left and template settings (name, profile chips,
  page budget) on the right;
- a live placeholder scan under the editor listing unique `{{field}}` names
  with occurrence counts and inline warnings for empty or malformed placeholder
  names;
- a Revision history panel listing up to five previous versions with name,
  settings, and timestamp plus a Restore action that updates the template in
  memory through `PUT /templates/:id` while keeping the current version in
  history;
- inline validation errors, Save template, Use in batch, and Cancel actions,
  and a saved-status message after saving;
- Use in batch loads the current editor HTML, name, profile, and page budget
  into the batch setup through the existing `colophonUi.loadBatchTemplate` hook
  without requiring a save first, closes the editor, and focuses Batch
  conversion (non-empty HTML and a positive integer page budget are validated);
- distinct loading and load-error states when fetching a saved template for
  editing;
- narrow screens that stack the editor above the settings with a sticky bottom
  save/cancel bar.

Use in batch loads the saved template, profile, and page budget into the batch
setup. Editing updates the template in place with the same validation as save,
preserving its id, creation timestamp, and list position while updating its
`updatedAt` timestamp and archiving up to five previous revisions (newest
first); restoring a revision goes through the same update route and keeps the
current version in history, and deleting a template clears its revisions.
Drafting a new template creates it through
`POST /templates`. Templates live in the session store only (no files written,
no new layout engine); routes are `GET /templates`, `POST /templates`,
`GET /templates/:id`, `PUT /templates/:id`, `PATCH /templates/:id`,
`DELETE /templates/:id`, `GET /templates/export`, and `POST /templates/import`.

The browser uploads the chosen file contents as JSON; `/batch` routes in
`src/ui/server.js` validate with the same CSV/JSON parsers and `{{field}}`
substitution as `colophon batch`, then run one record per `convertMany()` job on
the existing server job queue (one warm browser, no new layout engine). Every
route requires the per-session token and a loopback Host. Request/response
shapes are documented in [API.md](API.md).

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

Flags: `--host`, `--port`, `--concurrency`, `--offline`, `--state-dir`,
`--validator`, `--facturx-validator`, `--pdfx-validator`. `--host` defaults to
`127.0.0.1` (env `COLOPHON_SERVE_HOST`); the Docker image passes `--host
0.0.0.0`. With no keys configured and no stored keys, the server refuses to
start. The validator flags configure server-owned commands for jobs that
request standards contracts; clients cannot supply validator paths, and job
reports record the standards claims and validator verdicts (including failed
gates). Job options, server-configured validators, and report fields are
documented in [SERVE.md](SERVE.md).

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
