# Determinism

## The promise, stated precisely

**Within a pinned runtime, the same input bytes and the same output-affecting
options produce byte-identical PDFs.** That means:

- the same Playwright version and the Chromium build it manages;
- the same operating system and font stack;
- a local input file whose bytes do not change (or a remote input that returns
  the same bytes during the run);
- the same inlined/remote assets and network responses;
- the same Colophon version and options.

It does **not** mean:

- that output bytes are identical across Colophon versions (renderer/metadata
  changes are rendering changes);
- that a live URL is stable — a page behind a URL can change between fetches;
- that two machines with different installed fonts, OS rasterizers, or browsers
  will produce the same bytes;
- that wall-clock output (if you pass a real timestamp to a receipt) is
  reproducible — the PDF stays deterministic, the receipt becomes a record of
  that run.

## How the PDF is made deterministic

`src/finalize.js` is the single tail applied to every finished PDF:

1. **Fixed timestamps.** Creation and modification dates are
   `2000-01-01T00:00:00Z` (`FIXED_DATE`) in both Info and XMP.
2. **Content-derived document identity.** The trailer `/ID` is derived from
   SHA-256 over `colophon-id\0` plus the content hash.
3. **Content keyword.** When a content hash exists, the PDF keywords carry
   `colophon:<hash>`.
4. **Fixed producer.** `colophon <version>` from `src/brand.js`.
5. **No save-time metadata churn.** Documents are saved with
   `updateMetadata: false`; metadata is written by Colophon in a fixed order.
6. **Deterministic writers.** PDF minify, stamp, split, outline, dedupe, and
   the standards tails have no random IDs or wall-clock dates. `--minify`
   keeps `/Type /Metadata` XMP streams uncompressed and preserves PDF headers
   `>= 1.5`; `--watermark` preserves non-1.7 PDF headers (such as `%PDF-1.6`
   and `%PDF-2.0`). PDF/A-4/4f/4e and PDF/X-6 omit trailer `/Info` without
   `/PieceInfo` (per ISO 19005-4 §6.1.3 / ISO 15930-9).

The content hash is computed by `hashInput()` over the source bytes (or URL
string) plus output-affecting options. It is not a security hash of everything
in the universe; it is an identity input for the PDF metadata and receipt. It
includes layout, page, email, outline, title/author/subject, wait options, fill
policy, TOC, the finishing flags (`tagged`, `pdfa`, `minify`, `watermark`),
running header and footer text and the header's skip-first option when set,
PDF 2.0 claims (`pdfa4`, `pdfa4Conformance`, `tagged2`) and embedded
attachment data, print/e-invoice options (`print`, `pdfx`, `bleed`,
`cropMarks`, ICC profile data/name, spot colors, `impose`, `gutter`,
`einvoice`, `einvoiceXml`, structured `invoiceData` canonicalized to its
generated XML, file name, conformance, version), and — when set —
the page budget and fit options, because
these can change the scale, layout, template, or bytes. A run without these
options keeps the same digest as before.

For the PDF 2.0 profiles, the external validator and its version affect the
receipt (`standardsValidation`) but not the PDF bytes; the PDF still carries
fixed timestamps, content `/ID`, keyword, and producer. Reproducing a receipt
that contains `standardsValidation` therefore requires the same validator
version and report.

## The engine pin

`package.json` pins `playwright` exactly (`1.63.0` in 0.10.0; no caret or
tilde). The Playwright-pinned Chromium is part of the rendering contract.
`colophon doctor` fails when the installed Playwright version differs from the
pin, and CI runs with the same pin.

**Bumping the engine is a rendering change:** bump deliberately, run the full
test suite and corpus, update expected outputs where intended, and record the
change in [CHANGELOG.md](../CHANGELOG.md) and [RELEASING.md](RELEASING.md).

## What can still differ

| Source of difference | Effect | Mitigation |
|---|---|---|
| Engine / Playwright bump | Layout, font subsetting, PDF bytes | Release note; re-record golden baselines; receipts carry version |
| OS / installed fonts | Fallback fonts, text metrics, rasterization | Embed web fonts; pin the runtime image; validate on the target OS |
| Live URL changes | Different source bytes, assets, or timing | Use `colophon bundle` + `colophon replay` ([BUNDLE.md](BUNDLE.md)), or save the HTML locally |
| Remote assets/fonts | Changed media or blocked requests | Use `--offline` with inlined assets, or vendor assets |
| Time-dependent page content (dates, clocks) | Different input content | Freeze the source's clock/date; `--wait-for` a ready signal |
| Wall-clock receipt timestamp | Receipt bytes differ | Use default fixed epoch for deterministic receipts |
| Validator version/report (PDF 2.0 claims) | `standardsValidation` bytes differ (PDF stays deterministic) | Pin the validator version; the receipt records the version |
| Validator versions | Different reports | Record validator name/version alongside validation results |

## Tests that pin the contract

- `test/fidelity.test.mjs` — converts the same fixture twice and compares
  SHA-256; checks fixed dates, `colophon:<hash>` keyword, `colophon` producer,
  trailer `/ID`, portrait A4, background, links, and determinism under attacks.
- `test/determinism-cold.test.mjs` — separate Node processes, the first-run
  path, same bytes.
- `test/cache-key.test.mjs` — proves output-affecting options reach the digest
  (including flow/page-numbers/page-header/page-footer/fill).
- `test/receipt.test.mjs` — receipts and proof sheets are deterministic and
  handle failures safely.
- `test/bundle.test.mjs` — bundle format/integrity, engine-pin refusal, HTTP
  capture + offline replay, local image inlining, flow-mode replay
  (browser-backed; skips without Chromium).
- `test/golden.test.mjs` — page fingerprints and baseline comparison, including
  geometry changes and stale baselines.

## Checking a PDF yourself

```bash
# Compare two conversions of the same input
colophon brief.html -o /tmp/a.pdf --quiet
colophon brief.html -o /tmp/b.pdf --quiet
sha256sum /tmp/a.pdf /tmp/b.pdf

# Check the identity fields
strings /tmp/a.pdf | grep -E 'colophon|CreationDate' | head
```

The PDF keyword is `colophon:<16 hex>`; Producer is `colophon <version>`.
Fixed dates are `D:20000101000000Z` in the PDF Info dictionary.

## Capture bundles and replay

`colophon bundle` / `bundle()` extends the promise across time: the bundle
keeps the post-script snapshot, captured HTTP(S) responses, options, content
hash, engine pins and expected PDF/receipt identity. `colophon replay` /
`replay()` refuses a tampered bundle or a different Colophon/Playwright/Chromium
build by default, serves only captured responses (no live network), and checks
byte-identical PDF output plus the receipt id. Replaying in the same pinned
runtime reproduces the bytes; replaying elsewhere is reported as an engine
mismatch instead of being silently accepted. See [BUNDLE.md](BUNDLE.md).

The bundle's `bundleHash` is an unkeyed integrity hash (tamper-evident, not a
signature); sign the receipt or bundle externally when provenance matters.

## Rename impact

Colophon 0.10.0 intentionally changed rendering identity from Tympan:

- producer: `tympan <version>` → `colophon <version>`;
- keyword: `tympan:<hash>` → `colophon:<hash>`;
- `/ID` derivation prefix: `tympan-id` → `colophon-id`;
- content hash now also includes finishing flags when set.

A Tympan-era PDF and a Colophon render of the same input are **not**
byte-identical. This is a one-time brand/identity change, recorded in
[MIGRATION.md](MIGRATION.md). Within Colophon 0.10.0, determinism holds.
