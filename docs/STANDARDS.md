# Standards and measured claims

Colophon is careful about the difference between **"we wrote the bytes that
usually satisfy a profile"**, **"a named validator passed the artifact"**, and
**"a certification body certified this document."** This page records the
current state.

## Current claims (0.10.0)

| Claim | Flag / profile | How it is made | Status |
|---|---|---|---|
| Tagged output, PDF/UA-1-shaped | `--tagged` / `--profile accessible` | Chromium's structure tag tree at the engine pin + deterministic tail (`/Lang`, title-bar preference, XMP with PDF/UA-1 identifier, link alt descriptions) | Shipped; measured with known residue |
| PDF/A-2b-shaped archive output | `--pdfa` / `--profile archive` | pdfaid XMP + `GTS_PDFA1` OutputIntent bound to the vendored sRGB profile | Shipped; measured fully compliant on artifacts tried |
| PDF/UA-2 | `--tagged2` / `--profile accessible2` | PDF 2.0 header, pdfuaid:part 2/rev 2024 XMP, single Document root in the PDF 2.0 namespace, FENote notes, Associated Files (MathML), structure destinations; veraPDF `ua2` gate | Shipped; validator-gated fail-closed |
| PDF/A-4 and PDF/A-4f | `--pdfa4` / `--pdfa4f` / `--profile archive4` | PDF 2.0 header, pdfaid:part 4/rev 2020 XMP (`conformance F` for 4f), trailer `/Info` omitted without `/PieceInfo` (ISO 19005-4 §6.1.3), sRGB OutputIntent, embedded-font preflight (including Form XObjects), sorted `/EmbeddedFiles` name tree; veraPDF `4`/`4f` gate | Shipped; validator-gated fail-closed |
| PDF/A-4e engineering | `--pdfa4e` / `--profile archive4e` | PDF 2.0 header, pdfaid:part 4/rev 2020/`conformance E` XMP, trailer `/Info` omitted without `/PieceInfo`, sRGB OutputIntent, embedded-font preflight, engineering-file Associated Files with MIME subtype + F/UF/EF + valid `AFRelationship`, 3D stream U3D/PRC and Annex B annotation-type preflight; source HTML `data-engineering-model` `.u3d`/`.prc` references embedded as `/Subtype /3D` annotations with `/3DD` and `/AFRelationship /Source`; veraPDF `4e` gate | Shipped; validator-gated fail-closed |
| Combined PDF/A-4/4e + PDF/UA-2 | `--profile archive4`/`archive4e --tagged2` (or both flags) | Both PDF 2.0 tails and XMP claims together; both veraPDF flavours must pass | Shipped; allowed only when both validations pass |
| PDF/X-4 / PDF/X-6 | `--profile print` / `--print` + `--pdfx X-4\|X-6` | GTS_PDFX OutputIntent with embedded ICC profile, PDF/X XMP (`pdfxid:GTS_PDFXVersion`, `pdf:Trapped`, title), bleed/trim/crop boxes, background-matched DeviceRGB bleed fill (inside `BleedBox` only) and DeviceCMYK crop marks, optional spot-color Separation rewrite, optional prepress imposition (fixed N-up grid or saddle-stitch booklet with gutter and per-placement crop ticks; plan recorded in result, receipt, and preflight), structural preflight; optional external `--pdfx-validator` (fail-closed when configured). `X-4` uses `%PDF-1.6` (ISO 15930-7) with `/Trapped /False` in `/Info`; `X-6` uses `%PDF-2.0` (ISO 15930-9) and omits trailer `/Info` without `/PieceInfo` | Shipped; preflight always recorded, external validator optional |
| Factur-X / ZUGFeRD | `--profile einvoice` / `--einvoice` + `--einvoice-xml <file>` or `--invoice-data <file>` | PDF/A-3b archival path: embedded CII XML (caller XML or authored from JSON/HTML invoice data at `MINIMUM`/`EN 16931` with validated seller, buyer, line, tax and total fields) as `factur-x.xml` with `/AFRelationship /Alternative`, PDF/A-3b + Factur-X extension schema XMP (`fx:DocumentType`, `DocumentFileName`, `Version`, `ConformanceLevel`), inferred conformance recorded in the result and receipt, sRGB `GTS_PDFA1` intent; structural preflight; **mandatory veraPDF `3b` + Mustangproject gates** | Shipped; validator-gated fail-closed |
| PDF 2.0 base output | `--pdfa4` / `--pdfa4e` / `--tagged2` | Header `%PDF-2.0`; no claim without one of the profiles above | Shipped as the path under the profiles |

