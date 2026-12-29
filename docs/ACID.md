# Paged Media Acid Test

The **Paged Media Acid Test** is Colophon's public, versioned test corpus and
`colophon acid` runner. It turns quality claims into a repeatable scorecard: the
same generated documents are converted through the same pinned environment,
grouped by layout engine (`section`, `flow`) and contract profile (`web`,
`document`, `accessible`, `archive`, `archive4`, `accessible2`, `print`,
`einvoice`), and every pass, fail, and skip carries an exact reason.

> **Truth label:** Implemented in the 0.10.0 line. Verification status is
> tracked in [PROGRESS.md](PROGRESS.md). The generated corpus hash and
> environment pin on any published scorecard identify the measurement; a
> scorecard without its pin is not comparable.

## Quick start

```bash
# Run the full suite (needs Chromium; validator-gated profiles skip honestly
# when no veraPDF / Mustangproject is configured)
npx -y colophon-pdf acid --scorecard-dir acid-scorecard

# Machine-readable scorecard on stdout
npx -y colophon-pdf acid --json

# Inspect or publish the corpus without a browser
npx -y colophon-pdf acid --list
npx -y colophon-pdf acid --emit dist/acid-corpus

# Run a subset while iterating
npx -y colophon-pdf acid --case css-grid,paged-toc-convergence
npx -y colophon-pdf acid --category international --engine flow
```

`npm run acid` is a convenience script for the CLI command. The canonical CLI
reference (all flags and exit codes) is [CLI.md](CLI.md); library entry points
are documented in [API.md](API.md) and declared in `types/index.d.ts`.

## Corpus: schema, version, and identity

- **Schema:** `colophon-paged-media-acid` (`ACID_SCHEMA`).
- **Version:** `ACID_CORPUS_VERSION` (`1.1.1` for this revision). Bump it
  whenever a case's HTML, options, checks, or known-gap metadata changes.
- **Hash:** `acidCorpusHash()` is SHA-256 over every case's id, metadata, checks,
  and template HTML, sorted by id (first 16 hex characters). The zip-bomb gzip
  placeholder and the embedded fonts are deterministic; the hash uses the
  template HTML, so it does not drift with zlib output differences.
- **Emitted corpus:** `colophon acid --emit <dir>` writes one `<id>.html` per
  case plus `manifest.json` (schema, version, hash, and case metadata with
  `file` names). The package ships the generator and the three vendored fonts
  under `assets/fonts/` (OFL 1.1; see `assets/fonts/OFL.txt`) — Inter Variable,
  Noto Sans Devanagari, and a Noto Sans JP kana/punctuation subset — so the
  corpus is public and reproducible without network access.
- **Offline by construction:** all cases use inline data URIs or bundled font
  data, and every case except the SSRF attack runs with `offline: true`. The
  SSRF case uses literal private/metadata addresses that the request gate blocks
  before any network request.

The case definitions are generated in `src/acid-corpus.js`; the runner and
scorecard logic live in `src/acid.js`.

## Coverage

The 30 case definitions expand to per-engine runs (for example a modern CSS
case runs under both `section` and `flow`; flow-only profiles run under `flow`).

### Modern CSS (`modern-css`)

| Case id | Hazard | Engines | Checks | Expected today |
|---|---|---|---|---|
| `css-grid` | Grid | section, flow | Text marker, ≥1 page | Pass |
| `css-flex` | Flex | section, flow | Text marker, ≥1 page | Pass |
| `css-container-queries` | Container queries | section, flow | Marker revealed by a 260 px container's `@container` rule | Pass |
| `css-shadow-dom` | Shadow DOM | section, flow | Light-DOM marker; shadow-root text | **Known gap:** shadow content is not serialized by `outerHTML` |
| `css-variable-fonts` | Variable fonts | section, flow | Embedded Inter variable font renders two weights and keeps markers (whitespace-flexible for Skia Type3 glyph-spacing) | Pass |
| `css-canvas` | Canvas | section, flow | Light-DOM marker; ≥1 image XObject | **Known gap:** canvas bitmaps are not serialized into sections |

