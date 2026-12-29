# Troubleshooting

Start with `colophon doctor` and, for a specific document, `colophon lint <input> --a11y`.
Most failures fall into one of the categories below.

## Environment and engine

**`Chromium not found. Run npx playwright install chromium, or point COLOPHON_CHROMIUM at a chrome executable.`**

Install Chromium with `npx playwright install chromium`, or set
`COLOPHON_CHROMIUM` (legacy `TYMPAN_CHROMIUM`) to a Chrome/Chromium binary.
Run `colophon doctor`.

**`COLOPHON_CHROMIUM (or legacy TYMPAN_CHROMIUM) points to a missing file: ...`**

The environment variable is set to a path that does not exist. Fix or unset it.

**`playwright pin ... must be exact-pinned (no ^/~)`**

`package.json` must pin `playwright` exactly. Use the repository checkout (the
package ships exact `1.63.0`); if you edited the dependency, use a version
without `^`/`~`.

**`playwright installed ... !== pin ...`**

Run `npm install` (or `npm ci`) so the installed package matches the pin.

**`colophon doctor` says ffmpeg is missing**

Informational only; ffmpeg is used by the demo-GIF asset script. Conversions
do not need it.

## Conversion and verification

**`verification failed`**

The CLI exits 1. Run with `--json` or read the receipt / stderr for the actual
reason:

- **blank page(s)** — flow produced an empty sheet; check forced breaks,
  oversized figures, or print CSS on a container.
- **clipped page(s)** — content extends beyond the printable page edge.
- **content Npx wider than the column** — an element overflows horizontally in
  flow mode; fix the source width or `--content-width`.
- **probe text not found on the last page** — `--probe` did not match the
  extracted last-page text. Probes are case-insensitive and whitespace-flexible;
  make sure the text is genuinely on the last page.
- **page budget exceeded** — the finished PDF is longer than `--max-pages N`
  even after the bounded fit plan. The result/receipt records the chosen
  strategy, scale, attempts, and per-section overflow reasons; shorten content,
  supply a compact `--fit-template`, or raise the budget. The plan never
  shrinks below the readable floor (scale 0.9).
- **page count mismatch** — section mode expected one page per section/TOC; a
  spill page escaped the shrink loop. Inspect the output and run `colophon lint`.

To diagnose layout quality:

```bash
colophon lint statement.html --a11y
colophon preview statement.html
colophon report.html --flow --json
```

**`--max-pages requires verification: remove --no-verify ...` (library) or `--max-pages requires verification; remove --no-verify` (CLI)**

A page budget needs a page count. Remove `--no-verify` / set `verify: true`.

**`--tagged and --pdfa cannot combine...` / `--profile archive --tagged` / `--profile accessible --pdfa`**

The pinned PDF 1.7 validator model rejects one XMP packet carrying both
identifications. Choose one PDF 1.7 claim per artifact: `--profile accessible`
or `--profile archive`, or run two conversions. For the PDF 2.0 combined claim,
use `--profile archive4 --tagged2`; both validator runs must pass.

**`--pdfa4`, `--pdfa4e`, `--tagged2`, and mixed-generation claim errors**

The PDF 2.0 claims mix only with each other: `--pdfa4`/`--pdfa4e` + `--tagged2`
is allowed; `--pdfa` + `--pdfa4`/`--pdfa4e`, `--tagged` + `--tagged2`,
`--pdfa4`/`--pdfa4e` + `--tagged`, and `--pdfa` + `--tagged2` are refused.
`--pdfa4e` and `--pdfa4f` contradict each other (pick 4e or 4f). Attachments
(`--attach`) require `--pdfa4`/`--pdfa4e`/`--pdfa4f` or `--tagged2`; under
`--pdfa4` they select PDF/A-4f automatically (explicit `--pdfa4f` is
compatible; explicit `4` conformance with attachments is rejected). Under
`--pdfa4e`/`--profile archive4e` attachments are engineering-file Associated
Files with the required `AFRelationship` (CLI files use `/Source`).

