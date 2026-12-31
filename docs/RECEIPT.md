# Render receipts and proof sheets

A conversion produces a PDF. A **render receipt** produces evidence about that
PDF. A **proof sheet** turns that evidence into a one-page document that can be
filed, reviewed, or attached to a change request.

> Shipped (0.10.0): `src/receipt.js`, CLI `--receipt <path>` and `--proof`,
> library `buildReceipt`, `writeReceipt`, `buildProofSheetPdf`,
> `writeProofSheet`. Receipt schema version **1.0**.
>
> Over HTTP (`colophon serve`), a finished job serves the same deterministic
> receipt and proof sheet from `GET /v1/jobs/:id/receipt` and
> `GET /v1/jobs/:id/proof`; server validator/workdir paths are redacted and the
> artifacts follow the job's TTL and `DELETE` lifetime. The local UI writes the
> same proof sheet beside each session conversion's receipt and serves it from
> the token-gated batch/history proof routes. See [SERVE.md](SERVE.md).

## What a receipt is — and is not

A Colophon receipt records:

- which product/version and engine produced the artifact;
- the input label and content hash;
- the exact output bytes (SHA-256), byte size, and page count;
- the profile, layout, standards tails applied, and quality rollup;
- which checks ran and whether they passed;
- warnings that did not fail the conversion;
- a deterministic timestamp and a content-derived receipt id.

It is **not**:

- a cryptographic signature or proof of authorship;
- a third-party PDF/A or PDF/UA validation certificate;
- a guarantee that an external validator will agree with every structural
  detail of the artifact — it records Colophon's own checks and the measured
  scope.

For audit-sensitive workflows, archive the receipt next to the artifact, sign
or store the receipt hash using your own PKI/records system, and run a named
external validator for the standards claim you rely on.

## Determinism

By default the receipt is deterministic:

- `renderedAt` is Colophon's fixed metadata epoch, `2000-01-01T00:00:00.000Z`;
- engine identity comes from the package pin, not a runtime probe;
- warnings and checks are ordered deterministically from the result;
- for PDF 2.0 claims, the validator identity/version and findings come from
  the run's external validator; the same validator build and artifact produce
  the same record (changing validator version can change `standardsValidation`
  without changing the PDF bytes);
- `receiptId` is derived from the schema version, content hash, output hash,
  page count, layout, and status:
  `rcpt_` + the first 24 hex characters of SHA-256 over that canonical subset.

If you need a wall-clock timestamp, pass `meta.renderedAt` explicitly to
`buildReceipt()` / `writeReceipt()` / `writeProofSheet()`. The receipt then
records that value, and is no longer byte-reproducible (the PDF remains
deterministic). The CLI does not accept a wall-clock override in 0.10.0; it
uses the fixed epoch.

## Schema 1.0

Top-level fields:

