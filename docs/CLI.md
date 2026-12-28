# CLI reference

Colophon's primary command is `colophon`. The legacy `tympan` command remains
available as an alias during the rename window. This page is the canonical CLI
reference; it reflects `bin/colophon.js` in version 0.10.0.

```bash
colophon <input...> [options]        # convert
colophon bundle <input> [options]    # convert + capture a replay bundle
colophon replay <bundle> [options]   # reproduce a bundle offline and verify it
colophon doctor [--json]             # environment / engine check
colophon serve [options]             # HTTP API
colophon preview <input> [options]   # local sheet preview
colophon lint <input...> [options]   # layout + optional a11y findings
colophon bytes <input...> [options]  # produced-PDF size audit
colophon test <input...> [options]   # pixel-golden regression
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
| `0` | Success (and verification passed, when enabled) |
| `1` | Conversion, verification, lint (`--strict`), test, or serve startup failure |
| `2` | Bad invocation: unknown flag, missing value, contradictory options, missing input |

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
| `--profile <web\|document\|accessible\|archive>` | `web` | Contract profile; see [PROFILES.md](PROFILES.md) |
| `--max-pages <n>` | none | Fail verification if the finished PDF exceeds N pages; requires verification |
| `--email` | off | Also emit an image-downscaled `-email.pdf` variant (section mode only) |
| `--outline` | off | Add PDF bookmarks (section mode at print time; flow mode mapped from the text layer) |
| `--tagged` | off | Flow-only tagged tail (PDF/UA-1-shaped; see [STANDARDS.md](STANDARDS.md)) |
| `--pdfa` | off | Flow-only PDF/A-2b-shaped tail (sRGB OutputIntent + pdfaid XMP) |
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

- `document`, `accessible`, and `archive` set `flow: true`. They do not combine
  with `--layout deck`; that exits 2 with a clear error.
- `accessible` and `archive` cannot be combined: the pinned validator build
  rejects one XMP packet carrying both the PDF/A-2 and PDF/UA-1 identifications.
  Passing `--tagged` with `--pdfa` (or `--profile archive --tagged`) exits 2.
- `--email` is section-mode only; flow profiles (`document`, `accessible`,
  `archive`) conflict with `--email` unless the user overrides the flags.
- `--layout auto` cannot be combined with a flow-forcing profile (`document`,
  `accessible`, `archive`); the CLI exits 2 instead of letting auto pick a
  layout the profile cannot use.
- `--max-pages` requires verification; `--no-verify --max-pages` exits 2.
- `--fill` only accepts non-`balanced` values in flow mode.
- `--tagged` and `--pdfa` without flow exit 2.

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

# Receipts, proof sheets, page budget
colophon statement.html --flow --max-pages 2 --receipt out/statement.receipt.json --proof
colophon "docs/*.html" -o dist/ --receipt receipts/ --proof

# Capture bundle and deterministic replay
colophon bundle brief.html -o dist/brief.pdf --bundle-out dist/brief.colophon.json
colophon replay dist/brief.colophon.json -o replay/brief.pdf --receipt replay/brief.receipt.json --proof
colophon replay dist/brief.colophon.json --json

# Diagnostics and preview
colophon lint report.html --strict --a11y
colophon preview report.html
colophon bytes report.html --flow --json
colophon test "reports/*.html" --update
```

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

Starts a loopback-only server showing one paper-sized sheet per detected
section: the section rendered at print width, the usable text area, the shrink
factor, fill line, and the same findings `lint` would print. Saving the source
re-measures it.

- Conversion options apply (including `--profile`, layout, background, margins).
- `--port <n>`: default `4319`; `0` picks a free port.
- Binds to `127.0.0.1` only; no network is required.

The shrink shown is the printer's initial estimate. The converter still proves
the final page count by printing and counting.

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
| `COLOPHON_KEYS` | `key:tenant` pairs for `serve` (legacy `TYMPAN_KEYS` accepted) |
| `COLOPHON_SERVE_HOST` | Bind address for `serve` (default `127.0.0.1`; `--host` overrides) |
| `COLOPHON_SERVE_CONCURRENCY` | Jobs in flight (legacy `TYMPAN_SERVE_CONCURRENCY` accepted) |
| `COLOPHON_SERVE_STATE_DIR` | Durable state directory (legacy `TYMPAN_SERVE_STATE_DIR` accepted) |
| `COLOPHON_REAL_DECK` | Real deck path for `npm run smoke:real` (legacy accepted) |
| `COLOPHON_REAL_PROBE` | Probe text for `npm run smoke:real` (legacy accepted) |
| `CI` | Standard CI flag; enables the golden-baseline guard in `colophon test` |

The new `COLOPHON_*` name always wins when both are set. See
[MIGRATION.md](MIGRATION.md).
