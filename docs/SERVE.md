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
| **Quota/billing** | Per-tenant ceiling on unfinished jobs (finished results are kept until the TTL, oldest dropped past eight times the ceiling) plus a meter (submitted/succeeded/failed, pages, bytes, convert ms), persisted with `--state-dir`, reported on `/v1/me` | Plans, invoices, rate limits, fair-share |
| **Observability** | `/healthz`, startup line, job progress, and `GET /v1/jobs/:id/events` SSE stream (`status`, `progress`, terminal `done`/`failed`, `closed`) | Request logs, metrics, traces |
| **Receipts/proofs** | Finished jobs expose deterministic receipt JSON and one-page proof sheets at `GET /v1/jobs/:id/receipt` and `GET /v1/jobs/:id/proof` (including failed-verification jobs); artifacts are tenant-isolated, redacted of server paths, kept with the job through TTL/DELETE and durable restarts, and the job report records their SHA-256/byte hashes | Signed receipts, external timestamping |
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
<state-dir>/payloads/       submitted HTML, finished PDFs, receipt JSON, and proof sheets (<id>.html, <id>.pdf, <id>.receipt.json, <id>.proof.pdf)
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
| `GET /v1/me` | yes | tenant, held and unfinished job counts, ceiling, concurrency, retention, meter |
| `POST /v1/jobs` | yes | `{ html \| url, options? }` → `202 { id, status, ... }` |
| `GET /v1/jobs/:id` | yes | status, report (pages, bytes, fill line, artifact hashes), `pdfUrl`, `receiptUrl`, `proofUrl` |
| `GET /v1/jobs/:id/pdf` | yes | the PDF (`application/pdf`), or `409` while not done |
| `GET /v1/jobs/:id/receipt` | yes | the deterministic receipt JSON for a finished job (including failed verification), or `409` while not ready |
| `GET /v1/jobs/:id/proof` | yes | the one-page proof sheet PDF for a finished job (including failed verification), or `409` while not ready |
| `GET /v1/jobs/:id/events` | yes | Server-Sent Events stream: immediate status/progress snapshot, then status/progress updates and a terminal `done`/`failed` event, or `closed` on DELETE/TTL; `429` when the tenant's open-stream limit is reached |
| `DELETE /v1/jobs/:id` | yes | release the job and its bytes early |

`options` may set a documented allowlist of design values:
`selector`, `format`, `orientation`, `margins`, `contentWidth`, `background`,
`probe`, `outline`, `title`, `author`, `subject`, `teaser`, `waitFor`,
`waitTimeout`, `targetFill`, `flow`, `pageNumbers`, `layout`, `fill`, `toc`,
`pageFooter`, `pageHeader`, `pageHeaderSkipFirst`, `preset`, and `maxPages`.
The running header/footer options accept `{page}`, `{pages}`, and `{title}`
placeholders.
Contract options are also accepted: `profile` (any of `web`, `document`,
`accessible`, `archive`, `archive4`, `archive4e`, `accessible2`, `print`,
`einvoice`), the PDF 2.0 claims `pdfa4`, `pdfa4Conformance` (`4`/`4e`/`4f`),
and `tagged2`, and `attachments` (the same `{ name, data, encoding?, mimeType?,
description?, afRelationship? }` objects as the library; validated before
queueing, including against the profile's claim defaults). For the `einvoice`
profile the optional `einvoiceXml` / `invoiceData` / `einvoiceConformance`
inputs are accepted as well. Unknown design options are dropped; a bad
`profile`, malformed claims/attachments, invalid `pageHeader`/`pageFooter`
options (empty values, non-flow use, or skip-first without a header), or a
conflicting contract is a `400` before a job is queued.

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
fail-closed gate record), `claims`, a compact `verdict` (`ok`, `validator`,
`claims`, `findings`, `error`), and `artifacts` (`pdf`, `receipt`, and `proof`
SHA-256 and byte sizes, with the PDF page count). A standards-gate failure
makes the job **failed** and keeps the report available through
`GET /v1/jobs/:id`; the receipt and proof sheet routes still return that
failed-verification job's evidence (with status `failed`), while the PDF route
returns `409` for a failed job. Finished job responses include `receiptUrl` and
`proofUrl`, and the receipt and proof sheet are redacted of server
validator/workdir paths before they are stored. The job error names the failed
claim/verdict, not a server path.

Status codes: `400` bad request (including "never a server file path", bad
profile/claims/attachments, and client-supplied validator paths), `401`
missing/invalid key, `404` unknown route, another tenant's job, or a deleted or
expired job, `405` wrong method, `409` PDF/receipt/proof requested before the
required artifact is ready (including `/pdf` for a failed job), `413` body over
the limit (2 MB), `429` tenant over its ceiling of unfinished jobs or its open SSE-stream limit,
`503` the queue is full.

A job that converts but fails its own verification is reported **failed**: the
contract is a verified PDF, not merely a PDF.

### Job progress over Server-Sent Events

`GET /v1/jobs/:id/events` (authenticated and tenant-isolated like the other job
routes; another tenant's id is `404`) returns `text/event-stream`. On connect it
immediately sends an `event: status` carrying the public job view (including any
current status, report, artifact URLs, and the last progress entries), plus
`event: progress` events for retained progress entries. While the job runs it
streams:

| Event | Data | When |
|---|---|---|
| `status` | public job view (`publicJob`) | immediately, and on every status change |
| `progress` | `{ id, event, status }` (stored progress event name, never raw converter payload) | on each new progress event |
| `done` / `failed` | final public job view | when the job reaches a terminal status; the stream then closes |
| `closed` | `{ id, reason }` (`deleted`, `expired`, `server-close`) | when DELETE, TTL expiry, or shutdown ends the stream |

A stream opened after the job already finished receives the snapshot and its
terminal event and closes immediately. Open streams close when their job is
deleted or expires, and event payloads carry the public job view only, so
server validator/workdir paths never appear. Open streams are bounded per
tenant (default `4`, `createServeServer({ maxEventStreamsPerTenant })`; also in
`servePolicy()`); exceeding the bound returns `429` before the stream opens, and
a client disconnect releases its slot.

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
7. ~~Receipts and proof sheets for hosted jobs~~ — shipped as
   `GET /v1/jobs/:id/receipt` and `GET /v1/jobs/:id/proof`; job reports carry
   artifact hashes and claim/verdicts.
8. A pricing question answered with the corpus numbers ([BENCHMARKS.md](BENCHMARKS.md)):
   what a page costs in CPU time and bytes, measured, not guessed.