For the PDF 1.7 profiles (`accessible`, `archive`), no external validator runs
inside conversion: **measure your actual artifact** before relying on the
claim; the receipt records the tails Colophon applied, not a third-party
verdict. The proof sheet says so on its face.

The **PDF 2.0 pack is different and fail-closed.** When `pdfa4`/`pdfa4e`/
`tagged2` is requested, Colophon runs the validator named by `--validator`,
`COLOPHON_VERAPDF`, or `verapdf` on PATH after the finishing passes:

- `archive4` → veraPDF flavour `4` (or `4f` when attachments are supplied or
  `--pdfa4f` is explicit);
- `archive4e` → veraPDF flavour `4e` (pdfaid:conformance `E`, engineering
  file Associated Files with `AFRelationship`, embedded fonts);
- `accessible2` → veraPDF flavour `ua2`;
- combined → both runs; the conversion passes only when **both** are
  compliant.

The gate fails closed: a missing validator binary, a timeout, an unparseable
report, an unexpected exit code, non-compliance, or a structural preflight
error sets `verification.ok = false` and the CLI exits 1. The artifact is still
written for diagnosis. The receipt records the validator name and version,
each claim's flavour/compliance/counts, and every failed rule's specification,
clause, test number, description, object, test, and contexts. No pre-measured
"fully compliant" assertion is made for arbitrary documents: the recorded
validator result for that artifact is the evidence.

## Tagged output: measured result and residue

Measured with **veraPDF 1.30.3**, PDF/UA-1 profile, on the mode's fixture output
at the time of the measurement recorded in [SPEC.md](../SPEC.md) and the
changelog:

