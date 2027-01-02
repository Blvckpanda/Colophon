# Library and HTTP API

## Package

```bash
npm install colophon-pdf
```

```js
import { convert } from 'colophon-pdf';
```

The package is `colophon-pdf`; the command is `colophon`. The legacy `tympan`
bin alias still resolves during the rename window. Types are declared in
`types/index.d.ts`.

## `convert(inputPath, options?)`

Converts one HTML file, URL, or stdin-scratch path to PDF and returns a
`ConvertResult`. It launches a browser unless `options.browser` is supplied.

```js
import { convert, writeReceipt, writeProofSheet } from 'colophon-pdf';

const result = await convert('report.html', {
  profile: 'archive',
  maxPages: 6,
  outline: true,
  probe: 'Total due',
  out: 'dist/report.pdf',
});

if (!result.verification.ok) {
  // page count, blank/clipped pages, probe, or page budget failed
  console.error(result.verification.pageBudget);
  process.exitCode = 1;
}

const receipt = writeReceipt(result, { input: 'report.html' }, 'dist/report.receipt.json');
await writeProofSheet(result, { input: 'report.html' }, 'dist/report-proof.pdf', receipt.receipt);
```

### Options

The full option list is declared in `types/index.d.ts`. The most important
options are described in [CLI.md](CLI.md); library-only options are:

| Option | Meaning |
|---|---|
| `emailMaxWidth` | Max image width for the email variant (default 1600) |
| `emailQuality` | JPEG quality for the email variant (default 0.82) |
| `out` / `emailOut` | Explicit output paths |
| `verify` | Set `false` to skip verification (incompatible with `maxPages`) |
| `contentCheck` | Set `false` to skip the HTML-vs-PDF text completeness check (default `true`) |
| `contentThreshold` | Minimum share (`0` to `1`) of source letters and digits required in the PDF (default `1`) |
| `allowMissingAssets` | Set `true` to report a missing local stylesheet or image without failing verification |
| `pageTimeout` | Milliseconds before an unsettled page is abandoned (default `120000`, `0` disables) |
| `showHidden` | Set `true` to also print sections the page hides, such as inactive tabs |
| `maxPages` | Positive integer page budget: runs the bounded fit plan and fails verification only if still over |
| `fit` | Page-budget fit options (`{ alternateTemplate, slot }`); requires `maxPages`. The alternate template is an HTML string containing the slot marker exactly once (default `DEFAULT_FIT_SLOT`, `<!-- colophon-slot -->`) |
| `profile` | `'web' \| 'document' \| 'accessible' \| 'archive' \| 'archive4' \| 'archive4e' \| 'accessible2' \| 'print' \| 'einvoice'` |
| `pdfa4` / `pdfa4Conformance` | Flow-only PDF/A-4 claim (`4`, `4e`, or `4f`); validator-gated fail-closed with veraPDF flavours `4`/`4e`/`4f`. `attachments` auto-select `4f` unless `4e` is explicit |
| `tagged2` | Flow-only PDF/UA-2 claim; validator-gated fail-closed. Allowed combined with `pdfa4` (including `4e`) only when both validators pass |
| `attachments` | Files embedded as Associated Files (`[{ name, data, encoding?, mimeType?, description?, afRelationship? }]`); requires `pdfa4` or `tagged2`. Under 4e engineering files carry a valid `AFRelationship` (`Source`/`Data`/`Supplement`/...), plus F/UF/EF and a MIME subtype |
| `pageFooter` | Flow-only running footer in the bottom margin; supports `{page}`, `{pages}`, and `{title}` (title resolves from `title` or source `<title>`, page tokens are print-engine counters). Recorded as the resolved template (title substituted, page tokens retained) on the result, receipt, proof sheet, and JSON report |
| `pageHeader` / `pageHeaderSkipFirst` | Flow-only running header in the top margin; supports `{page}`, `{pages}`, and `{title}` (title resolves from `title` or source `<title>`, page tokens are print-engine counters). `pageHeaderSkipFirst: true` omits it on page 1 and requires `pageHeader`. Recorded as the resolved template (title substituted, page tokens retained) and skip boolean on the result, receipt, proof sheet, and JSON report |
| `validatorPath` / `validatorTimeoutMs` | External veraPDF-compatible CLI and timeout for the PDF 2.0 and einvoice (`3b`) gates (default `COLOPHON_VERAPDF` or `verapdf`) |
| `print` / `pdfx` / `bleed` / `cropMarks` | Flow-only PDF/X print contract (`X-4` default or `X-6`; bleed 0..2 in, default 0.125; crop marks default true) |
| `iccProfile` / `iccProfileName` | Base64-encoded custom ICC output profile and display name for print (default vendored sRGB) |
| `spotColors` | Array of `Name:c,m,y,k:#rrggbb` strings or `{ name, cmyk, rgb }` objects; matching RGB `rg`/`RG` operators are rewritten to Separation spot colors |
| `impose` / `gutter` | Flow-only print imposition: `impose` is a `COLSxROWS` grid string (sides 1..4), `booklet` for saddle-stitch, or `{ mode, columns, rows }`; `gutter` is the inches between placed trim pages (0..2, default 0.125, requires `impose`). Plan recorded on `result.print.imposition` |
| `pdfxValidatorPath` | Optional external PDF/X validator (`--validate <file> --standard PDF/X-4\|PDF/X-6`), fail-closed when configured (default `COLOPHON_PDFX_VALIDATOR`) |
| `einvoice` / `einvoiceXml` | Flow-only Factur-X/ZUGFeRD contract on PDF/A-3b; `einvoiceXml` is the CII `CrossIndustryInvoice` XML string (required unless `invoiceData` is given) |
| `invoiceData` | Structured invoice data (an `InvoiceInput` object, or a JSON/HTML string) used to author the CII XML at the `MINIMUM` or `EN 16931` level instead of supplying `einvoiceXml`; cannot combine with `einvoiceXml`. See “Factur-X XML authoring” below |
| `einvoiceFileName` / `einvoiceConformance` / `einvoiceVersion` | Embedded XML filename (default `factur-x.xml`), conformance override, and XMP version (default `1.0`) |
| `facturxValidatorPath` | Mustangproject-compatible Factur-X validator for the einvoice gate (default `COLOPHON_MUSTANG` or `mustang`) |
| `inspector` | `true` collects the page-layout inspector model in `result.inspector` (section layout; uses the existing measurement pass) |
| `browser` | Reuse an existing Playwright browser (batch/caller-owned) |
| `executablePath` | Explicit Chromium executable path |
| `onProgress` | `(event, data) => void` |
| `perInput` | In `convertMany` only: per-input option overrides |

