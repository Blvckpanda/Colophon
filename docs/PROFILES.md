# Profiles

A **profile** is a contract about the PDF you want. A **preset** is document
furniture. They are separate on purpose:

- `--profile accessible` says "give me the tagged output contract".
- `--preset book` says "lay this out like a book: Contents, running footer,
  wider margins".

They compose: `--preset book --profile accessible`. Explicit flags always win
over both, via a nullish merge.

## Shipped profiles (0.10.0 line)

| Profile | Flags it adds | Layout | Standards tail | What it is for |
|---|---|---|---|---|
| `web` | none | Default (section, or auto if requested) | None | Ordinary conversion; no standards claim |
| `document` | `flow`, `pageNumbers` | Flow | None | Prose with page numbers |
| `accessible` | `flow`, `tagged` | Flow | Tagged tail: structure tree (from Chromium), `/Lang`, window-title preference, deterministic XMP, PDF/UA-1 identifier, link alt descriptions | Tagged, accessibility-oriented output (PDF 1.7) |
| `archive` | `flow`, `pdfa` | Flow | PDF/A-2b-shaped tail: sRGB OutputIntent + pdfaid XMP | Archival-oriented output (PDF 1.7) |
| `archive4` | `flow`, `pdfa4` | Flow | PDF 2.0 tail: `%PDF-2.0`, pdfaid:part 4 / rev 2020 (conformance F for 4f), sRGB OutputIntent, embedded-font and embedded-file rules; **veraPDF 4/4f gate** | PDF/A-4 / PDF/A-4f archive, validator-gated fail-closed |
| `archive4e` | `flow`, `pdfa4`, `pdfa4Conformance: '4e'` | Flow | PDF 2.0 tail: `%PDF-2.0`, pdfaid:part 4 / rev 2020 / **conformance E**, sRGB OutputIntent, embedded-font preflight, engineering-file Associated Files with `AFRelationship`/F/UF/EF, source `data-engineering-model` `.u3d`/`.prc` files embedded as 3D annotations with `/3DD` and `/AFRelationship /Source`, 3D/annotation engineering rules; **veraPDF 4e gate** | PDF/A-4e engineering archive, validator-gated fail-closed |
| `accessible2` | `flow`, `tagged2` | Flow | PDF 2.0 tail: `%PDF-2.0`, pdfuaid:part 2 / rev 2024, single Document root in the PDF 2.0 namespace, FENote notes, Associated Files (MathML), structure destinations; **veraPDF ua2 gate** | PDF/UA-2 accessibility, validator-gated fail-closed |
| `print` | `flow`, `print`, `pdfx: 'X-4'`, `bleed: 0.125`, `cropMarks: true` | Flow | PDF/X tail: `GTS_PDFX` output intent with an embedded ICC profile (vendored sRGB or `--icc-profile`), deterministic XMP (`pdfxid:GTS_PDFXVersion` PDF/X-4 or PDF/X-6 via `--pdfx`, `pdf:Trapped`, title), expanded MediaBox with TrimBox/BleedBox/CropBox, background-matched RGB bleed fill, DeviceCMYK crop marks, optional spot-color separations, structural preflight; `X-6` writes `%PDF-2.0`. Optional external validator via `--pdfx-validator` (fail-closed when configured) | Print production PDF/X-4/X-6 with recorded preflight |
| `einvoice` | `flow`, `einvoice` | Flow | Factur-X/ZUGFeRD on the **PDF/A-3b** archival path: embedded CII XML (`factur-x.xml`, `/AFRelationship /Alternative`, MIME `application/xml`), PDF/A-3b + Factur-X extension schema XMP (`fx:DocumentType`, `DocumentFileName`, `Version`, `ConformanceLevel`), sRGB `GTS_PDFA1` output intent, structural preflight; **mandatory veraPDF `3b` + Mustangproject Factur-X gates** (fail-closed) | Hybrid e-invoice, validator-gated |

Contract profile names are exported as `PROFILE_NAMES` from the library. Use
`applyProfile()` / `applyPreset()` in code; see [API.md](API.md).

## What "contract" means today — and what it does not

The word "guarantee" is only as strong as the checks behind it. In 0.10.0:

