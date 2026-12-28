# Accessibility

Colophon has two accessibility-related tools that do different jobs:

1. **`colophon lint --a11y`** audits the **source document** for authoring
   issues that tend to produce inaccessible PDFs.
2. **`--flow --tagged`** (or `--profile accessible`) makes a **tagged PDF** and
   adds the deterministic accessibility metadata tail.

Neither is a certification of WCAG conformance. Screen-reader testing with real
assistive technology remains the reference check.

## Source audit: `colophon lint --a11y`

The accessibility audit is opt-in because it adds a second DOM walk with
computed styles. Rules are evaluated in the source, before printing.

| Rule | Severity | What it means |
|---|---|---|
| `a11y-html-lang` | warning | No `lang` on `<html>` — screen readers cannot choose a voice (WCAG 3.1.1) |
| `a11y-img-alt` | warning | Images with no `alt` attribute at all (`alt=""` is valid for decorative images; missing is not) |
| `a11y-form-label` | warning | Form controls with no label, `aria-label`, or `title` (WCAG 4.1.2) |
| `a11y-contrast` | warning | Text below the WCAG 1.4.3 contrast floor (4.5:1, or 3:1 for large text), measured with alpha compositing over the nearest opaque ancestor background |
| `a11y-heading-order` | note | Heading outline with a skipped level (for example h1 then h3) |
| `a11y-heading-count` | note | Zero or multiple h1 elements when headings exist |
| `a11y-no-headings` | note | No headings at all — PDF navigation depends on them |
| `a11y-generic-link` | note | Link text such as "click here" with no `aria-label` |
| `a11y-table-headers` | note | Data table with no header row |

Usage:

```bash
colophon lint report.html --a11y
colophon lint report.html --a11y --strict --json
```

- Warnings and notes are findings, not failures, unless `--strict` is passed.
- Errors (a broken image, no pages, conversion failure) fail the run.
- The audit never rasterizes; it reads the DOM and computed styles.
- The audit is on the source; it does not validate the produced PDF's tag tree.

## Tagged output: `--flow --tagged` / `--profile accessible`

The structure tag tree comes from Chromium's print pipeline at the exact engine
pin: `/StructTreeRoot`, `/MarkInfo`, and marked content are written by the
engine. Colophon's deterministic tail adds what the engine does not own
reliably:

- `/Lang` from the source `<html lang>`. When the source names no language, the
  tail deletes Chromium's locale fallback rather than claiming the printing
  machine's language (`lint --a11y` reports the missing source language).
- `ViewerPreferences /DisplayDocTitle true` so the document title is shown in
  the reader's title bar.
- A deterministic XMP packet with fixed dates, the Colophon producer, title /
  author / subject when supplied, and the PDF/UA-1 identifier
  (`pdfuaid:part 1`).
- Alternate descriptions on visible link annotations (the link's own URI).

Constraints and measured residue:

- **Flow-only.** Section mode merges prints per section; there is no shared
  structure tree. Passing `--tagged` with section layout exits 2.
- **No synthetic tags.** Colophon does not repair Chromium's structure tree.
- **Measured validator residue (veraPDF 1.30.3, PDF/UA-1):** 105 of 106 rules,
  809 of 811 checks. One rule (7.1) fails because the engine leaves pre-content
  page fill/clip operations unmarked. See [STANDARDS.md](STANDARDS.md).
- **PDF/UA-2 is shipped in the 0.10.0 line** as `--profile accessible2` /
  `--tagged2`, validator-gated fail-closed. See the next section.

## PDF/UA-2: `--flow --tagged2` / `--profile accessible2`

The PDF 2.0 accessibility profile keeps Chromium's tag tree but upgrades the
surrounding structure and identification, then requires a veraPDF `ua2` pass
(fail-closed, recorded in the receipt):

- `%PDF-2.0` header and `pdfuaid:part 2`, `pdfuaid:rev 2024` XMP;
- a single `Document` structure element as the structure-tree root's only
  child, in the PDF 2.0 namespace (`http://iso.org/pdf2/ssn`), with the root
  `/Namespaces` list;
- notes: `Note`/`Aside` structure elements paired with source notes are
  normalised to `/FENote` with stable IDs;
- Associated Files: source `<math>` elements are embedded as MathML
  (`application/mathml+xml`) Associated Files (`/AFRelationship /Supplement`);
  when Chromium provides a `Formula` structure element the file is attached
  to it and `Alt` text comes from the source `aria-label`/`alt`/text;
- structure destinations (`/SD`) for internal link annotations, catalog
  OpenAction, and outline bookmarks, pointing at the first structure element
  of the target page;
- optional `--attach` files and the structural preflight (fonts,
  embedded-file keys, single Document root, destinations) must pass.

`--tagged` remains the PDF/UA-1-shaped path. PDF/UA-2 is not a certification of
WCAG conformance, and Chromium's structure fidelity at the engine pin still
limits what automated checks can claim.

## Reading order

Tagged PDF structure order is what a screen reader follows. Today:

- The structure tree is Chromium's; it follows Chromium's normal document
  semantics.
- `colophon preview` and the local UI include a page inspector with a predicted
  tag / reading-order view of the source DOM, linked to the sheet boxes, plus
  findings linked to the DOM nodes that cause them. Its tags are predicted PDF
  structure tags from source elements, not the finished PDF tag tree.
- There is **no interactive reading-order editor** yet. Complex visual layouts
  (sidebars, absolute positioning, cards read in a different visual order) need
  careful source DOM ordering.
- An explicit reading-order authoring surface is on the roadmap. Until then,
  test with a screen reader and fix the source DOM order.

## Math, figures, and tables

- Put meaningful tables in semantic `<table>` with `<th>` headers and scope.
  `lint --a11y` flags headerless tables.
- Give meaningful images real `alt` text; use `alt=""` for decorative images.
- Charts should carry a text alternative and ideally a data table. A chart
  drawn on canvas without fallback text will not become accessible in the PDF.
- Footnote/note structure and MathML tagging are handled by the PDF/UA-2
  profile where the source provides `<math>` and note elements, and remain the
  source document's responsibility for PDF/UA-1.

## Manual review checklist

Before calling a high-stakes PDF accessible:

1. Run `colophon lint --a11y --strict` and fix source findings.
2. Produce tagged output with `--flow --tagged` (or `--profile accessible`).
3. Validate the artifact with a current validator (for example veraPDF UA-1
   profile) for the profile you claim; read the findings.
4. Open the PDF in a screen reader (NVDA/JAWS on Windows, VoiceOver on macOS)
   and navigate headings, tables, lists, links, and figures.
5. Check reading order and focus order, especially for multi-column or
   absolutely positioned layouts.
6. Check color contrast in the rendered PDF, not only in the source (opacity,
   overlaps, background images can change it).
7. Keep the receipt with the artifact and record any remaining manual findings.

## Planned accessibility work

- Reading-order workbench with explicit, reviewable overrides.
- Better authoring checks for charts, table header associations, and generated
  content.
- Richer source-to-structure mapping for notes/MathML when Chromium's tag tree
  does not expose the needed structure.

See [ROADMAP.md](ROADMAP.md).