**PDF 2.0 validator gate failed / validator not found**

PDF/A-4/4f/4e and PDF/UA-2 claims are fail-closed. Colophon runs `verapdf -f
4|4f|4e|ua2 --format xml <artifact>` (or the binary named by `--validator` /
`COLOPHON_VERAPDF` / `TYMPAN_VERAPDF`) and fails verification (CLI exit 1) when
the binary is missing, times out, returns an unexpected exit code, produces an
unparseable report, reports non-compliance, or when the structural preflight
fails. The artifact is still written for diagnosis. Read
`standardsValidation.error` and `standardsValidation.findings` (or `--json` and
the receipt): each finding names the specification, clause, test number, and
context. Install veraPDF 1.30+, fix the reported rule or source, and re-run.
`--no-verify` does not skip this gate when a PDF 2.0 claim is requested. For a
combined claim both flavours must pass.

**`--tagged applies to --flow only...` / `--pdfa applies to --flow only...` / PDF 2.0 flow-only errors**

Tagged and PDF/A tails are applied to a single finished flow print. Use
`--flow` (profiles `accessible`, `archive`, `archive4`, `archive4e`, and
`accessible2` set flow for you). Do not combine them with `--layout deck`.

**`--email is section-mode only: pass --flow without --email`**

The email variant is built from section mode only. Drop `--email` with a flow
profile, or use the default section layout.

**`--flow and --layout auto contradict each other; pass just one` / `--profile ... requires flow layout; it cannot combine with --layout auto`**

Flow-forcing profiles (`document`, `accessible`, `archive`, `archive4`,
`archive4e`, `accessible2`) and the flow presets (`report`, `book`, `contract`)
cannot be paired with `--layout auto`. Use `--flow` (or no layout flag) or drop
the profile/preset.

**`--fill tight applies to --flow only` / `--page-numbers applies to --flow only`**

These flags are flow-only. Add `--flow` / `--layout flow`, or remove them.

**`--preset must be one of deck|report|book|invoice|contract` / `unknown preset`**

Check the spelling. Presets are `deck`, `report`, `book`, `invoice`, `contract`.

**`--profile must be one of web|document|accessible|archive|archive4|archive4e|accessible2|print|einvoice` / `unknown profile`**

Check the spelling. Profiles are `web`, `document`, `accessible`, `archive`,
`archive4`, `archive4e`, `accessible2`, `print`, and `einvoice`.

**`watermark: text is required (non-empty)`**

`--watermark ""` is rejected before launch; pass non-empty text.

**`--max-pages expects a positive integer`**

Use an integer >= 1.

**`--fit-template requires --max-pages` / `--fit-slot requires --fit-template` / `--fit-template not found`**

Fit options only act as part of a page budget. Pass `--max-pages N`, and check
the template path. The template must contain the slot marker exactly once
(default `<!-- colophon-slot -->`).

**`fit options require maxPages` / `fit.alternateTemplate must contain the slot marker exactly once` (library)**

`fit` is a page-budget strategy object. Pass `maxPages`, and include the slot
marker exactly once in `alternateTemplate` (or set `fit.slot` to your marker).

**`malformed / unknown option` / `missing value for --flag`**

CLI invocation error (exit 2). Run `colophon --help`; quoted values containing
spaces and flag values starting with `-` need care (use `--flag=value`).

## Inputs, assets, and networking

**`no files match: ...`**

A quoted glob matched nothing. Check the path and quoting; a pattern matching
nothing is an error, not a silent skip.

**`input not found` / `input is not a file` / `Output directory not found`**

Fix the path. `-o` directories are created when the path ends in a separator or
when several inputs are given; the library checks that the output parent
directory exists before launching.

**Images missing / blank, `blocked-request` warnings, `broken-asset` lint errors**

The request gate blocks non-top-level `file://` and private/metadata network
targets. Local sibling images are inlined; other local files stay blocked.
Remote assets need network access (not `--offline`). To allow a private host
you trust, use `--allow-net host` (CLI) or `allowNet` (library); for the HTTP
service, the server owns the policy.

