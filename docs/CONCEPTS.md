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
shrinks. Page numbers, running footers, TOC generation, and document outlines
are supported.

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
`web`, `document`, `accessible`, `archive`. Profiles set only the flags that
define the contract and compose with presets. Explicit flags always win.

| Profile | Defaults | Current promise |
|---|---|---|
| `web` | none | Default conversion, no standards claim |
| `document` | `flow`, `pageNumbers` | Flowing document with page numbers |
| `accessible` | `flow`, `tagged` | Tagged output with deterministic `/Lang`, title-bar preference, XMP, PDF/UA-1 identifier |
| `archive` | `flow`, `pdfa` | PDF/A-2b-shaped output with sRGB OutputIntent and pdfaid XMP |

`accessible` and `archive` are separate profiles because the pinned validator
model rejects a single XMP packet carrying both the PDF/A-2 identification and
the PDF/UA-1 identifier (measured; see [STANDARDS.md](STANDARDS.md)). They
cannot be combined by flags today; combining them is a roadmap item.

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
- **Page budget:** when `maxPages` / `--max-pages N` is set, the finished PDF
  must not exceed N pages. The budget is an assertion, not an auto-fit. An
  over-budget render fails, and the receipt records both actual pages and the
  limit.
- **Quality:** fill ratio, shrink factor, underfilled pages, stranded headings,
  split keep-together blocks. Quality is reported, not silently corrected.

A conversion that fails verification exits non-zero from the CLI and is marked
failed in a batch report. A receipt is still written when requested: failed
receipts are the ones a developer needs most.

> Shipped (0.10.0): `applyPageBudget()` in `src/verify.js`, `maxPages` /
> `--max-pages`.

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

The measured validator results and the honest limits are in
[STANDARDS.md](STANDARDS.md). PDF/UA-2, PDF/A-4, PDF/X-4/X-6, and
Factur-X/ZUGFeRD are roadmap work, not shipped claims.

## 9. Render receipt and proof sheet

A **render receipt** is the deterministic JSON record of a conversion. It
contains:

- product and engine identity;
- input label and content hash;
- output file basename, exact SHA-256, byte size, and page count;
- profile, layout, quality rollup, and standards tails applied;
- checks (verification, page budget, standards tails);
- warnings (blocked requests, broken images, accessibility findings, quality
  flags);
- the raw verification object;
- a deterministic timestamp (the fixed epoch, unless `meta.renderedAt` is set
  explicitly).

A **proof sheet** is a separate one-page A4 PDF built from the receipt. It is
never appended to the artifact, so it cannot disturb page budgets, printed
design, or conformance claims. It states its own scope plainly: it records
Colophon's checks, not a third-party conformance certificate.

> Shipped (0.10.0): `src/receipt.js`, `--receipt`, `--proof`. See
> [RECEIPT.md](RECEIPT.md).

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

## 10. Security and trust boundaries

The working rule is: **an HTML document is untrusted input, even when a human
picked it.** The request gate blocks non-top-level `file://` reads and
private/link-local/metadata network targets by default. `--offline` blocks all
network access; `--allow-net <host>` permits selected hosts. The HTTP service
accepts `html` or `url`, never server file paths, and the server — not the
client — owns the network policy.

See [SECURITY.md](SECURITY.md) for the full model and its current limits.

## 11. Concept-to-implementation map

| Concept | Status | Canonical implementation |
|---|---|---|
| Clean template / print-CSS defeat | Shipped | `src/template.js`, `src/pipeline.js` |
| Section (sheet) layout + closed-loop shrink | Shipped | `src/pipeline.js` |
| Flow layout, auto chooser, fill policy | Shipped | `src/flow.js`, `src/auto.js` |
| TOC, running footer, outline | Shipped | `src/toc.js`, `src/flow.js`, `src/finalize.js` |
| Presets | Shipped | `src/presets.js` |
| Contract profiles | Shipped (0.10.0) | `src/profiles.js` |
| Page budget assertion | Shipped (0.10.0) | `src/verify.js`, `src/pipeline.js` |
| Tagged output (PDF/UA-1-shaped) | Shipped, measured | `src/tagged.js` |
| PDF/A-2b output | Shipped, measured | `src/tagged.js`, `assets/icc/` |
| Verification / quality metrics | Shipped | `src/verify.js`, `src/metrics.js` |
| Capture bundle + offline replay | Shipped (0.10.0 line) | `src/bundle.js` |
| Lint and accessibility audit | Shipped | `src/lint.js`, `src/a11y.js` |
| Size audit, minify, stamp, split | Shipped | `src/bytes.js`, `src/minify.js`, `src/stamp.js`, `src/split.js` |
| Visual golden regression | Shipped | `src/golden.js` |
| Preview and local UI | Shipped | `src/preview.js`, `src/ui/server.js` |
| HTTP service + durable single-machine state | Shipped (spike with seams) | `src/serve.js`, `src/serve-state.js` |
| Render receipt + proof sheet | Shipped (0.10.0) | `src/receipt.js` |
| Deterministic metadata | Shipped | `src/finalize.js` |
| Security request gate | Shipped | `src/security.js`, `src/assets.js` |
| PDF/UA-2, PDF/A-4, PDF/X, Factur-X | Planned | [ROADMAP.md](ROADMAP.md) |
| Capture bundle and replay | Shipped (0.10.0 line) | [BUNDLE.md](BUNDLE.md) |
| Page-budget fitting strategies | Planned | [ROADMAP.md](ROADMAP.md) |
| Paged Media Acid Test | Planned | [ROADMAP.md](ROADMAP.md) |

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
  the screen composition with print CSS stripped by design.
- Determinism is scoped to a pinned runtime; a live URL is a moving input.
- PDF/A and PDF/UA claims depend on the source's content and fonts too; exotic
  color spaces, JPEG 2000, or unembedded fonts can produce validator findings
  even when the tail is correct. Always validate the actual artifact for
  high-stakes use; the receipt records Colophon's checks, not a third-party
  certificate.