### Paged media (`paged-media`)

| Case id | Hazard | Engines / profile | Checks | Expected today |
|---|---|---|---|---|
| `paged-margin-boxes` | Margin boxes | section, flow / `web` | Body marker; source `@page @top-center` marker | **Known gap:** source `@page` rules are stripped with print CSS |
| `paged-named-pages` | Named pages | section, flow / `web` | Body marker; first page landscape from `@page wide { size: A4 landscape }` | **Known gap:** source `@page` named-page rules are stripped |
| `paged-footnotes` | Footnotes | section, flow / `web` | Body and note markers; generated `::footnote-call` marker | **Known gap:** Chromium lacks CSS GCPM footnotes |
| `paged-cross-references` | Cross-references | section, flow / `web` | Source and target markers; `target-counter()` output | **Known gap:** Chromium lacks `target-counter()` |
| `paged-toc-convergence` | TOC convergence | flow / `document` | `toc.stable === true`, Contents heading, first/last section markers, ≥2 pages | Pass when TOC converges |
| `paged-columns` | Columns | section, flow / `web` | All three column markers present | Pass |
| `paged-widows-orphans` | Widows/orphans | flow / `web` | `orphans: 3; widows: 3` paragraphs keep all markers | Pass |

### International text (`international`)

| Case id | Hazard | Engines | Checks | Expected today |
|---|---|---|---|---|
| `intl-rtl-bidi` | RTL, bidi | section, flow | Arabic RTL document with LTR markers preserved | Pass |
| `intl-cjk` | CJK | section, flow | Japanese/Chinese paragraphs with marker preserved | Pass |
| `intl-vertical` | Vertical writing | section, flow | Bundled Noto Sans JP kana subset; `writing-mode: vertical-rl`; Japanese text-layer pattern | Pass |
| `intl-indic` | Indic shaping | section, flow | Bundled Noto Sans Devanagari; Devanagari text-layer pattern | Pass |

### Standards (`standards`)

| Case id | Hazard | Engine / profile | Check | Expected today |
|---|---|---|---|---|
| `standards-pdfua1` | PDF/UA | flow / `accessible` | `tagged` tail applied; text preserved | Pass (PDF/UA-1-shaped) |
| `standards-pdfa2b` | PDF/A | flow / `archive` | `pdfa` tail applied; text preserved | Pass (PDF/A-2b-shaped) |
| `standards-pdfua2` | PDF/UA | flow / `accessible2` | `tagged2` tail applied and fail-closed veraPDF `ua2` gate | Fails honestly with real `veraPDF 1.30.4` (Chromium/Skia content-stream/table-tag gaps); **skip** when no validator |
| `standards-pdfa4` | PDF/A | flow / `archive4` | `pdfa4` tail applied and fail-closed veraPDF `4` gate | Pass (verified with `veraPDF 1.30.4`); **skip** when no validator |
| `standards-pdfx4` | PDF/X | flow / `print` | `print` tail applied (PDF/X-4 output intent, bleed/trim boxes, marks, XMP) and built-in preflight passed | Pass with preflight; optional external `--pdfx-validator` when configured |
| `standards-facturx` | Factur-X | flow / `einvoice` | `einvoice` tail applied (embedded CII XML on PDF/A-3b, Factur-X XMP) and both external gates passed | Pass (verified with `veraPDF 1.30.4` + `Mustangproject 2.27.0`); **skip** when either is missing |

On **2026-12-29** (Windows 11, Temurin JRE `21.0.13.1`, `veraPDF 1.30.4`,
`Mustangproject 2.27.0`), running corpus `1.1.1` (`9c23a21b0f07977d`) with both
real validators produced **47 run(s): 34 pass, 13 fail (12 known gap, 1
unexpected), 0 skip**: `standards-pdfa4` and `standards-facturx` passed, and
`standards-pdfua2` failed honestly on Chromium/Skia PDF/UA-2 findings (see
[STANDARDS.md](STANDARDS.md)).

