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
| PDF/UA-2 | — | Not implemented | Planned |
| PDF/A-4 / 4f / 4e | — | Not implemented | Planned |
| PDF/X-4 / X-6 | — | Not implemented | Planned |
| Factur-X / ZUGFeRD | — | Not implemented | Planned |
| PDF 2.0 base output | — | Current output is whatever Chromium emits at the pin; no PDF 2.0 claim | Not claimed |

No in-process external validator runs during conversion. **Measure your actual
artifact** before relying on a standards claim; the receipt records the tails
Colophon applied, not a third-party verdict. The proof sheet says so on its
face.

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

## Flow-only rules

- `--tagged`: flow only (profile `accessible` sets flow).
- `--pdfa`: flow only (profile `archive` sets flow).
- `--tagged` + `--pdfa`: refused.
- `--profile accessible` + `--profile archive`: not expressible as one
  profile; passing flags for both produces the same refusal.

The refusal is deliberate and fail-closed: Colophon would rather exit 2 than
emit a file claiming two identifications that the measured model rejects.

## Planned next-generation profiles

| Item | What it must deliver | Notes |
|---|---|---|
| PDF/UA-2 | PDF 2.0 tagged structure, 2024 requirements including notes/MathML/structure destinations/Associated Files, automated validation, reading-order review | The PDF Association publishes PDF/UA-2 (ISO 14289-2:2024); veraPDF lists a UA-2 profile. Requires a PDF 2.0-capable writer/engine path. |
| PDF/A-4 / 4f / 4e | PDF 2.0 archival output; 4f for embedded files, 4e for engineering | Needs PDF 2.0 output and XMP conformance changes. |
| PDF/X-4 / X-6 | Print-ready output with output intent, CMYK/spot colors, bleed/marks, preflight | Needs color management and print-production pipeline. |
| Factur-X / ZUGFeRD | Hybrid invoice: archival PDF with embedded XML and the required relationship/metadata | Starts from the archival path; attachment rules differ by profile version. |
| Combined claims | An artifact that truthfully satisfies both accessibility and archival profiles, with validator evidence | Revisit the one-claim XMP constraint when the PDF 2.0 path lands. |

See [ROADMAP.md](ROADMAP.md) for acceptance criteria.

## How to validate today

Run a named validator on the actual output, for example veraPDF:

```bash
# Tagged artifact
colophon report.html --flow --tagged -o out/report.pdf
verapdf -f ua1 out/report.pdf

# Archive artifact
colophon report.html --flow --pdfa -o out/report-a.pdf
verapdf -f 2b out/report-a.pdf
```

Colophon does not ship veraPDF or run it inside `convert()`. If you need
validator-gated CI, run the validator yourself on the artifact and fail the
build on its exit code; attach its report next to the Colophon receipt.

## Truth table for receipts

When a receipt says:

- `checks[id=tagged].ok === true`: the tagged tail was applied. It does **not**
  mean veraPDF passed.
- `checks[id=pdfa].ok === true`: the PDF/A-2b-shaped tail was applied. It does
  **not** mean veraPDF passed.
- `status === "passed"`: Colophon's self-verification passed (page count,
  blank/clipped/overflow checks, probe, page budget when set).
- `status === "failed"`: a Colophon check failed; the receipt still records the
  artifact hash and checks so the failure can be diagnosed.

See [RECEIPT.md](RECEIPT.md) for the field reference.