On the `pdfa4` + `pdfa4Conformance: '4e'` path, elements in a local source HTML
document carrying `data-engineering-model` (for example
`<figure data-engineering-model="models/pump.u3d">`) have their local `.u3d` or
`.prc` file embedded as a PDF 3D annotation: a `/Type /3D` stream (`Subtype`
`U3D`/`PRC`), a `/Subtype /3D` annotation with `/3DD`, `/Rect`, Print flag,
appearance stream and `/AF` Associated File carrying
`/AFRelationship /Source`. Local paths (relative, or absolute inside that
directory) are confined to the source document's real directory (symlinks
included), capped at 16 models and 64 MiB each, and reject unsupported
extensions, missing files and escapes. The source file must be a local input;
capture bundles inline resolved model bytes for replay. Annotation placement
and output bytes are deterministic, and model names/descriptions/bytes enter
the input content hash when present.

`convert` applies `options.preset` and then `options.profile` before rendering;
explicit values win through nullish merging. `maxPages` requires verification.
A conversion with `verify: false` and `maxPages` throws before launching a
browser. With `maxPages`, Colophon runs a bounded fit plan (readable shrink
ladder floor 0.9, reflow to flow, optional alternate template/slot), records
it in `result.fitPlan`, and fails verification only when the budget still
cannot be met. Malformed `fit` options (missing slot marker, no `maxPages`)
throw before launching a browser.

### Result

`ConvertResult` includes:

- `master`, optional `email`, `emailStats`;
- `detection` (strategy, confidence, sections);
- `geometry`, `background`, `contentMaxWidth`, `contentWidthRequested`;
- `contentHash` and `profile`;
- `layout` (`'section'` or `'flow'`), `layoutChoice`, `fitPlan` (when
  `maxPages` was set: chosen strategy/scale, ordered attempts, readable floor
  and ladder, skipped strategies, per-section overflow reasons);
- `pages`, `quality`, `audit`;
- `verification` (shape depends on layout; includes `pageBudget` when set);
- flow furniture: `pageNumbers`, `pageFooter`, `pageHeader` (resolved templates:
  `{title}` substituted; `{page}`/`{pages}` retained as per-page tokens), and
  `pageHeaderSkipFirst`; the same header and footer fields appear in the JSON
  report, receipt, and proof sheet;
- `pdfa4` / `tagged2` tail records when requested (`pdfa4` carries `claim`, `part`, `rev`, `conformance`, `flavour`, including `PDF/A-4e` with `conformance: 'E'` and `flavour: '4e'`), and `standardsValidation`
  (the fail-closed validator gate: `{ ok, validator: { name, version },
  claims, findings, error, preflight, structure }`, plus
  `additionalValidators` for einvoice's Factur-X result and `preflightOnly` for
  print without an external validator);
- `print` / `einvoice` tail records and the top-level `preflight` summary
  `{ ok, findings }` when those profiles ran; `result.print.imposition` holds
  the imposition plan (`mode`, grid/slots, gutter, source/sheet counts,
  `foldedSheets`, `blankSlots`, sheet size and 1-based `placements`) when
  `impose` was requested, and is null otherwise; `result.einvoice.xmlConformance`
  and `xmlGuideline` record the inferred Factur-X level and guideline (including
  generated XML from `invoiceData`);
- `inspector` when `inspector: true` (section layout): page/margin boxes, break
  decisions, collected source elements with overflow/clipping flags,
  source-to-page mapping, predicted tag/reading-order list, linked findings,
  and summary counts;
- pass records: `toc`, `outline`, `fillPolicy`, `minify`, `stamp`, `split`,
  `tagged`, `pdfa`, `pdfa4`, `tagged2`, `print`, `einvoice`, `preflight`,
  `a11y`, `assetInlining`.

See `types/index.d.ts` for the complete typed shape.

## `convertMany(inputs, options?)`

Converts several inputs through one warm browser and returns
`{ ok, entries }`. Each entry is `{ input, ok, result, error }`. Use
`perInput(input, index)` to vary output paths or options per input.

```js
import { convertMany } from 'colophon-pdf';

const batch = await convertMany(['a.html', 'b.html'], {
  perInput: (input) => ({ out: `dist/${input.replace(/\.html$/, '')}.pdf` }),
  profile: 'document',
});
```

A failed input never drops the rest; `ok` is true only if every entry succeeded
and passed verification.

## Variable-data batch conversion

```js
import { convertRecords } from 'colophon-pdf';

const summary = await convertRecords('invoice.html', 'customers.csv', {
  outDir: 'dist/invoices',
  receiptDir: 'receipts',
  proof: true,
  profile: 'document',
  maxPages: 1,
});
// summary.records[i].pdf, .receipt (full deterministic receipt), .fitPlan, .ok, ...
```

Converts one local HTML template once per record from a `.csv` or `.json` data
file through one warm browser. Every `ConvertOptions` field applies to each
record (including profiles, flow, `maxPages`/`fit`, verification and a
caller-supplied `browser`), so page-budget fitting runs per PDF.

| Function / value | Behavior |
|---|---|
| `convertRecords(templatePath, dataPath, options?)` | Returns a `RecordsSummary` (`schema: 'colophon-variable-batch'`, version `1.0`) with `ok`, `count`, `passed`, `failed`, `outDir`, and `records[]`. Each record entry has `index`, `label`, `ok`, `pdf`, `receipt`, `receiptPath`, `proofPath`, `pages`, `bytes`, `layout`, `contentHash`, `verificationOk`, `fitPlan`, and `error`. `options.outDir` defaults to `<template>-records` beside the template; `receiptDir` writes `<pdf>.receipt.json` per record; `proof: true` writes `<pdf>-proof.pdf` per record. |
| `parseCsvRecords(text)` | Pure CSV parser: header row required (unique non-empty placeholder names), quoted fields/escaped quotes/embedded newlines and blank lines handled; rejects ragged rows, malformed quoting, header-only data and more than `MAX_VARIABLE_RECORDS`. |
| `parseJsonRecords(text)` | Pure JSON parser: accepts an array of flat objects with string/number/boolean/null values (coerced to text); rejects malformed JSON, non-array/empty data, nested values, invalid field names and more than `MAX_VARIABLE_RECORDS`. |
| `loadDataRecords(dataPath)` | Reads a `.csv` or `.json` data file and returns the normalized record objects (`Record<string, string>`). |
| `templatePlaceholders(template)` / `substituteTemplate(template, record, index?)` | List unique `{{field}}` placeholders and substitute one record with HTML-escaped values (single pass; missing fields throw with the record number). |
| `defaultRecordsOutDir(templatePath)` | Default output directory: `<template>-records` beside the template. |
| `MAX_VARIABLE_RECORDS` | Hard record cap (500); exceeding it fails before any conversion. |
| `RECORDS_SCHEMA`, `RECORDS_SCHEMA_VERSION` | Summary schema identifier and version. |