PDF/A-4e (`archive4e` / `--pdfa4e`) is covered by the pure and browser-backed
tests in `test/pdf2.test.mjs` with the same fail-closed veraPDF gate, rather
than a separate Acid case.

PDF/UA-2 and PDF/A-4 are validator-gated by the external veraPDF-compatible CLI
(`--validator`, `COLOPHON_VERAPDF`, or `verapdf` on PATH). The `einvoice` case
additionally requires the Mustangproject Factur-X validator
(`--facturx-validator`, `COLOPHON_MUSTANG`, or `mustang` on PATH). When a
required validator is missing the case is skipped with the exact reason, not
passed. The environment block records both validator probes (`validator` and
`facturxValidator`) and `environmentPin` includes both.

### Security (`security`)

| Case id | Hazard | Engines | Checks | Expected today |
|---|---|---|---|---|
| `security-ssrf` | SSRF | section, flow | Two or more blocked requests; every blocked HTTP(S) reason names the private/metadata gate, not offline mode | Pass |
| `security-zip-bomb` | Zip bombs | flow | A tiny gzip payload expands to 4,200,000 characters via `DecompressionStream` under `waitFor`; conversion stays ≤2 pages | Pass |
| `security-hostile-fonts` | Hostile fonts | section, flow | Malformed/truncated `@font-face` data URIs fall back and text prints | Pass |

### Scale (`scale`)

| Case id | Hazard | Engine / profile | Checks | Expected today |
|---|---|---|---|---|
| `scale-long-document-section` | Long documents | section / `web` | 8 sections keep markers; ≥8 pages | Pass |
| `scale-long-document-flow` | Long documents | flow / `document` | 8 chapters keep markers; ≥2 pages | Pass |
| `scale-big-table-section` | Big tables | section / `web` | 80-row table shrinks to exactly 1 section sheet; last row present | Pass |
| `scale-big-table-flow` | Big tables | flow / `document` | 150-row, 10-column table paginates; ≥2 pages; last row present | Pass |

## Known gaps, shown honestly

A **known gap** is a check marked `known` in the corpus. When it fails, the run
is still recorded as `fail` (the scorecard never hides it), the failure reason
names the missing behaviour and gap text, and the run carries
`knownGap: true`. The default exit code stays `0` unless an **unexpected**
failure occurs; pass `--strict` to make known-gap failures fail as well.

Today's documented gaps in the pinned Chromium path:

1. **Shadow DOM** — section detection serializes `outerHTML`, which does not
   include shadow roots.
2. **Canvas bitmaps** — a script-drawn canvas serialized to HTML has no pixels;
   the output contains no image XObject.
3. **Source margin boxes and named pages** — Colophon strips source `@page`
   rules with print CSS by design; flow-generated page numbers/footers are a
   separate, shipped feature.
4. **Footnotes and cross-references** — Chromium's print pipeline lacks CSS
   GCPM footnotes and `target-counter()`.

These are the same limits recorded in [VISION.md](VISION.md),
[COMPETITORS.md](COMPETITORS.md), and the roadmap's "Later" section.

## Scorecards

`colophon acid` builds one scorecard per engine/profile combination that has
runs, plus a corpus-wide summary:

- **Per-run record:** `runId`, `id`, `category`, `title`, `hazards`, `engine`,
  `profile`, `status` (`pass` | `fail` | `skip`), `reason`, `knownGap`,
  per-check results, `pages`, `bytes`, and `durationMs`.
- **Per-engine/profile scorecard:** status (`pass` | `known-gaps` | `fail` |
  `skip`), totals, pass/fail/skip counts, known-gap vs unexpected failure counts,
  and case references.
