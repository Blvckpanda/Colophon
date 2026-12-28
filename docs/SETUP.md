# Setup

## Requirements

- **Node.js 20 or newer** (CI runs Node 20 and Node 22).
- **Chromium** managed by Playwright, or a Chrome/Chromium executable pointed
  to by `COLOPHON_CHROMIUM` (legacy `TYMPAN_CHROMIUM` is accepted).
- Optional: `ffmpeg` for the demo-GIF asset script only; `colophon doctor`
  reports it as informational.

## Use it

```bash
# One-off use
npx -y colophon-pdf brief.html

# Or install the command
npm install -g colophon-pdf
colophon brief.html
```

If Chromium is not installed yet:

```bash
npx playwright install chromium
```

Check the environment before debugging a conversion failure:

```bash
colophon doctor
# or
npx -y colophon-pdf doctor
```

Required checks: Node major >= 20, `playwright` exact-pinned in `package.json`,
installed Playwright version equals the pin, Chromium found. `colophon doctor`
exits non-zero when a required check fails.

## First conversion

```bash
colophon brief.html
# writes brief.pdf beside the source

colophon report.html --flow --page-numbers --outline -o dist/report.pdf
colophon policy.html --preset contract --profile accessible --receipt dist/policy.receipt.json --proof
colophon statement.html --flow --max-pages 2 --receipt dist/statement.receipt.json
```

`--help` lists every flag. The canonical option reference is [CLI.md](CLI.md);
profile semantics are in [PROFILES.md](PROFILES.md); receipts and proof sheets
are in [RECEIPT.md](RECEIPT.md).

## From source

```bash
git clone https://github.com/Blvckpanda/Colophon.git
cd Colophon
npm ci
npx playwright install chromium
npm test                    # unit + browser-backed tests (browser tests skip if Chromium is absent)
npm run docs:check          # documentation consistency
npm run smoke               # hostile fixture → PDF → verify
colophon doctor             # after npm link or: node bin/colophon.js doctor
```

Useful development commands:

| Command | Purpose |
|---|---|
| `npm test` | Run `node --test` across `test/*.test.mjs` |
| `npm run docs:check` | Check required docs, internal links, rename boundary, CLI/docs agreement |
| `npm run smoke` | End-to-end library smoke on a hostile fixture |
| `npm run smoke:real` | Optional acceptance run against a real deck (`COLOPHON_REAL_DECK`, `COLOPHON_REAL_PROBE`) |
| `npm run ui` | Local UI on loopback (`colophon-ui`) |
| `npm run serve` | HTTP service (`colophon serve`) |
| `npm run corpus` | Deterministic 52-document corpus benchmark; writes [BENCHMARKS.md](BENCHMARKS.md) and JSON |

There is no build step: the package is ESM JavaScript with hand-written
`types/index.d.ts`. No TypeScript compilation, bundler, or transpiler is
required.

## Environment variables

| Variable | Used by | Meaning |
|---|---|---|
| `COLOPHON_CHROMIUM` | conversion/doctor | Explicit Chrome/Chromium executable |
| `COLOPHON_KEYS` | serve | Comma-separated `key:tenant` pairs |
| `COLOPHON_SERVE_CONCURRENCY` | serve | Jobs in flight (default 2) |
| `COLOPHON_SERVE_STATE_DIR` | serve | Durable state directory |
| `COLOPHON_REAL_DECK` / `COLOPHON_REAL_PROBE` | `smoke:real` | Real-deck acceptance inputs |
| `CI` | `colophon test` | Enforce golden comparisons in CI |

Legacy `TYMPAN_*` names are accepted as fallbacks and the `COLOPHON_*` name
wins when both are set. See [MIGRATION.md](MIGRATION.md).

## Platform notes

- **Windows:** use quoted glob patterns (`"docs/*.html"`); Node's path and URL
  handling are cross-platform but your shell may expand differently. Chromium
  can be selected with `COLOPHON_CHROMIUM` if Playwright's cache is not used.
- **Containers:** use the Dockerfile; it is based on the Playwright image at the
  exact pinned version. See [DEPLOYMENT.md](DEPLOYMENT.md).
- **Fonts:** output determinism and layout depend on the fonts available. For
  predictable results, embed web fonts in the document (or vendor them with
  your build) rather than relying on system fallbacks.
- **No Chromium?** `colophon doctor` reports the missing engine; library tests
  that require a browser skip with a clear message. Pure tests (argv, glob,
  metrics, profiles, receipts, lint logic) still run.

## Where to go next

1. [CONCEPTS.md](CONCEPTS.md) — why the pipeline is shaped this way.
2. [CLI.md](CLI.md) / [API.md](API.md) — the interface you will use.
3. [TROUBLESHOOTING.md](TROUBLESHOOTING.md) — when something fails.
