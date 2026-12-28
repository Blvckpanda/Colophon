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
│ PDF finishing & standards — src/finalize.js, src/tagged.js               │
│  fixed metadata · content /ID · keyword · Producer · outline             │
│  optional tagged tail (PDF/UA-1-shaped) · optional PDF/A-2b tail          │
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
| `src/tagged.js` | XMP builder, tagged output inspection, PDF/A-2b tail, PDF/UA-1 identifier | Claim PDF/UA-2 or PDF/A-4 |
| `src/finalize.js` | Deterministic metadata, content `/ID`, outline writer, stream dedupe, final save | Depend on wall-clock time |
| `src/verify.js` | Probe matcher, output verification, page-budget enforcement | Mutate documents |
| `src/metrics.js` | Per-page fill/shrink judgment and quality rollup | Judge flow pages with section rules |
| `src/lint.js` | Source audit, rule evaluation, reports, exit code | Rasterize |
| `src/a11y.js` | Source accessibility audit and findings | Certify WCAG conformance |
| `src/bytes.js` | Produced-PDF byte buckets and report | Decompress payloads |
| `src/minify.js` | Deterministic PDF rewrite pass | Touch page content or text |
| `src/stamp.js` | Deterministic watermark pass | Silently skip a page |
| `src/split.js` | Per-sheet artifacts from the finished master | Re-render pages |
| `src/golden.js` | Page fingerprints, baseline compare, raster harness, diff images | Need a server or port |
| `src/preview.js` | Sheet preview HTML and local measurement server | Promise the initial shrink estimate is final |
| `src/ui/server.js` | Token-gated local UI and SSE stream | Listen on non-loopback addresses |
| `src/serve.js` | HTTP API, per-tenant jobs, queue, TTL, auth, metering, durable state wiring | Accept server paths from callers |
| `src/serve-state.js` | Durable key store, job journal, meter (atomic JSON files) | Provide multi-machine coordination |
| `src/toc.js` | Deterministic Contents HTML/CSS and page estimate | Decide page numbers itself |
| `src/receipt.js` | Receipt construction, receipt JSON write, proof-sheet PDF, proof write | Modify the master PDF |
| `src/bundle.js` | Capture bundles: snapshot/network capture glue, format v1, integrity hash, engine-pin check, offline replay verification | Trust an unvalidated bundle or hit the network during replay |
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
3. Page-budget validation runs before any browser launch: a positive integer is
   required, and `verify: false` with `maxPages` is refused because there would
   be no page count to enforce against.
4. Existing validations run: PDF/A + tagged refusal, output directory existence,
   empty watermark refusal.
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

- **Flow** (`useFlow`): build a flow document with page numbers/footer/fill CSS,
  print it once (or try the bounded tight candidates 1, 0.98, 0.97), analyze
  the resulting PDF pages, optionally run TOC convergence passes (bounded at
  three), map outline targets from the PDF text layer, finalize in place,
  verify with `verifyFlow()`, and apply any page budget.
- **Section**: print the master (and optional email variant) through the clean
  template, one print per section with shrink-to-fit until the invariant holds,
  merge centered with pdf-lib, apply the deterministic tail, optional stamp /
  minify / split, verify with `verifyOutputs()`, and apply any page budget.

`layout: auto` measures all sections before branch selection and records its
decision in `layoutChoice`; the chosen branch is still section or flow.

### 3.4 Result

Both branches return a rich result: `master`, optional `email`, detection,
geometry, background, blocked requests, `contentHash`, `profile`, `layout`,
`layoutChoice`, per-page quality records, `quality`, `audit`, verification
(including `pageBudget` when set), and the pass-specific records (`toc`,
`outline`, `fillPolicy`, `minify`, `stamp`, `split`, `tagged`, `pdfa`).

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
  claim; `tagged` and `pdfa` are refused together.

`src/serve.js` allows `maxPages` in job options; standards flags and contract
profiles are not exposed through the HTTP job API yet (they remain on the
CLI/library side of the current spike).

## 6. Receipts, proof sheets, capture bundles

`src/receipt.js` is intentionally separate from the pipeline:

- `buildReceipt(result, meta)` reads the finished master, hashes it, summarizes
  the existing result/verification/quality/audit/a11y fields into checks and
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
  HTTP(S) GET response once (sanitized headers + base64 body; redirects kept as
  individual responses via `maxRedirects: 0`) and serves it from the record for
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
from client options.

### Preview and local UI

`colophon preview` reuses the printer's measurement path to render one sheet per
detected section with overlays and findings, bound to loopback. `colophon-ui`
is a token-gated localhost page with file watching, conversion, and PDF pane.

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
   unsupported flag/mode combinations exit with a usage error; validator
   residue is documented.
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
- `--tagged` and `--pdfa` cannot combine at the pinned validator build.
- Section mode's merged pages share no single structure tree; tagged output is
  flow-only.
- The deep page-layout inspector and reading-order authoring are planned; today
  `lint`, `preview`, `--receipt`, and `colophon test --diff` are the evidence
  tools.
- Receipt schema 1.0 is deterministic and unsigned. Signing/attestation layers
  (for example an external signature over the receipt JSON) are a roadmap
  consideration, not a shipped claim.