- **Summary:** totals, `byCategory`, and overall status.
- **Pinned environment:** Colophon version, Node version, `platform`, OS
  release, Playwright pin/installed/exact flag, Chromium executable basename and
  actual version (queried from the launched browser), and veraPDF and
  Factur-X (Mustangproject) validator name/version (or why each is
  unavailable). `environmentPin` condenses this to one line, including both
  `validator:` and `facturx:` fields. No wall-clock timestamps or absolute user
  paths are included.

`--scorecard-dir <dir>` writes `scorecard.json` and `SCORECARD.md` (full
Markdown with failures, skips, and run tables); `--markdown <file>` writes the
Markdown scorecard to a chosen file; `--json` prints the JSON report to stdout.

### Exit codes

| Code | Meaning |
|---|---|
| `0` | No unexpected failures (passes, known-gap failures, and honest skips are allowed) and no fatal prerequisite error |
| `1` | At least one unexpected failure, a fatal prerequisite (Chromium unavailable/failed to launch), or `--strict` with any failure |
| `2` | Bad invocation (unknown flag, unknown filter/case/category/engine/profile, bad `--limit`, bad output path) |

Skips never fail the default or `--strict` exit code, but they are counted and
printed with their reason.

### Pinned environment and reproducibility

The scorecard is only comparable when its environment is recorded: Colophon
version, exact-pinned Playwright version, installed Playwright, actual Chromium
version, Node, OS, and validator version. A browser-backed run requires
Chromium (`npx playwright install chromium` or `COLOPHON_CHROMIUM`); if Chromium
is missing, every runnable case is skipped with that reason, the scorecard is
still produced, and the exit code is `1`.

## CI integration

`.github/workflows/ci.yml` runs the Acid Test on both Node 20 and Node 22 after
the unit suite, docs check, and smoke conversion:

1. emits the public corpus into the artifact directory
   (`node bin/colophon.js acid --emit acid-scorecard/corpus`);
2. runs the full suite (`node bin/colophon.js acid --scorecard-dir acid-scorecard`);
3. appends `acid-scorecard/SCORECARD.md` to the GitHub Actions job summary;
4. uploads `acid-scorecard/` as a build artifact (including `scorecard.json`,
   `SCORECARD.md`, and the emitted corpus).

Known-gap failures do not make CI red by default; unexpected failures do. The
CI environment has no veraPDF or Mustangproject installed unless a workflow
step adds them, so the `archive4`, `accessible2`, and `einvoice` standard cases
are reported as honest skips unless the required validators are available. The
`print` case runs with its built-in preflight and an external PDF/X validator
only when `--pdfx-validator` is supplied.

## Adding or changing a case

1. Add or edit the case in `src/acid-corpus.js` with an explicit `category`,
   `hazards`, `engines`, `profile`, `options`, `checks`, and (if documenting a
   pinned-Chromium gap) a check marked `known` with a concrete reason.
2. Keep it deterministic and offline: inline data URIs or bundled assets only;
   no dates, randomness, or external URLs that get fetched.
3. Bump `ACID_CORPUS_VERSION` when the corpus content or checks change.
4. Add or update pure assertions in `test/acid.test.mjs` (coverage, hash
   determinism, check evaluation, scorecard formatting, CLI contracts).
5. Update this page's coverage table and [ROADMAP.md](ROADMAP.md) if the gap
   status changes.

## Honest limits

- The Acid Test checks the produced PDF (text layer, page count/geometry, image
  objects) and the conversion/result fields; it does not pixel-compare pages or
  certify third-party conformance. Standards cases use Colophon's own tails and,
  for the validator-gated profiles, the recorded veraPDF/Factur-X gates; a real
  artifact still deserves its own validator run for high-stakes use.
- Host fallback fonts can affect visual shaping for scripts without a bundled
  font (CJK, Arabic); the environment pin records the OS and fonts are embedded
  where the case provides them.
- JavaScript-driven features are tested as the pipeline actually sees them:
  scripts run in the load visit, then section HTML is serialized. That is why
  shadow DOM and canvas fail visibly rather than being papered over.
- Scorecard timings are single-machine, sequential, warm-browser observations
  and are not a throughput claim.