| Field | Type | Meaning |
|---|---|---|
| `schemaVersion` | `"1.0"` | Receipt schema version |
| `receiptId` | string | `rcpt_` + 24 hex characters, content-derived |
| `product` | object | `{ name: "Colophon", product: "colophon", package: "colophon-pdf", version }` |
| `engine` | object | `{ name: "playwright-chromium", playwright, chromium: "managed by playwright" }` |
| `status` | `"passed" \| "failed" \| "unverified"` | Verification result status |
| `profile` | `"web" \| "document" \| "accessible" \| "archive" \| "archive4" \| "archive4e" \| "accessible2" \| "print" \| "einvoice"` | Contract profile used |
| `layout` | `"section" \| "flow" \| null` | Layout engine that produced the master |
| `pageHeader` | string \| null | Resolved running header template (`{title}` substituted; `{page}`/`{pages}` remain per-page engine tokens), or null when no header was requested |
| `pageHeaderSkipFirst` | boolean | True when the running header was omitted on page 1 |
| `pageFooter` | string \| null | Resolved running footer template (`{title}` substituted; `{page}`/`{pages}` remain per-page engine tokens), or null when no footer was requested |
| `input` | object | `{ label, contentHash }`; label is what the caller passed, not a stable identity |
| `output` | object | `{ file, sha256, bytes, pages }`; `file` is the basename only |
| `standards` | object | `{ tagged, pdfa, pdfa4, tagged2, print, einvoice }`; each is `{ applied: true, ... }` or `null`. `pdfa4` records `claim` (`PDF/A-4`, `PDF/A-4f`, or `PDF/A-4e`), `part`, `rev`, `conformance` (`E` for 4e, `F` for 4f), `profile`, and `flavour` (`4`/`4e`/`4f`); `print` records standard, bleed, crop marks, ICC profile, output intent, spot colors, pages, and `imposition` (the full plan: mode, grid/slots, gutter, source/sheet counts, folded sheets, blank slots, sheet size, 1-based placements); `einvoice` records Factur-X flavour/part, XML file name/version/inferred conformance/guideline/bytes, relationship and output intent |
| `quality` | object \| null | Page count, fill target, mean/min fill, counts of underfilled/stranded/split/shrunk pages |
| `pageBudget` | object \| null | `{ max, pages, ok }` when a budget was set |
| `fitPlan` | object \| null | Bounded page-budget plan when `maxPages` was set: `{ budget, initialLayout, floor, ladder, maxAttempts, stopped, floorReached, chosen, attempts, skipped, overflow }`; `null` otherwise |
| `standardsValidation` | object \| null | Fail-closed gate when `pdfa4`/`tagged2`/`print`/`einvoice` was requested: `{ gate, ok, validatorOk, validator: { name, version, rawVersion }, claims, findings, error, preflight, structure }`; for einvoice it also has `additionalValidators` (Mustangproject Factur-X result), and for print with no external validator `preflightOnly: true`. `findings` holds the exact failed validator rules (specification, clause, test number, description, object, test, contexts) |
| `preflight` | object \| null | Built-in print/e-invoice structural preflight when those profiles ran: `{ ok, findings }` with `severity`, `claim`, `code`, `description`, `detail`. Errors fail the gate; warnings are repeated in `warnings` |
| `bundle` | object \| null | Bundle provenance when the result came from `bundle()` / `replay()`: `{ format, formatVersion, bundleHash, sourceHtmlSha256, expectedPdfSha256, engineMatch, ok, matches }`; `null` for a plain `convert()` |
| `checks` | array | `{ id, ok, detail }` for verification, `content-completeness` (percentage of source letters and digits kept, missing words on failure), page budget, fit plan (strategy and scale), running page header and footer when set, tagged, PDF/A, `pdfa4`, `tagged2`, `print`, `imposition` (grid/booklet shape, sheets, gutter), `einvoice`, `preflight`, and `standards-validation` |
| `warnings` | array | `{ code, count?, message }` for blocked requests, broken assets, TOC instability, a11y findings, quality flags, and print/e-invoice preflight warnings (RGB content, transparency, unused spot colors) |
| `verification` | object \| null | Verification result from the pipeline; section output `file` paths are normalized to basenames so the receipt is reproducible from another output directory |
| `deterministic` | object | `{ epoch, contentHash }` |
| `renderedAt` | string | Fixed epoch, or caller-supplied `meta.renderedAt` |

`checks[].ok` is `true`, `false`, or `null` (for `verification` when the run
used `--no-verify`). A standards tail check (`tagged`, `pdfa`, `pdfa4`,
`tagged2`, `print`, `einvoice`) means the tail was applied, not that a
third-party validator passed it. For the PDF 2.0 pack, print, and einvoice the
separate `standards-validation` check and `standardsValidation` object record
the actual validator (`name`, `version`), each claim's compliance/counts, and
the exact failed findings; a failed gate also makes `verification.ok` false and
the receipt status `failed`. The `preflight` check and top-level `preflight`
block record Colophon's built-in structural preflight; preflight warnings also
appear in `warnings` so a receipt shows RGB content, transparency, or unused
spot colors even when the conversion passed.

Example (abridged):

```json
{
  "schemaVersion": "1.0",
  "receiptId": "rcpt_2d4a9f6c31b0e8a7c5d1f0b9",
  "product": { "name": "Colophon", "product": "colophon", "package": "colophon-pdf", "version": "0.10.0" },
  "engine": { "name": "playwright-chromium", "playwright": "1.63.0", "chromium": "managed by playwright" },
  "status": "passed",
  "profile": "document",
  "layout": "flow",
  "input": { "label": "statement.html", "contentHash": "a3c1e8f9b2d4c6a0" },
  "output": { "file": "statement.pdf", "sha256": "7f3c...", "bytes": 84213, "pages": 2 },
  "standards": { "tagged": null, "pdfa": null },
  "quality": { "pages": 2, "targetFill": 0.7, "meanFill": 0.81, "minFill": 0.74, "underfilledPages": 0, "strandedHeadings": 0, "splitKeepTogether": 0, "shrunkPages": 0 },
  "pageBudget": { "max": 2, "pages": 2, "ok": true },
  "bundle": null,
  "checks": [
    { "id": "verification", "ok": true, "detail": "2 page(s), all checks passed" },
    { "id": "page-budget", "ok": true, "detail": "2 page(s), budget 2" }
  ],
  "warnings": [],
  "deterministic": { "epoch": "2000-01-01T00:00:00.000Z", "contentHash": "a3c1e8f9b2d4c6a0" },
  "renderedAt": "2000-01-01T00:00:00.000Z"
}
```

The actual file also carries the `verification` object; the example omits it
for length.

## When a receipt is written

CLI:

```bash
colophon statement.html --flow --max-pages 2 --receipt out/statement.receipt.json --proof
colophon "docs/*.html" -o dist/ --receipt receipts/ --proof
```

- Single input: `--receipt` writes exactly the path given; parent directories
  are created. Allowed with `--json` and with a stdout PDF (`-o -`).
- Several inputs: `--receipt` must be an existing directory or end in a
  separator. Each conversion that produced a master writes
  `<master-basename>.receipt.json` inside it.