Output PDFs are named `<template-basename>-001.pdf`, `-002.pdf`, ... (at least
three zero-padded digits), so data fields never choose paths. Malformed data,
missing placeholders or an unsupported data file extension throw before a
browser launches. A failed record is captured as `ok: false` with `error`; the
remaining records still convert and the summary has `ok: false`.

## Factur-X XML authoring

```js
import { buildCrossIndustryInvoiceXml, loadInvoiceData, convert } from 'colophon-pdf';

// Author the CII XML directly (JSON object, JSON string or HTML string).
const xml = buildCrossIndustryInvoiceXml({
  conformance: 'EN 16931', // or 'MINIMUM' (default EN 16931)
  invoice: { number: 'INV-2024-001', issueDate: '2024-01-31', currency: 'EUR' },
  seller: { name: 'Acme SARL', vatId: 'FR12345678901', country: 'FR', city: 'Paris' },
  buyer: { name: 'Client SA', country: 'FR', city: 'Bordeaux' },
  lines: [
    { description: 'Widget', quantity: 2, unit: 'C62', unitPrice: 10.5, vatRate: 20 },
  ],
});

// Or let convert() author the XML from structured data and pass it through
// the existing einvoice profile (Flow-only).
await convert('invoice.html', {
  profile: 'einvoice',
  invoiceData: xmlData, // object or JSON/HTML string
});
```

The data model is strict and shared by JSON and HTML:

- `invoice`: `number`, `issueDate` (`YYYY-MM-DD` or `YYYYMMDD`), `currency`
  (3-letter ISO code), optional `typeCode` (default `380`), `dueDate` and
  `buyerReference`.
- `seller`: `name`, 2-letter `country`, and `vatId` or `taxId` (plus optional
  `legalId`, `street`, `postcode`, `city`, `email`). EN 16931 also needs
  `vatId` or `legalId`; a tax number alone is refused.