- **Source-level flags are enforced.** A profile that needs flow refuses deck
  mode. `accessible` and `archive` are separate because the pinned PDF 1.7
  validator model rejects a single XMP packet carrying both identifications.
  `--pdfa` with `--tagged` exits with a usage error. The PDF 2.0 pair
  (`archive4`/`archive4e` + `tagged2`, or explicit `--pdfa4`/`--pdfa4e
  --tagged2`) is the allowed combined claim and passes only when both validator
  runs pass.
- **Self-verification is enforced when enabled (the default).** A conversion
  only succeeds if its own verification passes. With `--max-pages`, an
  over-budget render fails; with `pdfa4`/`pdfa4e`/`tagged2`, the validator gate
  failure also fails verification. `--no-verify` opts out and is reflected as
  an `unverified` receipt status; the PDF 2.0 validator gate still runs because
  its result is the contract.
- **PDF 2.0 claims are validator-backed and fail-closed.** Colophon invokes
  veraPDF (`--validator`, `COLOPHON_VERAPDF`, or `verapdf` on PATH) for
  flavours `4`, `4f`, `4e`, or `ua2` after the finishing passes. A missing
  binary, timeout, unparseable report, wrong exit code, non-compliance, or
  structural preflight error fails the conversion. The receipt records the
  validator name, version, per-claim compliance/counts, and exact failed-rule
  findings. Under 4e the preflight also requires pdfaid:conformance `E`,
  embedded fonts, engineering-file Associated Files with a valid
  `AFRelationship`, and PDF/A-4e engineering content (3D streams use U3D or PRC;
  annotation types are restricted to the Annex B set; 3D annotations require a
  `/3DD` 3D stream and an `/AF` Associated File with `/AFRelationship /Source`).
- **PDF 1.7 tails are applied, not run through a validator in-process.**
  `accessible`/`archive` apply their tails and record them as applied; running
  a validator on the artifact remains the user's step for high-stakes claims.
  Measured results and known residue are in [STANDARDS.md](STANDARDS.md).
- **Print and e-invoice are separate standards contracts.** `--profile print`
  (PDF/X-4/X-6) refuses `pdfa`/`pdfa4`/`tagged`/`tagged2`/`attachments` and
  `einvoice`; `--profile einvoice` refuses `print`/`pdfx`, `pdfa`/`pdfa4`,
  `tagged`/`tagged2`, and `attachments`. Print's built-in preflight always runs
  and errors fail verification; its optional external PDF/X validator
  (`--pdfx-validator` / `COLOPHON_PDFX_VALIDATOR`) is fail-closed when
  configured. Einvoice requires a CII `CrossIndustryInvoice` XML file
  (`--einvoice-xml`), infers or accepts the Factur-X conformance level, and is
  gated fail-closed by both veraPDF flavour `3b` and Mustangproject
  (`--facturx-validator` / `COLOPHON_MUSTANG`).
- **The receipt records truth, not marketing.** It reports `tagged` / `pdfa`,
  `pdfa4` (including claim/conformance/flavour for 4f and 4e) / `tagged2`,
  `print` / `einvoice` as output tails applied; for the validator-gated
  contracts it also records the actual validator verdict and findings for that
  artifact, plus the built-in preflight block. It does not declare an artifact
  universally compliant. The proof sheet repeats that the checks are Colophon's
  own, not a third-party certificate.

## Composition and conflict rules

