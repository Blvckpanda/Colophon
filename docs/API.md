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
| `maxPages` | Positive integer page budget enforced by verification |
| `profile` | `'web' \| 'document' \| 'accessible' \| 'archive'` |
| `browser` | Reuse an existing Playwright browser (batch/caller-owned) |
| `executablePath` | Explicit Chromium executable path |
| `onProgress` | `(event, data) => void` |
| `perInput` | In `convertMany` only: per-input option overrides |

`convert` applies `options.preset` and then `options.profile` before rendering;
explicit values win through nullish merging. `maxPages` requires verification.
A conversion with `verify: false` and `maxPages` throws before launching a
browser.

### Result

`ConvertResult` includes:

- `master`, optional `email`, `emailStats`;
- `detection` (strategy, confidence, sections);
- `geometry`, `background`, `contentMaxWidth`, `contentWidthRequested`;
- `contentHash` and `profile`;
- `layout` (`'section'` or `'flow'`), `layoutChoice`;
- `pages`, `quality`, `audit`;
- `verification` (shape depends on layout; includes `pageBudget` when set);
- pass records: `toc`, `outline`, `fillPolicy`, `minify`, `stamp`, `split`,
  `tagged`, `pdfa`, `a11y`, `assetInlining`.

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
- `PROFILE_NAMES` is `['web', 'document', 'accessible', 'archive']`.
- `PRESET_NAMES` is `['deck', 'report', 'book', 'invoice', 'contract']`.

## Proof and receipt helpers

```js
import {
  buildReceipt, writeReceipt,
  buildProofSheetPdf, writeProofSheet,
  sha256Hex, applyPageBudget,
  RECEIPT_SCHEMA_VERSION,
} from 'colophon-pdf';
```

| Function | Behavior |
|---|---|
| `buildReceipt(result, meta?)` | Returns the deterministic receipt object; reads the finished PDF to hash it. `meta` accepts `{ input, renderedAt }`. |
| `writeReceipt(result, meta, outPath)` | Writes pretty JSON (creating parent dirs) and returns `{ path, receipt }`. |
| `buildProofSheetPdf(receipt)` | Async; returns the one-page proof PDF bytes. |
| `writeProofSheet(result, meta, outPath, receipt?)` | Async; writes the proof PDF using the supplied receipt or a freshly built one. Returns `{ path, receipt, bytes }`. |
| `sha256Hex(value)` | Lowercase SHA-256 hex of a string or bytes. |
| `applyPageBudget(verification, maxPages)` | Pure; adds `pageBudget` and adjusts `ok`. |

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
| `bundle(input, options?)` | Runs `convert()` with capture enabled, writes the bundle JSON (`bundleOut`, default `defaultBundlePath(input)`), and returns the result with `bundle: BundleInfo`. `options` accepts `ConvertOptions` + `bundleOut`. |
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
| `GET /v1/me` | yes | tenant, live job count, ceiling, concurrency, retention, meter |
| `POST /v1/jobs` | yes | `{ html \| url, options? }` → `202 { id, status, ... }` |
| `GET /v1/jobs/:id` | yes | status, report, `pdfUrl` |
| `GET /v1/jobs/:id/pdf` | yes | the PDF, or `409` while not done |
| `DELETE /v1/jobs/:id` | yes | release the job and bytes early |

A job request never accepts a server file path. `options` may include design
values plus `flow`, `pageNumbers`, `layout`, `fill`, `toc`, `pageFooter`,
`preset`, and `maxPages`. Network policy (`offline`, `allowNet`) is owned by the
server and is dropped from client options. Standards flags (`tagged`, `pdfa`),
contract profiles, and receipts/proofs are not exposed through the HTTP job API
in 0.10.0.

A job that converts but fails its own verification is reported as **failed**:
the contract is a verified PDF, not merely a PDF.

## Other exports

`src/index.js` also exports the lower-level instruments: `verifyOutputs`,
`applyPageBudget`, `lintDocument`, `auditAccessibilityInPage`, `auditPdfBytes`,
`minifyPdf`, `inspectTagged`, `applyStandardsTail`, `stampPdf`, `splitPdf`,
`goldenTest`, preview/UI/serve helpers, doctor helpers, and glob/argv helpers.
They are covered by `types/index.d.ts` and the module map in
[ARCHITECTURE.md](ARCHITECTURE.md).