**`cannot load local file` / relative assets fail**

Run from the document's directory, or pass the file path with its relative
assets in place. stdin inputs resolve relative references in the current
directory.

**Text/visual differences from the browser**

Colophon prints the screen composition with the source's runtime print CSS
removed. Content that exists only under `@media print` will not appear.
Fonts not available in the runtime fall back; embed fonts in the source for
consistency.

## Receipts, proof sheets, and goldens

**Receipt path problems**

With several inputs, `--receipt` must be a directory (existing or ending in a
separator); a file path is only valid for a single input. Parent directories
for a single-input receipt path are created.

**`--proof needs a file output; it cannot combine with '-o -'`**

Write to a file path (not stdout) when asking for a proof sheet.

**`colophon test` fails with a diff**

Inspect the generated PNG/diff. If the change is intended, run `--update` and
commit the baselines. A shrinking document reports a stale baseline; a format
or orientation change reports geometry changed.

**`colophon test` in CI fails with baselines were ADOPTED, not compared**

Record and commit baselines locally first:

```bash
colophon test "reports/*.html" --update
git add .colophon/golden
```

**A receipt was not written when conversion threw**

Receipts are written after a conversion result exists (including failed
verification). If conversion throws before producing a master (bad input,
environment failure), there is no artifact to hash; fix the error and re-run.

**A receipt's timestamp is 2000-01-01**

That is intentional: receipts are deterministic by default. Pass
`meta.renderedAt` in the library API if you need a wall-clock record.

## Lint and accessibility

**`a11y-*` findings**

These are source findings. Fix `lang`, alt text, labels, contrast, heading
structure, link names, or table headers. Use `--strict` to make them fail CI.

**Tagged output still has validator findings**

See [STANDARDS.md](STANDARDS.md): the PDF/UA-1 path has known engine residue
(rule 7.1 page fill/clip), and source authoring affects semantics. The PDF 2.0
claims (`pdfa4`/`pdfa4e`/`tagged2`) run the external validator gate during conversion and
record the exact findings in `standardsValidation` and the receipt. Colophon
does not synthesize tags or hide validator findings; run the validator on the
final artifact and review.

## Serve

**`no API keys configured. Set COLOPHON_KEYS=...`**

Provide `COLOPHON_KEYS` (or add a key with `--state-dir`), e.g.
`COLOPHON_KEYS="key_live_abc:acme" colophon serve`.

**401 every request**

Check the `Authorization: Bearer <key>` header. Keys are tenant-paired; stored
keys require the state dir the server is using.

**404 for a job you created**

The job belongs to another tenant or has expired/been deleted. Jobs are
retained for 15 minutes by default.

**State dir missing after restart**

Pass `--state-dir` (or set `COLOPHON_SERVE_STATE_DIR`) consistently. Without
it, state is in memory/temp directories only.

## UI and preview

**`refused: run colophon-ui and use the URL it printed`**

Open the tokenized URL printed by `colophon-ui`; every route requires the
per-session token and a valid Host header. It binds to loopback only.

**Preview port in use**

Pass `--port 0` to pick a free port.

**Preview `--trace` did not write / trace JSON is empty**

`--trace <file>` expects a file path (not a directory) and writes after the
initial measurement; the preview server also prints `trace not written: ...`
if the path cannot be written. The page's "Export trace" link and `GET /trace`
serve the current trace; `GET /trace` answers 404 until the first measurement
completes. The inspector models section-layout sheet previews, so a report with
no inspector data means no measurement was produced yet.

## Docs and contribution

**`npm run docs:check` fails**

Read the reported file/link. Required docs live in `scripts/check-docs.mjs`;
internal links must resolve; current-facing docs must not mention the former
Tympan name except in the allowlisted history/migration/ADR files. Fix the doc
or the check if the rule is intentionally changing.

If a problem is not covered here, reproduce with the smallest HTML fixture,
run with `--json`, and attach: Colophon version, `colophon doctor --json`,
the exact command/options, the receipt JSON (if any), and the lint output.