- Receipts are written even when verification fails, provided conversion
  produced a master.
- `--proof` writes `<master>-proof.pdf` beside each artifact that produced a
  master (including failed verification). It cannot be combined with `-o -`.

Library:

```js
import { convert, writeReceipt, writeProofSheet } from 'colophon-pdf';

const result = await convert('doc.html', { profile: 'accessible' });
const { receipt } = writeReceipt(result, { input: 'doc.html' }, 'out/doc.receipt.json');
await writeProofSheet(result, { input: 'doc.html' }, 'out/doc-proof.pdf', receipt);
```

`convert()` does not write receipts automatically.

### Bundles and replay

When the result comes from `bundle()` or `replay()`, the receipt carries the
`bundle` block with the bundle hash, source snapshot hash, expected PDF hash,
engine match, and the four reproduction matches. `receiptId` is derived from
schema/content/output hash/pages/layout/status, so a faithful replay reproduces
it even if the replay writes to a different path. With the same output
basename and label, the full receipt JSON matches as well. A receipt written
after a replay reflects that replay's own checks and warnings; see
[BUNDLE.md](BUNDLE.md) for the guarantees and edge cases.

## The proof sheet

The proof sheet is a separate one-page A4 PDF generated from the receipt. It
shows:

- the Colophon mark and "Proof sheet / 1.0" label;
- a title (the input label, wrapped and ASCII-safe for the built-in fonts);
- a status badge: `VERIFIED`, `FAILED`, or `UNVERIFIED`;
- four facts: pages, layout, output size, profile;
- the artifact file name, output SHA-256, and input content hash; when a
  running page header or footer was requested it also shows the resolved text
  (and whether the header's first page was skipped);
- the checks with pass/fail/unknown marks (including the page budget, the
  chosen fit-plan strategy and scale when a budget was set, the PDF/A-4/4f/4e
  claim row, and the PDF 2.0 standards-validation row with the validator claim
  and verdict when requested);
- warnings (first few, with a count of any remainder);
- a scope note: the checks are Colophon's own, not a third-party certificate;
- a footer with generator version and receipt id.

Design constraints:

- **Separate file, never appended.** Appending would change page counts, page
  budgets, printed layout, and standard claims.
- **Deterministic.** Fixed A4 page, fixed layout, built-in Helvetica/Courier,
  fixed metadata epoch, no random IDs. The same receipt produces byte-identical
  proof PDFs.
- **Input-safe.** Text is made ASCII-safe for the standard fonts; unsupported
  characters are replaced with `?` on the sheet, while the receipt JSON keeps
  the original Unicode label.
- **Honest.** It never overstates a validator result.

The proof PDF uses PDF built-in fonts and is not itself claimed to be PDF/A or
PDF/UA. It is a review/records artifact.

## Verifying the artifact yourself

Verify a receipt offline against its PDF with:

```bash
colophon verify-receipt dist/report.receipt.json --pdf dist/report.pdf
```

or in code with the pure helper:

```js
import { verifyReceipt } from 'colophon-pdf';
import fs from 'node:fs';

const report = verifyReceipt(
  JSON.parse(fs.readFileSync('dist/report.receipt.json', 'utf8')),
  fs.readFileSync('dist/report.pdf')
);
if (!report.ok) console.error(report.errors);
```

`verifyReceipt(receipt, pdfBytes)` returns `{ ok, receiptId, expectedReceiptId,
pdfSha256, status, checks, errors }`. It recomputes `output.sha256` and
`output.bytes` from the PDF bytes and the content-derived `receiptId` from
`schemaVersion`, `input.contentHash`, `output.sha256`, `output.pages`,
`layout`, and `status`; it also checks that the schema version is supported,
that `status` agrees with `verification` and the checks, that the `standards`
claim fields are well-formed (including PDF/A-4/4f/4e claim, flavour, and
conformance consistency), and that `standardsValidation` claims agree with
the recorded standards claims. It does not run veraPDF or another external
validator.

Manual steps still apply when you want to re-render or validate:

1. Recompute SHA-256 of the PDF and compare it with `output.sha256`.
2. Optionally re-render in the pinned runtime and compare the output hash, or
   compare receipts for equality.
3. Run your chosen external validator (for example veraPDF) on the PDF for the
   standards claim you need.
4. Keep the receipt with the PDF; if the PDF bytes change, the receipt no
   longer describes it.

## Privacy

The receipt includes the input label you pass, the output basename, hashes,
and warning messages. It does not include document content. Warning messages
can mention a source asset URL or a finding; review before publishing a receipt
that might carry internal hostnames. The proof sheet shows the title and
hashes, not the full path (unless the label itself contains one).

## Versioning

`schemaVersion` is `1.0` in Colophon 0.10.0. Additive fields may be added with
a minor version bump of the product and a documented note here; removing or
renaming fields requires a receipt schema version bump. The receipt id formula
is part of the schema contract.