- **105 of 106 rules passed; 809 of 811 checks passed.**
- The single failing rule was **7.1** ("content shall be marked as Artifact or
  tagged as real content"; 2 checks). Chromium's tagged writer leaves the
  page's pre-content fill and clip operations unmarked. Colophon does not
  synthesize tags to paper over its engine.
- Two failures Colophon owned were fixed:
  - the PDF/UA identifier is written as `pdfuaid:part 1`;
  - every visible link annotation carries its URI as an alternate description
    (Chromium emitted Link annotations with neither Contents nor Alt).

Design constraints:

- **Flow-only.** Section mode merges one print per section, so pages share no
  single structure tree; `--tagged` is refused in deck/section mode.
- **Structure fidelity is Chromium's at the pin.** Colophon adds
  self-description, metadata, and link alternates; it does not invent document
  semantics.
- **Source authoring matters.** Missing `lang`, missing `alt`, vague link text,
  and headerless tables are source findings (`colophon lint --a11y`), not
  things tags can fix.

## PDF/A-2b: measured result and constraints

Measured with **veraPDF 1.30.3**, PDF/A-2b profile:

- Fixture output: **144 of 144 rules, 1350 of 1350 checks — fully compliant.**
- `ai-deck` smoke input: **144 of 144 rules, 1059 of 1059 checks — fully
  compliant.**

What the tail adds:

- a catalog `/OutputIntents` entry with subtype `GTS_PDFA1`, bound to the
  embedded sRGB characterization profile — `assets/icc/sRGB-v2-micro.icc`,
  456 bytes, ICC v2, CC0, vendored verbatim (not a synthesized pseudo-sRGB);
- deterministic XMP with `pdfaid:part 2`, `pdfaid:conformance B`, plus the
  fixed dates and producer.

The measured constraint that shapes the profiles:

- At the pinned validator build, the PDF/A-2 model rejects the `pdfuaid`
  identification schema in XMP — even when declared the way veraPDF's own
  metadata fixer declares it. The `pdf:ExtensionSchema` container property is
  rejected too.
- Therefore one XMP packet carries **one claim**: `--pdfa` packets contain
  only predefined-schema properties; `--tagged --pdfa` is refused at the flag
  level. This is why `accessible` and `archive` are separate profiles.
- The sRGB OutputIntent requires a real characterization profile; it is
  vendored, not generated at build time.

Caveat: PDF/A-2b across arbitrary source documents is not guaranteed by adding
the tail. Exotic color spaces, JPEG 2000, unembedded fonts, or transparency
the engine cannot express can produce validator findings. Validate the actual
artifact.

## Print and e-invoice gates

- **Print (`print` profile)** always runs the built-in preflight: missing or
  wrong `pdfxid:GTS_PDFXVersion`/`pdf:Trapped`/title, missing `GTS_PDFX` output
  intent or `DestOutputProfile`, unembedded fonts, encryption, missing/invalid
  page boxes, and an invalid/missing imposition plan (page order, signature
  arithmetic, press-sheet count, TrimBox geometry) are errors (fail
  verification). DeviceRGB content
  left in the page streams, transparency, configured-but-unused spot colors,
  and RGB content with a CMYK intent are recorded as warnings in the result and
  receipt. When `--pdfx-validator` (or `COLOPHON_PDFX_VALIDATOR`) is set,
  Colophon invokes `<cmd> --validate <file> --standard PDF/X-4|PDF/X-6` and
  fails closed on a missing command, timeout, or non-zero exit. No external
  PDF/X validator binary is bundled; the built-in preflight is always the
  gate.
- **E-invoice (`einvoice` profile)** is gated fail-closed by two mandatory
  external checks after the finishing passes: veraPDF flavour `3b` (PDF/A-3b;
  `--validator` / `COLOPHON_VERAPDF` / `verapdf`) and Mustangproject
  (`--no-notices --action validate --source <pdf>`; `--facturx-validator` /
  `COLOPHON_MUSTANG` / `mustang`; `.jar` runs with `java -jar`, `.mjs`/`.js`
  with `node`; version probed via `--help` first with `--version` fallback). Both validator identities/versions and findings are recorded
  in `standardsValidation` (`claims` for veraPDF, `additionalValidators[0]` for
  Factur-X). A missing binary, timeout, unparseable XML report, non-zero exit,
  or invalid verdict fails verification and the CLI exits 1 while keeping the
  artifact for diagnosis. Invoice data can author the embedded CII XML itself
  (`--invoice-data`, `invoiceData`, `buildCrossIndustryInvoiceXml`) at the
  `MINIMUM` or `EN 16931` profile level; required seller, buyer, line, tax and
  total fields are validated before embedding, and the inferred guideline and
  conformance level are recorded in the result and receipt.
- **Real local validator runs (2026-12-29, Windows 11, Temurin JRE `21.0.13.1`,
  `veraPDF 1.30.4`, `Mustangproject 2.27.0`):**
  - `archive4` (PDF/A-4, `-f 4`): **PASS** (`compliant=true`, 0 findings).
  - `archive4` + `--attach` (PDF/A-4f, `-f 4f`): **PASS** (`compliant=true`, 0 findings).
  - `archive4e` + `--attach cube.u3d` and `data-engineering-model="cube.u3d"`
    (`/Subtype /3D`, `U3D` stream, `/AFRelationship /Source`, `-f 4e`): **PASS**
    (`compliant=true`, 109 rules / 240 checks, 0 findings).
  - `einvoice` (`MINIMUM` JSON, `EN 16931` JSON, and HTML `data-invoice` +
    `<table data-invoice-lines>`): **PASS** on both `veraPDF 1.30.4 -f 3b`
    (`146 rules / 1528 checks, 0 failed`) and `Mustangproject 2.27.0`
    (`valid=true, errors=[], exitCode=0`; `MINIMUM` had 0 warnings, `EN 16931`
    reported warning `[PEPPOL-EN16931-R008]` for mandatory empty
    `<ram:ApplicableHeaderTradeDelivery/>` when no delivery date is supplied).
  - `accessible2` (PDF/UA-2, `-f ua2`) and combined `archive4 --tagged2`:
    PDF/A-4 passed; **PDF/UA-2 failed honestly** (fail-closed gate exited 1)
    on Chromium/Skia-emitted tagged-PDF findings:
    - `ISO 14289-2:2024` clause `8.2.2` test 1 — unmarked non-real content
      (page background fill rect `re f`, present even on table-free HTML);
    - `ISO 32005:2023` Table 5 (`Table-content` test 1) — Chromium wraps table
      border rects inside `/Table <</MCID>>BDC`;
    - on multi-section proposal HTML (`05-client-proposal.html`): additionally
      `ISO 32005:2023` Table 5 (`Document-content` test 1) and
      `ISO 14289-2:2024` clause `8.2.4` test 1 (structure element namespace /
      role-mapping).
    These are Chromium/Skia engine gaps caught honestly by the fail-closed
    gate, not masked by fragile content-stream rewriting.
  - **External PDF/X validator:** not installed locally; `print` (`PDF/X-4` /
    `PDF/X-6`) runs Colophon's built-in preflight only unless `--pdfx-validator`
    is configured.
  Running the real external validators on your own artifacts is still required
  for a third-party claim.

## Flow-only rules

- `--tagged`: flow only (profile `accessible` sets flow).
- `--pdfa`: flow only (profile `archive` sets flow).
- `--pdfa4`: flow only (profile `archive4` sets flow).
- `--pdfa4e`: flow only (profile `archive4e` sets flow); PDF/A-4e engineering
  conformance with pdfaid:conformance E and engineering-file Associated Files.
  Local `.u3d`/`.prc` files referenced from source HTML with
  `data-engineering-model` are embedded as PDF 3D annotations (3D stream,
  `/3DD`, appearance stream, and an Associated File carrying
  `/AFRelationship /Source`); unsupported formats, missing files and path
  escapes are refused, and URL/service inputs need model data captured in a
  bundle snapshot.
- `--tagged2`: flow only (profile `accessible2` sets flow).
- `--tagged` + `--pdfa`: refused (PDF 1.7 one-claim XMP constraint).
- `--tagged` + `--tagged2` / `--pdfa` + `--pdfa4`/`--pdfa4e` / `--pdfa4`/`--pdfa4e` + `--tagged` /
  `--pdfa` + `--tagged2`: refused as mixed-generation or duplicate claims.
  `--pdfa4e` + `--pdfa4f` are contradictory conformances and exit 2.
- `--pdfa4`/`--pdfa4e` + `--tagged2`: allowed as the PDF 2.0 combined claim, and the
  conversion passes only when **both** validator runs pass.
- `--print` / `--profile print` (including `--pdfx`, `--bleed`,
  `--icc-profile`, `--spot-color`, crop-mark flags, `--impose`, `--gutter`) and
  `--einvoice` /
  `--profile einvoice` are flow-only; `print` refuses `pdfa`/`pdfa4`/`pdfa4e`/`tagged`/
  `tagged2`/`attachments`/`einvoice`, and `einvoice` refuses `print`/`pdfx`,
  `pdfa`/`pdfa4`/`pdfa4e`, `tagged`/`tagged2`, `attachments`.

The refusals are deliberate and fail-closed: Colophon would rather exit 2 than
emit a file claiming identifications the measured model rejects.

## Acid Test standards cases

The Paged Media Acid Test includes active standards cases for the PDF 1.7,
PDF/A-4, PDF/UA-2, print and e-invoice profiles: `standards-pdfua1`,
`standards-pdfa2b`, `standards-pdfua2`, `standards-pdfa4`, `standards-pdfx4`
(`print`), and `standards-facturx` (`einvoice`). Validator-gated cases skip
with an exact reason when the required validator is unavailable (veraPDF for
`archive4`/`accessible2`/`einvoice`, Mustangproject as well for `einvoice`).
The PDF/A-4e profile (including local `data-engineering-model` `.u3d`/`.prc`
3D annotations) is covered by its own pure and browser-backed tests in
`test/pdf2.test.mjs` (including the fail-closed `4e` gate) rather than a
separate Acid case. See [ACID.md](ACID.md).

| Item | What it must deliver | Notes |
|---|---|---|
| ZUGFeRD 1.0 / alternate Factur-X versions | Legacy ZUGFeRD schema or future Factur-X versions | The shipped e-invoice path writes Factur-X 1.0 XMP; library options override file name/version/conformance |

See [ROADMAP.md](ROADMAP.md) for acceptance criteria.

## How to validate today

Run a named validator on the actual output, for example veraPDF:

```bash
# Tagged artifact
colophon report.html --flow --tagged -o out/report.pdf
verapdf -f ua1 out/report.pdf

# Archive artifact (PDF/A-2b)
colophon report.html --flow --pdfa -o out/report-a.pdf
verapdf -f 2b out/report-a.pdf

# PDF 2.0 profiles — Colophon runs the validator gate itself
colophon report.html --profile archive4 --attach data.xml -o out/report-a4f.pdf
colophon report.html --profile archive4e --attach model.step -o out/report-a4e.pdf
colophon model.html --profile archive4e -o out/model-a4e.pdf  # <figure data-engineering-model="pump.u3d">
colophon report.html --profile accessible2 -o out/report-ua2.pdf
colophon report.html --profile archive4 --tagged2 -o out/report-a4ua2.pdf

# Print (PDF/X) and e-invoice (Factur-X on PDF/A-3b)
colophon brochure.html --profile print --pdfx X-4 -o out/brochure.pdf
colophon invoice.html --profile einvoice --einvoice-xml invoice.xml -o out/invoice.pdf
colophon invoice.html --profile einvoice --invoice-data invoice.json -o out/invoice.pdf
verapdf -f 3b out/invoice.pdf
mustang --no-notices --action validate --source out/invoice.pdf
```

For the PDF 2.0 profiles, install a veraPDF CLI and point `--validator` or
`COLOPHON_VERAPDF` at it (default: `verapdf` on PATH). The conversion invokes
`verapdf -f 4|4f|4e|ua2 --format xml <artifact>`; a pass is required to satisfy
verification. You can also run the validator yourself on the artifact; the
receipt already records its version and exact findings.

## Truth table for receipts

When a receipt says:

- `checks[id=tagged].ok === true`: the PDF/UA-1-shaped tail was applied. It
  does **not** mean veraPDF passed.
- `checks[id=pdfa].ok === true`: the PDF/A-2b-shaped tail was applied. It does
  **not** mean veraPDF passed.
- `checks[id=pdfa4].ok === true` / `checks[id=tagged2].ok === true`: the PDF
  2.0 tail was applied (for 4e, `standards.pdfa4` records `claim: "PDF/A-4e"`,
  `conformance: "E"`, `flavour: "4e"`). The gate result is the separate
  `checks[id=standards-validation]` row and the top-level `standardsValidation`
  object: `{ ok, validator: { name, version }, claims, findings, error,
  preflight, structure }`. `findings` holds the exact failed rules reported by
  the validator (clause, test number, description, contexts).
- `checks[id=print].ok === true` / `checks[id=einvoice].ok === true`: the
  print/e-invoice tail was applied. `checks[id=preflight].ok` and the
  top-level `preflight` block record Colophon's built-in preflight findings and
  warnings; for `print` with no external validator configured,
  `standardsValidation.preflightOnly === true` states that only the built-in
  preflight ran. For `einvoice`, `standardsValidation.claims` holds the
  veraPDF `PDF/A-3b` (`3b`) result and `standardsValidation.additionalValidators`
  holds the Mustangproject Factur-X result.
- `status === "passed"`: Colophon's self-verification passed (page count,
  blank/clipped/overflow checks, probe, page budget when set, and any requested
  PDF 2.0 validator gate).
- `status === "failed"`: a Colophon check failed; the receipt still records the
  artifact hash and checks so the failure can be diagnosed.

See [RECEIPT.md](RECEIPT.md) for the field reference.
