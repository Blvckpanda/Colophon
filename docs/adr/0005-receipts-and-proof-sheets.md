# ADR-0005: Render receipts and proof sheets are separate artifacts

- **Status:** Accepted (2026-12-26, Colophon 0.10.0)

## Context

A verification boolean is not enough for CI, audit, or debugging. Teams need to
know what was checked, what was warned, what bytes were produced, and which
engine produced them. Evidence must not alter the PDF it describes: appending
a proof page would change page counts, page budgets, print layout, and
standards claims.

## Decision

1. **Render receipt** (`src/receipt.js`):
   - deterministic JSON built from real pipeline result fields (no invented
     checks);
   - includes product/engine identity, input label/content hash, output
     basename/SHA-256/bytes/pages, profile/layout, standards tails, quality,
     page budget, checks, warnings, and raw verification;
   - content-derived `receiptId` (`rcpt_` + 24 hex characters);
   - fixed-epoch `renderedAt` by default; `meta.renderedAt` is an explicit
     opt-in to non-determinism;
   - CLI `--receipt <path>` writes single-file or per-input in a directory;
     written even when verification fails.
2. **Proof sheet**:
   - built from the receipt as a separate one-page A4 PDF using pdf-lib
     standard fonts, fixed layout, fixed metadata, no random IDs;
   - shows status, key facts, hashes, checks, warnings, and an explicit scope
     note ("not a third-party validation certificate");
   - CLI `--proof` writes `<master>-proof.pdf`; never appended or merged.
3. **Schema versioning**: schema version lives in `src/brand.js`
   (`RECEIPT_SCHEMA_VERSION = "1.0"`); breaking schema changes bump it and
   update `docs/RECEIPT.md`.
4. **No signing claim.** Receipts are unsigned in 1.0; signing/attestation is a
   later layer.

## Consequences

- CI can gate on a stable JSON artifact and archive it with the PDF.
- Failed conversions can still produce a diagnostic receipt when a master
  exists.
- Side artifacts can be written for single, batch, and stdout (`--receipt` only)
  paths.
- Proof sheets are reviewable without touching the artifact; they do not claim
  more than Colophon actually checked.