| Combination | Result |
|---|---|
| `--profile accessible --preset book` | Flow + page numbers + TOC + footer + tagged |
| `--profile archive --preset contract` | Flow + page numbers + footer + PDF/A-2b tail |
| `--profile web --preset invoice` | Preset only; default section layout |
| `--profile document --email` | Usage error: email is section-mode only |
| `--profile accessible --layout deck` | Usage error: tagged output needs flow |
| `--profile archive --tagged` | Usage error: two PDF 1.7 claims cannot share the XMP packet |
| `--profile accessible --pdfa` | Usage error: same conflict |
| `--profile archive4 --tagged2` | Allowed combined PDF 2.0 claim; both veraPDF flavours (`4`/`4f`, `ua2`) must pass |
| `--profile archive4e --tagged2` | Allowed combined PDF 2.0 claim; veraPDF flavour `4e` and `ua2` must both pass |
| `--profile accessible2 --pdfa` | Usage error: mixed-generation claims (use `archive4` or `archive4e` with `tagged2`) |
| `--profile archive4 --tagged` | Usage error: mixed-generation claims (use `tagged2`) |
| `--profile archive4e --tagged` | Usage error: mixed-generation claims (use `tagged2`) |
| `--profile archive4 --attach file` | Flow + PDF/A-4f (attachments select `4f` automatically); validator-gated |
| `--profile archive4e --attach model.step` | Flow + PDF/A-4e; engineering file embedded as an Associated File with `/AFRelationship /Source`; validator-gated |
| `<figure data-engineering-model="pump.u3d">` + `--profile archive4e` | Flow + PDF/A-4e; local `.u3d`/`.prc` file (confined to the source directory) embedded as a 3D annotation with a `/Type /3D` stream and `/AFRelationship /Source`; validator-gated |
| `--profile archive4e --pdfa4f` | Explicit flags win over profile defaults; claims PDF/A-4f with the same `4f` gate |
| `--profile archive4e --pdfa` | Usage error: pick one archival claim (PDF/A-2b or PDF/A-4e) |
| `--profile archive4e --layout auto` | Usage error: the profile requires flow; auto could pick section |
| `--profile print --pdfx X-6` | Flow + PDF/X-6 (`%PDF-2.0` header), bleed/trim boxes, crop marks, preflight |
| `--profile print --spot-color Brand:0,1,0,0:#ff0000` | Exact RGB content operators rewritten to a Separation spot color; unused spot colors are preflight warnings |
| `--profile print --impose 2x2 --gutter 0.125` | Four trim-size pages per press sheet (row-major from top-left); plan recorded in result and receipt |
| `--profile print --impose booklet --gutter 0.125` | Saddle-stitch spreads in front/back order; source page count must be a multiple of 4 |
| `--profile print --pdfa` | Usage error: PDF/X and PDF/A claims are separate contracts |
| `--profile einvoice --einvoice-xml invoice.xml` | Flow + Factur-X on PDF/A-3b; veraPDF `3b` + Mustangproject both required |
| `--profile einvoice --invoice-data invoice.json` | Flow + Factur-X with CII XML authored from structured JSON/HTML invoice data at `MINIMUM` or `EN 16931`; same validators required |
| `--profile einvoice --print` | Usage error: pick one standards contract |
| `--max-pages 3 --no-verify` | Usage error: no page count exists to enforce |

Explicit flags win: `--profile web --pdfa --flow` is allowed (equivalent to
the archive tail, with profile label `web` and explicit flags). If a caller
sets `flow: false` explicitly in the library, `applyProfile` preserves it and
the later flow-only validation applies.

## Presets, for contrast

| Preset | Defaults |
|---|---|
| `deck` | none (section layout) |
| `report` | `flow`, `pageNumbers` |
| `book` | `flow`, `pageNumbers`, `toc`, running footer from document title, top/bottom margins 0.6in |
| `invoice` | section layout, side margins 0.4in |
| `contract` | `flow`, `pageNumbers`, running footer from document title |

A preset never sets any standards claim flag (`tagged`, `pdfa`, `pdfa4`,
`pdfa4Conformance`, `tagged2`, `print`, `pdfx`, `einvoice`), nor `maxPages`.

## Print controls and preflight

`--profile print` sets the PDF/X-4 default; the explicit flags are:

| Flag | Default | Behavior |
|---|---|---|
| `--pdfx <X-4\|X-6>` | `X-4` | Selects the PDF/X standard; `X-6` forces a `%PDF-2.0` header |
| `--bleed <inches>` | `0.125` | Bleed per side (0..2); expands MediaBox and sets BleedBox/TrimBox/CropBox |
| `--crop-marks` / `--no-crop-marks` | marks on | DeviceCMYK crop marks outside the bleed area |
| `--icc-profile <file>` | vendored sRGB | Validated ICC profile (`acsp`, RGB/CMYK/GRAY) embedded in the `GTS_PDFX` output intent |
| `--spot-color Name:c,m,y,k:#rrggbb` | none | Repeatable exact RGB→Separation mapping; matching `rg`/`RG` operators are rewritten |
| `--impose <COLSxROWS\|booklet>` | none | Prepress imposition: fixed N-up grid (sides 1..4, row-major from top-left) or saddle-stitch `booklet` spreads (page count must be a multiple of 4); places trim-size pages 1:1 on press sheets |
| `--gutter <inches>` | `0.125` with `--impose` | Gutter between placed trim pages (0..2); requires `--impose` |
| `--pdfx-validator <path>` | unset | Optional external validator (`--validate <file> --standard PDF/X-4\|PDF/X-6`), fail-closed when configured |

