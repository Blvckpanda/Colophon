# Capture bundles and replay

> **Shipped in the 0.10.0 line.** `colophon bundle`, `colophon replay`, library
> `bundle()` / `replay()`. Bundle format version **1**.

A capture bundle is one self-contained JSON file that records everything a
conversion used, so the render can be reproduced later **offline**, in the same
pinned runtime, and checked against the original result. It is the archival
counterpart to the render receipt: the receipt records what happened; the
bundle keeps what was needed to make it happen again.

## Commands

```bash
# Convert + capture. Writes brief.pdf and brief.colophon.json by default.
colophon bundle brief.html

# Explicit paths, side artifacts
colophon bundle brief.html -o dist/brief.pdf --bundle-out dist/brief.colophon.json \
  --receipt dist/brief.receipt.json --proof

# URL / stdin inputs work too (the snapshot is self-contained)
colophon bundle https://example.com/report.html -o dist/report.pdf
cat brief.html | colophon bundle - -o dist/brief.pdf --bundle-out dist/brief.colophon.json

# Replay offline. The origin/server/files can be gone.
colophon replay dist/brief.colophon.json -o replay/brief.pdf \
  --receipt replay/brief.receipt.json --proof

# Machine-readable report including the bundle verification summary
colophon replay dist/brief.colophon.json --json
```

`colophon bundle` accepts the normal conversion options. `-o` names the PDF;
`--bundle-out` names the bundle JSON (default `<name>.colophon.json` next to a
local input; URL and stdin inputs use the current directory, or
`stdin.colophon.json` for stdin). `--receipt` and `--proof` work for both
`bundle` and `replay`.

`colophon replay` takes one bundle. Rendering options come from the bundle;
only output paths are taken from the command line: `-o` (default replaces the
bundle's `.json` suffix with `.pdf`: `brief.colophon.json` →
`brief.colophon.pdf`), `--receipt`, `--proof`, `--json`, and
`--allow-engine-mismatch`.

Exit codes follow the normal CLI contract: `0` success, `1` verification or
reproduction failure, `2` bad invocation.

## Library

```js
import { bundle, replay } from 'colophon-pdf';

// Convert, write PDF + bundle, return a ConvertResult with .bundle metadata.
const captured = await bundle('brief.html', {
  out: 'dist/brief.pdf',
  bundleOut: 'dist/brief.colophon.json',
  probe: 'Last line',
});

// Replay a bundle from disk (or after copying it to another machine).
const replayed = await replay('dist/brief.colophon.json', { out: 'replay/brief.pdf' });

if (!replayed.bundle.ok) {
  console.error(replayed.bundle.matches, replayed.bundle.engineProblems);
  process.exitCode = 1;
}
```

`bundle()` returns the normal `ConvertResult` plus `result.bundle: BundleInfo`.
`replay()` returns the same shape. `result.bundle` contains the integrity hash,
expected/actual PDF hash, byte length, page count, receipt id, match booleans,
engine match, and `ok` (`true` only when engine matched and every match is
`true`).

Lower-level exports: `loadBundle`, `validateBundle`, `computeBundleHash`,
`stableStringify`, `defaultBundlePath`, `defaultReplayPath`,
`assertEngineCompatible`, `BUNDLE_FORMAT`, `BUNDLE_FORMAT_VERSION`,
`BUNDLE_EXTENSION`, `MAX_BUNDLE_BYTES`, `MAX_SOURCE_HTML_BYTES`.

## Bundle format (version 1)

One UTF-8 JSON file. Pretty-printed; `bundleHash` is computed over the
canonicalized record with `bundleHash` removed (object keys sorted recursively).

