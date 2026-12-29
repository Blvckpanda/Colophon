# Deployment

Colophon can run as a local CLI, a library in your Node process, a local
preview/UI server, or a containerized HTTP service. The hosted/paid tier is not
built; `colophon serve` is a working single-machine service with
production-shaped seams.

## Local / developer

```bash
npm install -g colophon-pdf
npx playwright install chromium     # once per machine/user
colophon doctor
```

For a project-local dependency:

```bash
npm install --save-dev colophon-pdf
npx colophon brief.html
```

Library use does not need a global install; it does need Chromium available
(Playwright's install or `COLOPHON_CHROMIUM`). Keep `playwright` pinned to the
version your lockfile resolves; the package depends on exact `1.63.0`.

## Docker

The repository includes a `Dockerfile` based on the Playwright image at the
exact pinned version (`mcr.microsoft.com/playwright:v1.63.0-jammy`). The image
runs as the image's non-root user and needs no browser download at runtime.

```bash
docker build -t colophon .
docker run --rm -p 8080:8080 -e COLOPHON_KEYS="key_live_abc:acme" colophon
```

The image runs `colophon serve --port 8080 --host 0.0.0.0`, so the port is
reachable through Docker's port mapping while the healthcheck still probes
loopback inside the container. A local `colophon serve` defaults to
`127.0.0.1`; pass `--host` or set `COLOPHON_SERVE_HOST` to change it.

- Health: `GET /healthz` (no auth).
- Every other route needs `Authorization: Bearer <key>`.
- If Chromium's sandbox cannot start in your container runtime, configure the
  runtime or point `COLOPHON_CHROMIUM` at a system Chrome. Do not disable the
  sandbox for everyone as a default image change.
- Legacy `TYMPAN_KEYS` / `TYMPAN_CHROMIUM` variables are still read.

## HTTP service

```bash
COLOPHON_KEYS="key_live_abc:acme,key_test_xyz:demo" colophon serve --port 8080
```

Routes and behavior are in [SERVE.md](SERVE.md). In brief:

- clients send `html` or `url`, never a server path;
- network policy is the server's (`--offline` is available; `allowNet` is not
  exposed to clients; local image inlining is disabled for HTTP jobs);
- jobs are queued, bounded, isolated by tenant, and retained for 15 minutes by
  default;
- `--state-dir` makes keys (hashed), job journal, payloads/results/receipts/proofs, and meter
  durable across restarts on one machine;
- standards contracts are available as job options; configure server-owned
  validator commands with `--validator`, `--facturx-validator`, and
  `--pdfx-validator` (or `COLOPHON_VERAPDF` / `COLOPHON_MUSTANG` /
  `COLOPHON_PDFX_VALIDATOR`); clients cannot supply validator paths.

### Durable state

```bash
colophon serve --state-dir /var/lib/colophon --port 8080
colophon serve keys add key_live_abc:acme --state-dir /var/lib/colophon
colophon serve keys list --state-dir /var/lib/colophon
colophon serve keys revoke <key|hash-prefix> --state-dir /var/lib/colophon
```

The state directory holds:

```
<state-dir>/tenants.json     sha256 key digests + tenant names (never plaintext keys)
<state-dir>/jobs/<id>.json   job journal rows (no payloads or paths)
<state-dir>/payloads/        submitted HTML, finished PDFs, receipts, and proof sheets
<state-dir>/meter.json       per-tenant counters
```

- All writes are atomic (tmp + rename).
- Restart semantics are at-least-once: queued/running rows are re-queued; a row
  whose payload or result vanished becomes `failed` with the reason.
- It is a **single-machine** store. Do not point two live servers at the same
  directory; external broker/object storage are not implemented.
- Back up the directory if keys/jobs/meter matter; restrict filesystem access.
- Set `COLOPHON_SERVE_STATE_DIR` or `--state-dir`; without it, nothing is
  written to disk by the service (temp dirs are used).

### Reverse proxy and limits

Put a reverse proxy in front for TLS, connection limits, request logging, and
rate limiting. The built-in body cap (2 MB), per-tenant job ceiling, bounded
open SSE streams per tenant (default 4; returned as `429` over the bound),
queue, and TTL are correctness guards, not a substitute for edge protection.
Proxies in front of `colophon serve` should not buffer `text/event-stream`
responses.

The service does not enforce per-job CPU/memory cgroups; set container limits
and proxy timeouts for untrusted public use. See [SECURITY.md](SECURITY.md).

## Build a local preview/UI

```bash
colophon preview report.html        # loopback-only inspector + sheet preview, default port 4319
colophon preview report.html --trace report.trace.json   # also refresh a layout trace file
npm run ui                          # local UI: PDF + Page inspector tabs + batch conversion screen, prints a tokenized URL
```

Do not expose these directly to the internet; they are local developer tools.
The inspector trace contains source excerpts and layout boxes for local
diagnosis; treat it like the source document.

## Renderer pin and upgrades

- `playwright` is exact-pinned in `package.json` and the Docker base image uses
  the matching tag.
- Upgrading Playwright/Chromium changes rendering and PDF bytes. Treat it as a
  release: run `npm test`, the corpus, and golden comparisons; update baselines
  only after review; record the change in the changelog.
- Rebuild your own service image after an engine bump; do not let two replicas
  render with different engines if you promise deterministic bytes.

## Scaling notes (current honest state)

- One conversion is CPU-heavy (Chromium print + PDF post-processing). Batch runs
  reuse one warm browser, sequentially.
- The HTTP service runs a bounded in-process queue with a configurable
  concurrency. It is one process; there is no distributed queue, autoscaling, or
  fair-share scheduler.
- For higher volume: horizontally scale independent single-machine instances
  with a shared auth/state layer you provide (the built-in state dir is not
  shared), or call the CLI/library from your own job system.
- Measure before promising throughput. The corpus report carries measured
  per-document time on one machine, not a service-level throughput claim.

## Release artifacts

- npm: `colophon-pdf` (published with npm trusted publishing / OIDC from tags).
- GitHub Release: the packed tarball, attached to the tag's release.
- Docker: build from the repository `Dockerfile`; tag with your own registry
  policy.

See [RELEASING.md](RELEASING.md) and [SERVE.md](SERVE.md).