Built-in preflight errors (fail verification): missing/wrong XMP PDF/X
identifier or `Trapped`, missing document title, missing `GTS_PDFX` output
intent/profile, unembedded fonts, encryption, missing/invalid page boxes, and
inconsistent imposition plans (sheet count, signature/order arithmetic, or
press-sheet TrimBox dimensions).
Warnings (recorded in result and receipt): DeviceRGB operators remaining,
transparency present, configured spot colors that matched nothing, and RGB
content paired with a CMYK output intent. The tail cannot combine with the
PDF/A or accessibility claims or with `attachments`.

## E-invoice controls and gates

`--profile einvoice` requires `--einvoice-xml <file>` (a CII
`CrossIndustryInvoice` document, max 16 MiB) or structured invoice data via
`--invoice-data <file>` (`.json`, or `.html` with `data-invoice` attributes and
a `data-invoice-lines` table), which authors the CII XML at the `MINIMUM` or
`EN 16931` level before the profile runs. The conformance level is inferred
from the guideline URN (`MINIMUM`, `BASIC WL`, `BASIC`, `EN 16931`, `EXTENDED`,
`XRECHNUNG`) or set with `--einvoice-conformance`. The embedded filename
defaults to `factur-x.xml` (library option `einvoiceFileName`) with
`/AFRelationship /Alternative` and MIME `application/xml`. The archival path is
PDF/A-3b with the Factur-X extension schema in XMP. Preflight errors (missing or
mismatched PDF/A-3b/Factur-X XMP, missing output intent, unembedded fonts,
encryption, broken embedded-file rules, missing/wrong attachment) fail
verification, and both external gates are mandatory: veraPDF flavour `3b`
(`--validator` / `COLOPHON_VERAPDF`) and Mustangproject
(`--facturx-validator` / `COLOPHON_MUSTANG`).

## Page budgets

`--max-pages N` (library: `maxPages`) is a page-count contract with a bounded
fit plan:

- Colophon renders normally first. If the finished master is already within N
  pages, `fitPlan.chosen.strategy` is `none` and scale is 1.
- Otherwise it tries an explicit, bounded plan and records every attempt:
  1. `shrink` — the readable ladder `1 / 0.98 / 0.96 / 0.94 / 0.92 / 0.9`
     (whole-document scale, never below the 0.9 readable floor);
  2. `reflow` — a section-layout document re-rendered in flow layout so
     Chromium can paginate across sheets instead of one section per sheet;
  3. `alternate-template` — when `fit.alternateTemplate` (CLI
     `--fit-template <file>`) is supplied, a complete HTML template with the
     slot marker (`fit.slot` / `--fit-slot`, default
     `<!-- colophon-slot -->`) replaced by the document content.
- The first candidate that fits wins; ties when nothing fits keep the
  fewest-pages candidate. The plan is capped at `MAX_FIT_ATTEMPTS` (ladder +
  one alternate template) and never shrinks below `FIT_FLOOR` (0.9).
- If the budget still cannot be met, verification fails and the CLI exits 1.
  `result.fitPlan.overflow` lists each section that missed with the page
  arithmetic and, when applicable, that the readable floor was reached.
- The result records `fitPlan` (`chosen`, `attempts`, `floor`, `ladder`,
  `overflow`, `stopped`); the receipt gets a `fit-plan` check and `fitPlan`
  block; the proof sheet shows the chosen strategy/scale in its checks.
- `--email` is section-mode only, so a budget below the section count with an
  email variant cannot reflow; the plan reports `reflow` as skipped and the
  budget fails honestly.
- Combined with `--profile document --fill tight`, the fill ladder still
  applies when there is no budget; with a budget, the fit plan owns the scale.
- `--max-pages` requires verification; `--no-verify` is rejected.

## Planned profiles (not shipped)

The following are on the roadmap and must not be described as current features:

| Planned profile | Target |
|---|---|
| ZUGFeRD 1.0 / alternate Factur-X versions | Legacy ZUGFeRD schema and future Factur-X versions beyond the 1.0 path |

The Paged Media Acid Test runs `standards-pdfx4` (`print`) and
`standards-facturx` (`einvoice`) as active cases; the e-invoice case reports
an honest skip when either validator is unavailable. See [ACID.md](ACID.md).

See [ROADMAP.md](ROADMAP.md) for acceptance criteria and
[STANDARDS.md](STANDARDS.md) for the current measurements.