| Field | Meaning |
|---|---|
| `format` | `"colophon-bundle"` |
| `formatVersion` | `1` |
| `bundleHash` | SHA-256 hex over canonical JSON of the record without this field (tamper-evident, unkeyed) |
| `createdBy` | `{ name, package, version }` of Colophon that captured the bundle |
| `engine` | `{ name: "playwright-chromium", playwright, chromiumVersion }` — Playwright package version and the Chromium build returned by `browser.version()` |
| `source.label` | The input label as passed (path, URL, or `-` for stdin) |
| `source.kind` | `"file"`, `"url"`, or `"stdin"` |
| `source.baseUrl` | The captured document's `document.baseURI` (informational; also pinned in the snapshot) |
| `source.html` | Captured post-load DOM snapshot: scripts removed, meta-refresh removed, local sibling images already data URIs, resolved `<base href>` inserted first in `<head>`; on `archive4e`, resolved `data-engineering-model` bytes are attached beside their element so replay needs no local files |
| `source.htmlSha256` / `source.htmlBytes` | Hash and UTF-8 byte length of `source.html` |
| `options` | Allowlisted pure render options (presets/profiles/flags as passed), with `out`, `emailOut`, `bundleOut`, `browser`, `onProgress`, `executablePath`, `split`, network policy, runtime `validatorPath` and internal keys removed; RegExp probes encoded. PDF 2.0 claims (`pdfa4`, `pdfa4Conformance`, `tagged2`), print imposition options (`impose`, `gutter`), structured invoice data (`invoiceData`, re-authored deterministically on replay), running header and footer options (`pageHeader`, `pageHeaderSkipFirst`, `pageFooter`, `footerFromTitle`), and attachment data are stored so replay reproduces them |
| `contentHash` | The deterministic content hash the PDF metadata was built from (restored on replay so `/ID` and keyword match) |
| `assets.requests` | Map of absolute URL → `{ status, headers, body }`; `body` is base64 of the response bytes; headers are lower-cased and drop `content-encoding`, `content-length`, `transfer-encoding`, `connection`, `keep-alive` |
| `expected.pdfSha256` | SHA-256 of the captured master PDF bytes |
| `expected.pdfBytes` | Byte length of the captured master PDF |
| `expected.pages` | Page count of the captured master PDF |
| `expected.receiptId` | Receipt id the captured render produced (with `source.label`) |
| `expected.contentHash` | Mirror of `contentHash` |

## How capture works

During `bundle()` the conversion runs normally with an internal capture store
attached to every page's request gate:

- The **source snapshot** is taken after fonts/images settle, local sibling
  images are inlined, and the source audits/detection have run. Scripts are
  removed so replay cannot re-run time-, network-, or random-dependent code;
  the final DOM (including runtime-injected styles and JS-built markup) is
  kept. A resolved `<base>` pins relative URLs to the original document URL.
  On the `archive4e` path, resolved `.u3d`/`.prc` model bytes are attached to
  their `data-engineering-model` elements in the snapshot so replay rebuilds
  the same 3D annotations without the original directory.
- Every allowed **HTTP(S) GET** response is fetched once through the route,
  recorded (status, sanitized headers, base64 body), and served from that
  record for the rest of the conversion — source page and print passes see
  identical bytes. Navigation redirects are recorded as separate hops so relative URLs resolve
  against their real URLs. Subresource redirects are followed and the final
  asset is stored under the requested URL, so relative `url()` references inside
  a redirected stylesheet resolve against that requested URL.
- Local sibling images are not network requests: they are already inlined as
  data URIs in the snapshot by the normal asset pass. `archive4e` engineering
  model bytes are likewise carried in the snapshot for replay.
- Blocked requests remain blocked by the normal security policy and are not
  captured.
- The expected PDF hash, byte length, page count and receipt id are computed
  from the actual result.

## How replay works

1. Load and parse the bundle; reject unsupported format/version, invalid
   shapes, or a `bundleHash` mismatch (`BUNDLE_TAMPERED`).
2. Check runtime identity before rendering: Colophon version, Playwright
   version, and (during conversion) the Chromium `browser.version()`. A
   mismatch throws `ENGINE_MISMATCH` unless `allowEngineMismatch` is set.
3. Write `source.html` into a temporary directory and run the normal
   `convert()` pipeline on it with the stored options, the original
   `contentHash`, and a replay request map.
4. Every non-main request is served from the replay map or aborted as
   `"not in bundle"` (or `file:// read` for files). **No live network request
   is possible in replay mode.** The temporary snapshot file itself is the
   main document.
