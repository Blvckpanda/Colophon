# ADR-0006: Default network policy blocks private targets and local reads

- **Status:** Accepted (carried from Tympan; reaffirmed for Colophon 0.10.0)

## Context

The primary inputs are untrusted HTML documents, sometimes single-file bundles
from AI assistants that legitimately load remote fonts/CDNs. A strict
allowlist-by-default would break zero-config conversion of those documents; no
gate would let a document read local files or probe internal networks.

## Decision

1. Allow the top-level source document; block every other `file://` request.
2. Block private, loopback, link-local, CGNAT, ULA, and metadata network
   targets by default. Judge addresses, not just names: normalize numeric/IPv6
   spellings, resolve hostnames, block if any resolved address is private, and
   fail closed on DNS failure. Cache decisions briefly (60 seconds).
3. Allow explicit loosening: `--offline` blocks all non-file network requests;
   `--allow-net <host>` overrides the blocklist for named hosts; `*` allows
   everything.
4. Count and report every blocked request; include blocked count/details in the
   audit and receipt warnings.
5. Inline allowed local sibling images via Node as data URIs instead of
   unblocking `file://`.
6. In the HTTP service, accept only `html` or `url`, never server paths, and
   keep network policy server-owned (drop client `offline`/`allowNet`).

## Consequences

- Zero-config conversion works for public CDN assets while protecting local
  files and metadata endpoints by default.
- Users with private-host assets must opt in (`--allow-net`), and the server
  policy controls hosted jobs.
- The request gate is a policy layer, not a complete sandbox: container egress
  controls, resource limits, and reverse-proxy protections remain operator
  responsibilities. DNS rebinding races are documented as a residual risk.