- VAT categories `E`, `AE`, `K`, `G` and `O` carry an exemption reason. Give
  `exemptionReason` or `exemptionReasonCode` on a line or `taxes` entry. Only
  `E` requires it; the others default to their standard `VATEX-EU-*` code.
  `AE` and `K` need both VAT ids, `G` needs the seller's, `O` allows neither
  and cannot be mixed. `K` also needs `invoice.deliveryDate`
  (`invoice.deliveryCountry` defaults to the buyer's country).
- `buyer`: `name`, 2-letter `country` (plus optional `vatId`/`taxId`, `legalId`,
  address fields, `email`).
- `lines` (alias `items`): at least one line with `description`, positive
  `quantity`, non-negative `unitPrice`, `vatRate` (0..100), optional `unit`
  (default `C62`), `vatCategory` (default `S` when rate > 0, `Z` at 0),
  `id` and `lineTotal`.
- Optional `taxes` (`[{ category, rate, basis, amount }]`) and `totals`
  (`{ net, tax, gross, due }`) are validated against the computed values with
  clear errors; line totals and VAT groups are computed with deterministic cent
  rounding.

HTML uses data attributes and a line table:

```html
<article data-invoice data-number="INV-1" data-issue-date="2024-01-31"
  data-currency="EUR" data-conformance="EN 16931"
  data-total-net="21.00" data-total-tax="4.20" data-total-gross="25.20" data-total-due="25.20">
  <section data-seller data-name="Acme SARL" data-vat-id="FR12345678901"
    data-street="1 Rue" data-postcode="75001" data-city="Paris" data-country="FR"></section>
  <section data-party="buyer" data-country="FR">
    <span data-field="name">Client SA</span>
    <span data-field="city">Bordeaux</span>
  </section>
  <table data-invoice-lines>
    <thead><tr><th data-field="description">Description</th><th data-field="quantity">Qty</th>
      <th data-field="unit">Unit</th><th data-field="unit-price">Unit price</th>
      <th data-field="vat-rate">VAT %</th></tr></thead>
    <tbody><tr><td>Widget</td><td>2</td><td>C62</td><td>10.50</td><td>20</td></tr></tbody>
  </table>
</article>
```

`<table data-invoice-lines>` headers without `data-field` are recognized by
common names (`Description`, `Qty`, `Unit`, `Unit price`, `VAT %`, ...).
`[data-invoice-line]` elements with `data-description`, `data-quantity`,
`data-unit-price`, `data-vat-rate`, etc. are an alternative to the table.
Seller/buyer fields can also be flat root attributes (`data-seller-name`,
`data-seller-vat-id`, `data-seller-country`, ...). Required fields are
validated before any XML is written; `MINIMUM` output omits line items and the
header VAT breakdown while keeping validated totals, and `EN 16931` output
includes lines and VAT groups. The guideline URN is inferred by the existing
einvoice profile and recorded in `result.einvoice.xmlConformance` /
`xmlGuideline` and the receipt.

| Function / value | Behavior |
|---|---|
| `parseInvoiceJson(text)` | Parse a JSON invoice object string; rejects malformed JSON and non-objects. |
| `parseInvoiceHtml(html)` | Parse HTML invoice data attributes/tables (no DOM dependency); rejects a missing `data-invoice` root or line source. |
| `parseInvoiceSource(text, { format? })` | Auto-detect JSON or HTML (or force `format: 'json' \| 'html'`). |
| `normalizeInvoiceData(input, { conformance?, format? })` | Validate and normalize invoice data, compute line totals, VAT groups and header totals, and return the normalized object (`InvoiceData`). |
| `loadInvoiceData(filePath, { conformance? })` | Read a `.json`, `.html` or `.htm` file and return normalized, validated invoice data. |
| `buildCrossIndustryInvoiceXml(input, { conformance?, format? })` | Pure deterministic CII `CrossIndustryInvoice` XML at the `MINIMUM` or `EN 16931` level; accepts an object, JSON string, HTML string or normalized data. |
| `FACTURX_MINIMUM_GUIDELINE`, `FACTURX_EN16931_GUIDELINE`, `INVOICE_AUTHORING_LEVELS`, `MAX_INVOICE_SOURCE_BYTES` | Profile guideline URNs, supported authoring levels (`MINIMUM`, `EN 16931`), and the 16 MiB source cap. |

## Presets and profiles in code

```js
import {
  PROFILES, PROFILE_NAMES, applyProfile, profileDefaults,
  PRESETS, PRESET_NAMES, applyPreset, presetDefaults,
} from 'colophon-pdf';

const opts = applyProfile('accessible', applyPreset('book', {}));
// { flow: true, pageNumbers: true, toc: true, footerFromTitle: true,
//   margins: { top: 0.6, bottom: 0.6 }, tagged: true, profile: 'accessible' }
```

- `applyProfile(name, options)` / `applyPreset(name, options)` return a merged
  copy; explicit values win via `??`; unknown names throw.
- `profileDefaults` / `presetDefaults` return copies of the table entry.
- `PROFILE_NAMES` is `['web', 'document', 'accessible', 'archive', 'archive4', 'archive4e', 'accessible2', 'print', 'einvoice']`.
- `PRESET_NAMES` is `['deck', 'report', 'book', 'invoice', 'contract']`.

## Proof and receipt helpers

```js
import {
  buildReceipt, writeReceipt, verifyReceipt,
  buildProofSheetPdf, writeProofSheet,
  sha256Hex, applyPageBudget,
  RECEIPT_SCHEMA_VERSION,
} from 'colophon-pdf';
```

| Function | Behavior |
|---|---|
| `buildReceipt(result, meta?)` | Returns the deterministic receipt object; reads the finished PDF to hash it. `meta` accepts `{ input, renderedAt }`. |
| `writeReceipt(result, meta, outPath)` | Writes pretty JSON (creating parent dirs) and returns `{ path, receipt }`. |
| `verifyReceipt(receipt, pdfBytes)` | Pure; verifies a parsed receipt against the PDF bytes (SHA-256, byte count, receipt id, schema, status, standards claims, standards validation consistency). Returns `{ ok, receiptId, expectedReceiptId, pdfSha256, status, checks, errors }` without filesystem or validator access. |
| `buildProofSheetPdf(receipt)` | Async; returns the one-page proof PDF bytes. |
| `writeProofSheet(result, meta, outPath, receipt?)` | Async; writes the proof PDF using the supplied receipt or a freshly built one. Returns `{ path, receipt, bytes }`. |
| `sha256Hex(value)` | Lowercase SHA-256 hex of a string or bytes. |
| `applyPageBudget(verification, maxPages)` | Pure; adds `pageBudget` and adjusts `ok`. |
| `prepareFit(fit, maxPages)` | Pure; validates/normalizes fit options and materializes the alternate template's slot. |
| `buildCandidates`, `pickBestAttempt`, `overflowReasons`, `buildFitRecord` | Pure page-budget fit-plan arithmetic: candidate order, selection, per-section overflow reasons, recorded plan. |
| `FIT_FLOOR`, `FIT_LADDER`, `FIT_STRATEGIES`, `DEFAULT_FIT_SLOT`, `MAX_FIT_ATTEMPTS` | Readable floor (0.9), fixed ladder, strategy names, default slot marker, and attempt cap. |
| `normalizePdf2Options`, `normalizeAttachments`, `applyPdf2Tail`, `applyPdf2Destinations`, `inspectEngineeringContent`, `checkPdf2Structure` | PDF 2.0 claim validation, attachment normalization, structured tail, structure destinations, PDF/A-4e engineering inspection (3D streams/annotations, `/3DD`, `/AF` Source), and structural preflight. |
| `collectPdf2SourceInPage`, `inlineEngineeringModelsInPage`, `normalizeEngineeringModels`, `resolveEngineeringModels` | Source feature collection (MathML, notes, `data-engineering-model` references), bundle-snapshot model inlining, engineering model validation, and confined local `.u3d`/`.prc` resolution. |
| `validateWithVeraPdf`, `parseVeraPdfXml`, `claimsForPdf2`, `resolveValidatorCommand` | Fail-closed external validator runner and exact-findings parser for PDF/A-4/4f/4e, PDF/UA-2, and PDF/A-3b. |
| `normalizePrintOptions`, `parseSpotColor`, `normalizeSpotColors`, `validateIccProfileBytes`, `buildPrintXmp`, `rewriteSpotColors`, `applyPrintTail`, `checkPrintStructure` | Print contract validation, spot-color parsing and content rewriting, ICC header validation, PDF/X XMP, tail application (output intent, boxes, bleed/marks, imposition), and structural preflight. |
| `normalizeImposeOption`, `planImposition`, `validateImpositionPlan` | Pure imposition option parsing, N-up/booklet sheet math and page-order planning, and plan validation (arithmetic, ordering, geometry) used by print preflight. |
| `normalizeEinvoiceOptions`, `inferFacturxConformance`, `isCrossIndustryInvoiceXml`, `buildEinvoiceXmp`, `applyEinvoiceTail`, `checkEinvoiceStructure` | Factur-X option/XML validation, conformance inference, PDF/A-3b + Factur-X XMP, embedded Alternative XML tail, and structural preflight. |
| `parseInvoiceJson`, `parseInvoiceHtml`, `parseInvoiceSource`, `normalizeInvoiceData`, `loadInvoiceData`, `buildCrossIndustryInvoiceXml`, `FACTURX_MINIMUM_GUIDELINE`, `FACTURX_EN16931_GUIDELINE`, `INVOICE_AUTHORING_LEVELS`, `MAX_INVOICE_SOURCE_BYTES` | Factur-X CII XML authoring from JSON or HTML invoice data at the `MINIMUM` or `EN 16931` level, with required seller/buyer/line/tax/total validation and deterministic arithmetic. |
| `parseMustangXml`, `validateWithFacturx`, `probeFacturxValidator`, `resolveFacturxCommand`, `validateWithPdfx`, `resolvePdfxCommand`, `probeValidator` | Fail-closed Mustangproject Factur-X gate, optional PDF/X external gate, and validator availability probes. |
| `PDF2_VERSION`, `PDF2_HEADER`, `PDF2_NAMESPACE`, `PDF_A4_PART`, `PDF_A4_REV`, `PDF_A4F_CONFORMANCE`, `PDF_A4E_CONFORMANCE`, `PDF_UA2_VERSION`, `PDF_UA2_REV`, `AF_RELATIONSHIPS`, `ENGINEERING_MODEL_FORMATS`, `MAX_ENGINEERING_MODELS`, `MAX_ENGINEERING_MODEL_BYTES`, `VALIDATOR_NAME`, `FACTURX_FILENAME`, `FACTURX_VERSION`, `FACTURX_NAMESPACE`, `FACTURX_CONFORMANCE_LEVELS`, `PDFX_STANDARDS`, `PRINT_OUTPUT_INTENT` | PDF 2.0, engineering model, Factur-X, and print identification/namespace/relationship and validator constants. |
| `buildInspectorReport`, `buildLayoutTrace`, `formatLayoutTrace`, `writeLayoutTrace`, `traceFileName` | Page-layout inspector model from existing measurements; standalone layout trace (schema `colophon-layout-trace`), serialization, and file write. |
| `buildPageBoxes`, `predictedPdfTag`, `headingLevel`, `linkFindings`, `collectInspectorInPage` | Page/margin/content box geometry, expected PDF tag mapping, finding-to-DOM linking, and the serialized in-page element collector. |
| `INSPECTOR_SCHEMA`, `INSPECTOR_TRACE_SCHEMA`, `INSPECTOR_VERSION`, `INSPECTOR_MAX_ELEMENTS` | Inspector/trace schema and version constants, and the per-page element cap. |

The library does **not** automatically write receipts on `convert()`. Call the
helpers (or use the CLI `--receipt` / `--proof` flags) when you want side
artifacts. Receipts and proof sheets never modify the master PDF. See
[RECEIPT.md](RECEIPT.md).

## Capture bundles and replay

```js
import { bundle, replay } from 'colophon-pdf';

// Convert, write the PDF + capture bundle, return a ConvertResult with .bundle
const captured = await bundle('brief.html', {
  out: 'dist/brief.pdf',
  bundleOut: 'dist/brief.colophon.json',
});

// Replay offline from the bundle; verifies bytes, pages and receipt identity.
const replayed = await replay('dist/brief.colophon.json', { out: 'replay/brief.pdf' });
if (!replayed.bundle.ok) {
  console.error(replayed.bundle.matches, replayed.bundle.engineProblems);
}
```

| Function / value | Behavior |
|---|---|
| `bundle(input, options?)` | Runs `convert()` with capture enabled, writes the bundle JSON (`bundleOut`, default `defaultBundlePath(input)`), and returns the result with `bundle: BundleInfo`. `options` accepts `ConvertOptions` + `bundleOut`; PDF 2.0 claims and attachment data are stored, `validatorPath` is a runtime choice and is not stored. |
| `replay(bundlePath, options?)` | Loads/validates the bundle, checks engine pins, runs conversion offline from the snapshot and captured response map, and returns the result with `bundle: BundleInfo`. Options: `out`, `emailOut`, `allowEngineMismatch`. Rendering options come from the bundle. |
| `loadBundle(path)` | Reads and validates a bundle file; throws with `code` `BUNDLE_NOT_FOUND`, `BUNDLE_INVALID`, or `BUNDLE_TAMPERED`. |
| `validateBundle(object)` | Pure structural + integrity hash validation → `{ ok, errors }`. |
| `computeBundleHash(bundle)` / `stableStringify(value)` | Canonical JSON / SHA-256 integrity hash (excluding `bundleHash`). |
| `defaultBundlePath(input, cwd?)` / `defaultReplayPath(bundlePath)` | Default filenames (`<base>.colophon.json`, `<bundle>.pdf`). |
| `assertEngineCompatible(bundle, { allowEngineMismatch? })` | Compares Colophon + Playwright versions; throws `ENGINE_MISMATCH` unless allowed. |
| `BUNDLE_FORMAT`, `BUNDLE_FORMAT_VERSION`, `BUNDLE_EXTENSION`, `MAX_BUNDLE_BYTES`, `MAX_SOURCE_HTML_BYTES` | Format constants and load limits. |

`result.bundle` contains `format`, `formatVersion`, `bundleHash`,
`sourceHtmlSha256`, `sourceLabel`, `expected`, `actual`, `matches`
(`pdf`, `bytes`, `pages`, `receipt`), `engineMatch`, `engineProblems`,
`browserMismatch`, `ok`, and `path`. A plain `convert()` result has no
`result.bundle` (`undefined`). See [BUNDLE.md](BUNDLE.md) for the format,
guarantees, and limits.

## Page inspector and trace

```js
import {
  buildPreviewReport, buildLayoutTrace, writeLayoutTrace,
} from 'colophon-pdf';

const report = await buildPreviewReport({ input: 'report.html' });
const trace = buildLayoutTrace(report); // { schema: 'colophon-layout-trace', pages, readingOrder, findings, ... }
writeLayoutTrace(report, 'report.trace.json');
```

`buildPreviewReport()` returns `report.inspector` (schema
`colophon-layout-inspector`): per-page page/margin/content boxes, break
decisions, source elements with overflow/clipping flags, source-to-page mapping,
the predicted tag/reading-order list, and lint findings linked to their DOM
nodes (`finding.node` / `finding.nodes`). `createPreviewServer()` accepts a
`tracePath` option (the CLI `preview --trace <file>` flag), serves the current
trace at `GET /trace`, and exposes `trace()` / `traceError()` on the returned
server handle. `convert({ inspector: true })` collects the same model into
`result.inspector` on the existing section measurement pass; the local UI serves
it at `GET /inspector` and `GET /trace` behind its per-session token. The
inspector covers section-layout sheet previews; the tag list is the source
reading order with predicted PDF tags, not a second structure-tree writer.

## Local UI batch conversion

The local UI (`colophon-ui`, `src/ui/server.js` + `src/ui/batch.js`) exposes a
batch conversion screen backed by token-gated local routes. The browser sends
the chosen template and optional CSV/JSON data file contents as JSON; the server
validates them with `parseCsvRecords()` / `parseJsonRecords()` and
`substituteTemplate()`, then converts one record per `convertMany()` job on the
existing `createJobQueue()` worker pool (one warm browser, no new layout engine).
PDFs and receipts stay in the session temp work dir; snapshots expose URLs and
counts, never paths.

| Route | Behavior |
|---|---|
| `POST /batch` | Body `{ template: { name, html }, data?: { name, text }, profile?, maxPages? }`. Validates everything before any browser work (400 with the real error on malformed data, missing placeholders, bad profile or budget, unsupported extension, or the 500-record cap). Returns `{ ok, batch }` with queued records. Without `data`, the template converts once as-is. |
| `GET /batch/:id` | Batch snapshot: `status`, `template`, `data`, `options`, `counts` (`total`, `passed`, `failed`, `skipped`, `queued`, `converting`, `pending`, `pdfCount`), `records[]` (`index`, `label`, `status`, `pages`, `bytes`, `error`, `receiptStatus`, `receiptId`, `verification` (`ok`, `status`, `passed`, `failed`, `total`, `summary`), `hasPdf`, `hasReceipt`, `hasProof`, `pdfUrl`, `receiptUrl`, `proofUrl`, `finishedAt`), and `downloadUrl`. |
| `GET /batch/:id/records/:n/pdf` | One record's PDF (only after it is produced; failed verification still keeps its artifact for inspection). |
| `GET /batch/:id/records/:n/receipt` | `{ ok, receipt }` — the full deterministic receipt for that record. |
| `GET /batch/:id/records/:n/proof` | The deterministic one-page proof sheet PDF generated beside that record's receipt (404 when no receipt/proof exists). |
| `POST /batch/:id/records/:n/retry` | Re-queues a finished record (409 while still queued/converting). |
| `GET /batch/:id/download` | Deterministic store-only ZIP (`<template-base>-batch.zip`) with each ready record's PDF followed by its receipt JSON and proof sheet PDF beside it, in record order and with safe basenames (`<base>-NNN.pdf`, `<base>-NNN.receipt.json`, `<base>-NNN-proof.pdf`), followed last by `manifest.json`. Records without a ready PDF are omitted, only artifacts that exist are added (PDF-only fallback when receipts/proofs are absent), and repeated downloads are byte-identical. `manifest.json` (schema `colophon-batch-manifest`, version `1.0`) lists `template`, `profile`, `maxPages`, the included `records` (`index`, `label`, `status`, `receiptId`), and `files` in ZIP order (`name`, `kind` `pdf`/`receipt`/`proof`, `recordIndex`, `bytes`, `sha256`), omitting failed records without artifacts and excluding the manifest itself. |

Every route requires the session token and loopback Host check, like the rest of
the local UI. The batch screen provides template/data drop zones, profile chips,
an optional page budget, record rows with thumbnails, status pills, page count,
receipt status and Open PDF / View receipt / Proof sheet / Retry / Details
actions, distinct empty/loading/error states, and a sticky summary bar with
pass/fail/skip counts and Download all. Each record's Details action expands an
inline panel mirroring the History detail panel, showing its verification
summary, output size, pages/checks, receipt status/id, proof sheet availability,
and error while keeping the existing row actions and narrow two-line layout.

## Local UI conversion history

`colophon-ui` records completed single conversions and finished batch records in
its in-session conversion history (newest first). The store is memory-backed for
the session: PDFs, receipts, and proof sheets stay in the session temp workdir
(single conversions and batch records get deterministic receipts and proof
sheets through the same receipt library) and are deleted when the UI server
closes; snapshots expose URLs and counts, never
filesystem paths. A failed single conversion (or a retry whose source vanished)
stays listed as `failed` with its error and no stale PDF/receipt/proof URLs.

| Route | Behavior |
|---|---|
| `GET /history` | `{ ok, history }` — newest-first completed conversions with `id`, `kind` (`single`/`batch`), `source`, `profile`, `pages`, `bytes`, `status` (`passed`/`failed`), `receiptStatus`, `receiptId`, `error`, `verification` (`ok`, `status`, `passed`, `failed`, `total`, `summary`), `createdAt`, `finishedAt`, `pdfUrl`, `receiptUrl`, `proofUrl`, and `retryUrl`. |
| `GET /history/:id/pdf` | The stored PDF for a single conversion or a finished batch record. |
| `GET /history/:id/receipt` | `{ ok, receipt }` — the full deterministic receipt for that conversion. |
| `GET /history/:id/proof` | The deterministic one-page proof sheet PDF generated beside that conversion's receipt (404 when no receipt/proof exists). |
| `POST /history/:id/retry` | Re-runs a single conversion from its original source/options (updating the entry in place) or re-queues a finished batch record; returns `{ ok, entry }` or `{ ok, pending: true }`. |
| `DELETE /history` | Clears all session history entries and removes their session PDF, receipt, and proof sheet copies (including session batches); returns `{ ok, cleared, history: [] }`. |
| `GET /history/export?filter=all\|passed\|failed&q=<search>` | Token-gated downloadable JSON of the current history view as `{ ok, filter, query, count, history }` with `content-disposition: attachment; filename="colophon-history.json"`. Filtering and case-insensitive search match the History screen (source, profile, kind, status); each entry carries source, profile, status, pages, bytes, timestamps, receipt id, verification summary, and artifact URLs. Invalid filters return 400. |
| `POST /history/retry-failed` | Re-runs every failed single conversion sequentially and re-queues every failed batch record; returns `{ ok, retried, pending, history }` with the refreshed newest-first history snapshot. |

The History screen is a full-screen local UI view with the brand header and
connection status, All/Passed/Failed filter chips and a search field, a
single-column card list newest first (document icon, source name, profile badge,
relative time, page count, verification status pill, and Open PDF / View
receipt / Proof sheet / Retry actions), expandable detail with the verification
summary and output size, distinct empty/loading/error states, and narrow-screen
rows that collapse to two lines with the actions in a bottom row. It also
provides an Export JSON action for the current filter/search view, a Retry
failed action (disabled with no failed entries), and a Clear
history button with an in-page confirmation panel; clearing removes every
session entry and stored artifact and shows the empty state.

## Local UI saved templates

`colophon-ui` includes a Saved templates screen backed by the session store and
token-gated `/templates` routes. Templates are stored in memory for the session
(no files are written); saving captures a named HTML template with its default
profile and page budget, listing is newest first, and templates can be edited in
place, loaded into the batch setup, deleted, or exported and imported as a
templates JSON file. Editing replaces the stored template name, HTML, profile,
and page budget through the same validation as save, preserving `id`,
`createdAt`, and list position while updating `updatedAt`, byte size, and
preview, and archives the previous version into a newest-first revision history
capped at five entries. Snapshots expose the template name, profile, page
budget, byte size, timestamps, a short preview of the first lines of HTML, the
HTML itself, and its `revisions` (`id`, `name`, `profile`, `maxPages`, `bytes`,
`preview`, `html`, `updatedAt`); deleting a template clears its revision history.

| Route | Behavior |
|---|---|
| `GET /templates` | `{ ok, templates }` — newest-first saved templates with `id`, `name`, `profile`, `maxPages`, `bytes`, `preview`, `html`, `createdAt`, `updatedAt`, `revisions`. |
| `POST /templates` | Body `{ name, html, profile?, maxPages? }`. Validates the name (non-empty, 160 chars max), non-empty HTML, profile in the profile list (default `web`), and positive integer page budget (optional); returns `{ ok, template }` with an empty `revisions` list. The session holds at most 100 templates (`409` over the limit). |
| `GET /templates/:id` | `{ ok, template }` for one saved template, including its HTML and `revisions` (newest previous revision first); `404` when missing. |
| `PUT /templates/:id` | Body `{ name, html, profile?, maxPages? }`; replaces the saved template with the same validation as save, preserving `id`, `createdAt`, and list order while updating `bytes`, `preview`, and `updatedAt` (always later than the previous timestamp). The replaced version is archived as a revision (with its original `updatedAt` timestamp), keeping at most five newest revisions; returns `{ ok, template }`. `404` when missing, `400` for validation errors, `415` for non-JSON bodies; rejected updates leave the template and revisions untouched. |
| `PATCH /templates/:id` | Same full-replacement update and revision-archiving semantics as `PUT /templates/:id`. |
| `DELETE /templates/:id` | Removes one saved template (and clears its revision history) and returns `{ ok, deleted: true, id }`; `404` when missing. |
| `GET /templates/export` | Downloads all saved templates as `colophon-templates.json` (`content-disposition: attachment; filename="colophon-templates.json"`): `{ ok, count, templates }` with each template reduced to `{ name, profile, maxPages, html }` in newest-first order. Repeated exports of the same saved templates are byte-identical. |
| `POST /templates/import` | Body `{ templates: [...] }` with a non-empty array of template objects, each validated with the same rules as save. Valid entries are added to the session store while preserving the array's order as a block above existing templates, and invalid or over-limit entries are reported in `failures` (`{ index, name, error }`, 0-based `index`). Returns `200` with `{ ok, imported, failed, failures, templates }` when at least one entry is added (including partial imports) and `400` with `{ ok: false, error, imported: 0, failed, failures, templates }` when every entry fails or the body shape is invalid; `415` for non-JSON bodies. Exported files round-trip through this route. |

The Saved templates screen has a full-width header with product mark and
connection status, a toolbar with a search field, Import JSON, Export JSON, New
template, and Save current template actions, and a single-column card list where
each row shows a document icon, template name, profile badge, page-budget
summary, size hint, and Use in batch / Edit / Preview / Delete actions. Import
JSON reads a local JSON file and reports failed entries in the inline action
error area; Export JSON downloads the saved templates file and is disabled when
there are none. New template opens the Template editor blank; Edit opens it
prefilled from `GET /templates/:id`. Rows expand to preview the first lines of
HTML; distinct empty, loading, and error states are included, and on narrow
screens rows collapse to two lines with the actions in a bottom row. Save
current template captures the template, profile, and page budget currently
loaded in the batch setup; Use in batch fetches the saved template and fills the
batch setup with it. No new layout engine is introduced.

The Template editor screen has a full-width header with product mark and
connection status, a two-column workspace with a large monospace HTML editor and
live character/line count on the left and template settings (name, profile
chips, page budget) on the right, inline validation errors, Save template and
Cancel actions, and a saved-status message after a successful save. The HTML
editor also scans live for `{{field}}` placeholders and shows unique field names
with occurrence counts plus inline warnings for empty or malformed placeholder
names, updating as the user types. `Use in batch` forwards the current editor
HTML, name, profile, and page budget through the existing
`colophonUi.loadBatchTemplate` hook without saving first
(validating non-empty HTML and a positive integer page budget, with a
`template.html` name fallback), closes the editor, opens Batch conversion, and
focuses its run action. The workspace also shows a Revision history panel with
each previous revision's name, settings, and `updatedAt` timestamp plus a
Restore action; Restore sends that revision's fields through
`PUT /templates/:id`, so the replaced current version is kept as the newest
history entry while the restored fields become current (capped at five). Saving
a draft creates it through
`POST /templates`; saving an existing template updates it in place through
`PUT /templates/:id`, and the Saved templates list/preview refreshes when
visible. Distinct loading (while fetching a saved template) and load-error
states are included, and on narrow screens the editor stacks above the settings
with a sticky bottom save/cancel bar. The editor uses the existing `/templates`
routes, and saved templates remain loadable into the batch setup through the
existing loading hooks (`colophonUi.getBatchTemplate` /
`colophonUi.loadBatchTemplate`); no new layout engine is introduced.

## Paged Media Acid Test

```js
import {
  buildAcidCorpus, acidCorpusHash, writeAcidCorpus,
  runAcid, buildAcidScorecard, evaluateAcidChecks,
  formatAcidScorecard, writeAcidScorecard, acidExitCode,
} from 'colophon-pdf';

const report = await runAcid({
  categories: ['paged-media', 'security'],
  engines: ['flow'],
  validatorPath: '/opt/verapdf/verapdf', // optional; validator-gated cases skip if absent
  facturxValidatorPath: '/opt/mustang/mustang.jar', // required for the einvoice case
  onProgress: (p) => console.error(p.caseId, p.status, p.reason || ''),
});
writeAcidScorecard(report, { dir: 'acid-scorecard' });
process.exitCode = acidExitCode(report, { strict: false });
```

| Function / value | Behavior |
|---|---|
| `buildAcidCorpus()` | Returns the versioned, deterministic case definitions (id, category, hazards, engines, profile, options, checks, HTML). 30 cases across modern CSS, paged media, international text, standards, security, and scale. |
| `acidCorpusHash(cases)` / `acidCorpusManifest(cases?)` | SHA-256 corpus identity (16 hex) and metadata-only manifest with emitted `file` names. |
| `materializeAcidHtml(caseDef)` | Expands the deterministic zip-bomb gzip placeholder for writing/running. |
| `writeAcidCorpus(dir)` | Writes one `<id>.html` per case plus `manifest.json`; returns `{ dir, files, count, version, hash, manifest }`. |
| `runAcid(options?)` | Runs the selected cases through one warm browser (or a supplied `browser`), grouped by engine/profile, and returns an `AcidReport`. Options: `caseIds`, `categories`, `engines`, `profiles`, `limit`, `validatorPath`, `facturxValidatorPath`, `pdfxValidatorPath`, `keepDir`, `executablePath`, `browser`, `onProgress`. |
| `evaluateAcidChecks(checks, observation)` | Pure check evaluator over extracted PDF text, pages, bytes, orientation, image count, blocked requests, TOC and standards records; distinguishes known-gap failures. |
| `collectAcidEnvironment(options?)` / `acidEnvironmentPin(environment)` | Pinned environment snapshot (Colophon, Node, platform/OS, Playwright pin/installed/exact, Chromium version/executable, veraPDF and Factur-X validator availability/version) and its one-line pin. |
| `buildAcidScorecard(input)` | Pure scorecard assembly: per-engine/profile scorecards, summary/byCategory counts, statuses, and exit policy input. |
| `formatAcidScorecard(report)` / `formatAcidReport(report)` | Full Markdown scorecard and compact console summary. |
| `writeAcidScorecard(report, { dir?, markdown? })` | Writes `scorecard.json` + `SCORECARD.md` into `dir` and/or Markdown to `markdown`. |
| `acidExitCode(report, { strict? })` | `0` unless an unexpected failure/fatal error (or any failure with `strict`); skips do not fail. |
| `ACID_SCHEMA`, `ACID_CORPUS_VERSION`, `ACID_CATEGORIES`, `ACID_CATEGORY_NAMES`, `ACID_ZIP_BOMB_PLACEHOLDER` | Corpus schema/version/category constants and the zip-bomb placeholder. |
| `ACID_SCORECARD_SCHEMA`, `ACID_SCORECARD_VERSION`, `ACID_ENGINES`, `ACID_PROFILES`, `ACID_PLANNED_PROFILES`, `ACID_VALIDATOR_PROFILES`, `probeAcidValidator`, `probeAcidFacturxValidator` | Scorecard schema/version, engine/profile lists, planned/validator-gated profile sets, and the validator availability probes. |

Scorecards include known-gap failures as `fail` with `knownGap: true` and an
exact reason; validator-gated profiles (`archive4`, `accessible2`, `einvoice`)
skip with a reason when no usable validator exists (einvoice requires veraPDF
and Mustangproject). `ACID_PLANNED_PROFILES` is empty now that `print` and
`einvoice` are active profiles. See [ACID.md](ACID.md) for the
corpus catalog, scorecard shape, known gaps, and CI integration.

## Brand and environment helpers

```js
import {
  PRODUCT, PRODUCT_NAME, PACKAGE_NAME, VERSION, PRODUCER,
  RECEIPT_SCHEMA_VERSION, env,
} from 'colophon-pdf';

env('CHROMIUM'); // COLOPHON_CHROMIUM, else legacy TYMPAN_CHROMIUM
```

`src/brand.js` is the one place product identity lives. `PRODUCER` is written
into PDF metadata; `VERSION` and `RECEIPT_SCHEMA_VERSION` appear in receipts.

## HTTP API

`colophon serve` exposes an HTTP surface over the same converter. The canonical
reference — with what is real versus spike, authentication, routes, status
codes, durable state, and deployment — is [SERVE.md](SERVE.md).

```bash
COLOPHON_KEYS="key_live_abc:acme" colophon serve --port 8080
```

| Route | Auth | Purpose |
|---|---|---|
| `GET /healthz` | no | `{ ok, queued, active, jobs }` |
| `GET /v1/me` | yes | tenant, held and unfinished job counts, ceiling, concurrency, retention, meter |
| `POST /v1/jobs` | yes | `{ html \| url, options? }` → `202 { id, status, ... }` |
| `GET /v1/jobs/:id` | yes | status, report (including artifact hashes), `pdfUrl`, `receiptUrl`, `proofUrl` |
| `GET /v1/jobs/:id/pdf` | yes | the PDF, or `409` while not done |
| `GET /v1/jobs/:id/receipt` | yes | deterministic receipt JSON for a finished job, or `409` while not ready |
| `GET /v1/jobs/:id/proof` | yes | one-page proof sheet PDF for a finished job, or `409` while not ready |
| `GET /v1/jobs/:id/events` | yes | Server-Sent Events stream: immediate status/progress snapshot, then status/progress updates and a terminal `done`/`failed` event (or `closed` on DELETE/TTL), bounded per tenant |
| `DELETE /v1/jobs/:id` | yes | release the job and bytes early |

A job request never accepts a server file path. `options` may include design
values plus `flow`, `pageNumbers`, `layout`, `fill`, `toc`, `pageFooter`,
`pageHeader`, `pageHeaderSkipFirst`, `preset`, and `maxPages`, and contract
options: `profile` (`web`, `document`, `accessible`, `archive`, `archive4`,
`archive4e`, `accessible2`, `print`, `einvoice`), PDF 2.0 claims (`pdfa4`,
`pdfa4Conformance`, `tagged2`), `attachments`, and the einvoice inputs
`einvoiceXml` / `invoiceData` / `einvoiceConformance`. Network policy
(`offline`, `allowNet`) is owned by the server and dropped from client options;
`fit.alternateTemplate` remains unexposed. Bad profiles, claims, attachments,
headers/footers, or conflicting contracts return `400` before queueing. Validator paths are
server-owned (`validatorPath`, `facturxValidatorPath`, `pdfxValidatorPath`,
`mustangPath` supplied by a client return `400`); the server passes its
configured `--validator` / `--facturx-validator` / `--pdfx-validator` commands
(or env fallbacks) to the same fail-closed gates as the CLI, and every job
report records `profile`, `standards`, `standardsValidation`, `claims`, the
compact `verdict`, and `artifacts` (PDF/receipt/proof SHA-256 and byte hashes) —
including for failed-gate jobs. Finished jobs also serve their deterministic
receipt JSON at `GET /v1/jobs/:id/receipt` and one-page proof sheet at
`GET /v1/jobs/:id/proof` (including failed-verification results); both are
tenant-isolated, redact server validator/workdir paths, follow the job's
TTL/`DELETE` lifetime, and are listed as `receiptUrl` / `proofUrl` in the job
response. `GET /v1/jobs/:id/events` streams the same public job view and stored
progress event names as Server-Sent Events (`status`, `progress`, terminal
`done`/`failed`, `closed`), sends the current snapshot immediately, closes on
DELETE/TTL/terminal status, and bounds open streams per tenant (`429` over the
configured `maxEventStreamsPerTenant`, default 4).

A job that converts but fails its own verification is reported as **failed**:
the contract is a verified PDF, not merely a PDF.

## Other exports

`src/index.js` also exports the lower-level instruments: `verifyOutputs`,
`applyPageBudget`, `lintDocument`, `auditAccessibilityInPage`, `auditPdfBytes`,
`minifyPdf`, `inspectTagged`, `applyStandardsTail`, `stampPdf`, `splitPdf`,
`goldenTest`, preview/UI/serve helpers, doctor helpers, and glob/argv helpers.
They are covered by `types/index.d.ts` and the module map in
[ARCHITECTURE.md](ARCHITECTURE.md).