5. Compare the finished master against `expected`: PDF SHA-256, byte length,
   page count, and a fresh receipt id (built with `source.label`). The result
   is attached as `result.bundle`; `ok` requires the engine check and all four
   matches.

## Reproducing the receipt

The receipt records `bundle` provenance when it comes from `bundle()` or
`replay()`:

```json
"bundle": {
  "format": "colophon-bundle",
  "formatVersion": 1,
  "bundleHash": "…",
  "sourceHtmlSha256": "…",
  "expectedPdfSha256": "…",
  "engineMatch": true,
  "ok": true,
  "matches": { "pdf": true, "bytes": true, "pages": true, "receipt": true }
}
```

Receipt identity (`receiptId`) is derived from content hash, output hash, page
count, layout, status, and schema version, so a faithful replay reproduces it
even if the replay writes to a different path. With the same output basename
and input label, and because receipt verification output paths are recorded as
basenames, the full receipt JSON matches as well. A receipt written after a
replay reflects that replay's own checks and warnings (for example, inlined
local images no longer produce a blocked-request warning); the PDF bytes and
receipt id are the deterministic identity.

## Guarantees, limits, and honest boundaries

- **Guaranteed:** byte-identical master PDF and matching receipt id on replay
  in the same Colophon + Playwright + Chromium build, for documents whose
  rendered state is representable in the snapshot + captured responses.
- **Tamper-evidence, not a signature:** `bundleHash` catches modification or
  corruption. Anyone who can rewrite the bundle can recompute the hash. Sign
  the receipt/bundle with your own records system when provenance matters.
- **Not captured:** non-GET requests (POST forms/XHR), WebSocket/live media,
  canvas bitmap pixels, JS-generated `blob:` URLs, or dynamic DOM inside
  iframes. Snapshot the content as static HTML/images/fonts before bundling for
  those cases. Web fonts, CSS, images, SVG, and inlined local images are
  captured through the DOM or response map; replay serves only captured GET
  responses, so a request that was not captured fails closed.
- **Strict engine pin:** any Colophon version, Playwright pin, or Chromium
  build difference refuses replay by default because producer/engine changes
  can change bytes. `allowEngineMismatch` renders anyway and reports
  `engineMatch: false` (`bundle.ok` becomes false unless everything matches,
  which is unlikely across engines).
- **Email variant:** `bundle()` captures the master PDF expectation. If
  `email: true` was set, replay also produces the email variant, but the
  bundle compares the master; the email variant is not separately hashed.
- **Validators and receipts:** captured responses are served from the bundle
  only; external PDF validators are not part of the bundle. For PDF 2.0 claims
  (`archive4`/`archive4e`/`accessible2`), replay runs the validator gate again using the
  replay environment's `COLOPHON_VERAPDF`/`verapdf`; the captured PDF bytes
  are unaffected, but the replay receipt's `standardsValidation` reflects that
  validator version and verdict. `validatorPath` is a runtime choice and is
  not stored in the bundle.
- **Size:** bundles embed the snapshot and base64 responses; budget for large
  images/fonts. Bundle files over 256 MB are rejected on load; snapshots over
  64 MB of HTML are rejected.

## Security

Treat a bundle like an untrusted HTML file with options:

- Replay never touches the live network: captured URLs are served from the
  map; misses fail closed; `file://` subresources are blocked (the main
  snapshot file is the only file read).
- The snapshot can contain scripts (a hand-edited or re-hashed bundle); they
  run in Chromium under the same replay gate, so they cannot fetch arbitrary
  URLs or read local files. HTML runs with Chromium's renderer isolation.
- `options` is read through a strict render-option allowlist; it cannot set
  network policy, `executablePath`, `browser`, output paths, or internal
  `_`-prefixed keys such as a pin bypass.
- Size caps and structural validation run before conversion; the temporary
  snapshot directory is removed in a `finally` block.
- The integrity hash is not authentication. Verify the bundle against a
  trusted hash/signature out of band if it crossed an untrusted channel.

See [SECURITY.md](SECURITY.md), [RECEIPT.md](RECEIPT.md), and
[CLI.md](CLI.md).
