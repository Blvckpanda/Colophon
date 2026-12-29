# `colophon serve` — the HTTP service

An HTTP API in front of the same converter the CLI runs. It exists to answer
one question honestly: **what would a hosted Colophon actually be, and which
parts are real today?**

```bash
COLOPHON_KEYS="key_live_abc:acme,key_test_xyz:demo" colophon serve --port 8080
# colophon serve: http://127.0.0.1:8080 - 2 tenant key(s), concurrency 2, retention 15 min
```

Legacy `TYMPAN_KEYS` is still read as a fallback; `COLOPHON_KEYS` wins.

## What is real, and what is a spike

| Area | Today (0.10.0) | Before this is a paid product |
|---|---|---|
| **Auth** | Per-tenant API keys (timing-safe comparison, SHA-256 at rest); with `--state-dir` the store is persistent and revocation is live; empty key store = no access | Database-backed keys, per-key scopes/expiry, audit trails |
| **Isolation** | A key sees only its own jobs (404 for another tenant's id) | — |
| **Queue** | Bounded FIFO, worker pool, `concurrency` jobs in flight, per-tenant ceiling; with `--state-dir` a journal re-queues incomplete work on restart (at-least-once) | External broker, cross-machine scheduling, fair-share |
| **Results** | PDFs + submitted HTML in a temp dir, deleted with the job; with `--state-dir` they live under `payloads/` and survive | Object storage with lifecycle rules |
| **Retention** | TTL (default 15 min) swept by a timer; `DELETE /v1/jobs/:id` releases early; the journal row is dropped with the bytes | Configurable per-plan retention, audited |
| **Quota/billing** | Per-tenant job ceiling plus a meter (submitted/succeeded/failed, pages, bytes, convert ms), persisted with `--state-dir`, reported on `/v1/me` | Plans, invoices, rate limits, fair-share |
| **Observability** | `/healthz`, startup line, job progress | Request logs, metrics, traces |
| **Receipts/proofs** | Not exposed through the HTTP job API; use the CLI/library | Job receipts/proofs as downloadable artifacts |
| **Standards contracts** | Contract profiles, PDF 2.0 claims, and attachments may be requested as job options; clients cannot supply validator paths. The server owns `--validator` / `--facturx-validator` / `--pdfx-validator` (and their env fallbacks), runs the same fail-closed standards gate as the CLI/library, and records claim/verdict data in each job report (including failed gates). `maxPages` is accepted and jobs get the bounded shrink/reflow fit plan | Purchase orders / receipt artifacts, per-plan validator quotas |

It is a spike with production-shaped seams; those seams show where a paid
tier's hard questions live.

## The two decisions that make it an API and not an SSRF proxy

1. **A caller sends `html` or `url`. Never a path.** The CLI converts local files
   because a human chose them; an API that accepted paths would let any key read
   the server's filesystem. A `path` or `file` field is refused by name, with
   the reason, before the generic unknown-field check.
2. **Network policy belongs to the server.** `offline` and `allowNet` are
   dropped from a submitted job, not honored. The server's gate still refuses
   non-top-level `file://` reads and private/metadata IP ranges. If a tenant
   could set `allowNet`, a tenant could point the converter at the host's
   internal network.

Both are pinned by tests (`test/serve.test.mjs`), including the negative: a job
submitted with `options.allowNet = ['*']` reaches the converter with no
`allowNet` at all.

## Durable mode: `--state-dir`

Opt-in, because a CLI server that creates directories the operator did not name
is worse than a spike. With `--state-dir <dir>` (env
`COLOPHON_SERVE_STATE_DIR`) the directory holds four kinds of thing, every
write atomic (`.tmp` + rename):

```
<state-dir>/tenants.json    SHA-256 digests + tenant names — never plaintext keys
<state-dir>/jobs/<id>.json  one journal row per accepted job; no payload, no paths
<state-dir>/payloads/       submitted HTML and finished PDFs (<id>.html, <id>.pdf)
<state-dir>/meter.json      per-tenant counters, rewritten on every job finish
```

```bash
colophon serve --state-dir /var/lib/colophon
colophon serve keys add key_live_abc:acme --state-dir /var/lib/colophon
colophon serve keys list --state-dir /var/lib/colophon
colophon serve keys revoke 3f9a1c2d --state-dir /var/lib/colophon   # hash prefix works
```

**Restart semantics, stated rather than implied.** On boot the journal is read
and every `queued` or `running` row is re-queued: a job accepted but not
finished by the previous process is converted by this one — at-least-once. A
`running` row is re-run because a killed conversion has no trustworthy partial
output. If a row's HTML payload or PDF is not on disk, the job becomes `failed`
with that reason (`payload lost on restart` / `result lost on restart`) rather
than hanging or 500ing later. `COLOPHON_KEYS` keys are persisted (hashed) at
start, so both sources authorize; the store is re-read per request, so a
revocation refuses the very next call. The meter is the record, not the
response: `DELETE` releases bytes without rewriting accounting, and the TTL
sweep drops journal rows like it drops PDFs.

**The shapes deliberately not chosen:** a database, an external broker, object
storage — each is a component to operate, and none is what this tier is for. A
directory of small JSON files is the whole durability story, with no dependency
the project does not already ship.

## API

| Route | Auth | What |
|---|---|---|
| `GET /healthz` | no | `{ ok, queued, active, jobs }` — for a load balancer |
| `GET /v1/me` | yes | tenant, live job count, ceiling, concurrency, retention, meter |
| `POST /v1/jobs` | yes | `{ html \| url, options? }` → `202 { id, status, ... }` |
| `GET /v1/jobs/:id` | yes | status, report (pages, bytes, fill line), `pdfUrl` |
| `GET /v1/jobs/:id/pdf` | yes | the PDF (`application/pdf`), or `409` while not done |
| `DELETE /v1/jobs/:id` | yes | release the job and its bytes early |

`options` may set a documented allowlist of design values:
`selector`, `format`, `orientation`, `margins`, `contentWidth`, `background`,
`probe`, `outline`, `title`, `author`, `subject`, `teaser`, `waitFor`,
`waitTimeout`, `targetFill`, `flow`, `pageNumbers`, `layout`, `fill`, `toc`,
`pageFooter`, `pageHeader`, `pageHeaderSkipFirst`, `preset`, and `maxPages`.
Contract options are also accepted: `profile` (any of `web`, `document`,
`accessible`, `archive`, `archive4`, `archive4e`, `accessible2`, `print`,
`einvoice`), the PDF 2.0 claims `pdfa4`, `pdfa4Conformance` (`4`/`4e`/`4f`),
and `tagged2`, and `attachments` (the same `{ name, data, encoding?, mimeType?,
description?, afRelationship? }` objects as the library; validated before
queueing, including against the profile's claim defaults). For the `einvoice`
profile the optional `einvoiceXml` / `invoiceData` / `einvoiceConformance`
inputs are accepted as well. Unknown design options are dropped; a bad
`profile`, malformed claims/attachments, or a conflicting contract is a `400`
before a job is queued.

**Validator paths are server-owned.** A client that sends `validatorPath`,
`facturxValidatorPath`, `pdfxValidatorPath`, or `mustangPath` in `options` gets
`400` ("validator paths are server-configured"), not a silent drop, so a tenant
cannot choose a binary for the host to execute. Configure the server with
`colophon serve --validator <verapdf> --facturx-validator <mustang>
--pdfx-validator <pdfx>` or the `COLOPHON_VERAPDF` / `COLOPHON_MUSTANG` /
`COLOPHON_PDFX_VALIDATOR` environment variables (the equivalent
`createServeServer({ validatorPath, facturxValidatorPath, pdfxValidatorPath })`
options exist for embedding). Server paths never appear in public job
responses or reports. Network policy (`allowNet` and `offline`) is dropped
because the server owns policy; `fit` is dropped so alternate templates are not
accepted over HTTP. A `maxPages` job gets the bounded shrink/reflow fit plan;
`contentWidth` can narrow the layout but is capped at the printable column, so a
tenant cannot ask for a page Chromium would have to scale down.

A job report carries `profile`, the applied `standards` tails (`tagged`, `pdfa`,
`pdfa4`, `tagged2`, `print`, `einvoice`), `standardsValidation` (the full
fail-closed gate record), `claims`, and a compact `verdict` (`ok`, `validator`,
`claims`, `findings`, `error`). A standards-gate failure makes the job
**failed** and keeps the report available through `GET /v1/jobs/:id`; the PDF
route still returns `409` for a failed job. The job error names the failed
claim/verdict, not a server path.

Status codes: `400` bad request (including "never a server file path", bad
profile/claims/attachments, and client-supplied validator paths), `401`
missing/invalid key, `404` unknown route or another tenant's job, `405` wrong
method, `409` PDF requested before the job is done, `413` body over the limit
(2 MB), `429` tenant over its job ceiling, `503` the queue is full.

A job that converts but fails its own verification is reported **failed**: the
contract is a verified PDF, not merely a PDF.

## Docker

```bash
docker build -t colophon .
docker run --rm -p 8080:8080 -e COLOPHON_KEYS="key_live_abc:acme" colophon
```

The image is based on the Playwright image **at the exact version pinned in
`package.json`** (`1.63.0`): the promise is reproducible bytes, so the container
that runs the engine is pinned to the same release. It runs as the image's
non-root user, ships no source map and no dev dependency, and its healthcheck
calls `/healthz`.

Two deployment notes. Chromium may need sandbox configuration in some container
runtimes — set `COLOPHON_CHROMIUM` to a system Chrome, or configure the runtime,
rather than shipping `--no-sandbox` to everyone. The image passes
`--host 0.0.0.0` so the mapped port is reachable from the Docker host; a local
`colophon serve` still binds `127.0.0.1` by default. Put a reverse proxy in front
for TLS, connection limits and request logging; the body cap here is a
correctness guard, not a substitute for one.

## Environment

| Variable | Meaning |
|---|---|
| `COLOPHON_KEYS` | `key:tenant` pairs, comma separated. Required unless durable keys are stored; no keys means no access |
| `COLOPHON_SERVE_HOST` | Bind address (default `127.0.0.1`; `--host` overrides) |
| `COLOPHON_SERVE_CONCURRENCY` | Jobs in flight (default 2; `--concurrency` overrides) |
| `COLOPHON_SERVE_STATE_DIR` | Opt-in durable state dir (`--state-dir` overrides); absent = pure spike, nothing written |
| `COLOPHON_VERAPDF` | Server-owned veraPDF-compatible validator for PDF 2.0 / PDF/A-3b standards jobs (`--validator` overrides) |
| `COLOPHON_MUSTANG` | Server-owned Mustangproject Factur-X validator for `einvoice` jobs (`--facturx-validator` overrides) |
| `COLOPHON_PDFX_VALIDATOR` | Optional server-owned external PDF/X validator for `print` jobs (`--pdfx-validator` overrides) |
| `COLOPHON_CHROMIUM` | Path to a Chrome/Chromium executable (else the Playwright cache) |

Legacy `TYMPAN_*` names are still read as fallbacks.

## What a paid tier would need before charging anyone

1. ~~Keys hashed at rest with rotation and revocation~~ — shipped at file level
   (`tenants.json`, `serve keys`); the database and per-key scopes are still
   ahead.
2. ~~A queue a restart does not lose~~ — shipped as an at-least-once journal
   (`jobs/`); object storage for results is still ahead.
3. ~~Metering per tenant~~ — shipped (jobs by outcome, pages, bytes, convert
   ms, on `/v1/me`); plans and invoices are still ahead.
4. Per-tenant rate limits and a fair-share scheduler, so one tenant cannot
   starve another (today: FIFO and a per-tenant ceiling).
5. Request logs with tenant attribution and retention, and an abuse path for a
   tenant submitting hostile HTML or URLs.
6. Per-job resource limits / process isolation beyond the current single Node
   process, and reverse-proxy timeouts.
7. Receipts and proof sheets for hosted jobs (job reports already carry standards
   claims/verdicts).
8. A pricing question answered with the corpus numbers ([BENCHMARKS.md](BENCHMARKS.md)):
   what a page costs in CPU time and bytes, measured, not guessed.
