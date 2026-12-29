# Colophon — Product Spec

> A print compiler for the web. Working name: **Colophon** (adopted 0.10.0;
> formerly Tympan). This charter states the product's positioning, principles,
> scope, and adoption decisions; implementation details live in the linked docs.

## 1. Positioning

**One line:** HTML in. Verified PDF out.

**What it is:** A deterministic, secure HTML→PDF compiler with two layout
engines, contract profiles, verification, render receipts, and proof sheets.
It is built for teams whose PDFs are part of their product or their record.

**Primary users (shipped):** developers producing invoices, reports, briefs,
contracts, proposals, and statements from HTML in CI, on servers, or locally;
teams converting single-file AI-generated HTML whose runtime print CSS breaks
browser printing; platform teams rendering untrusted HTML safely; teams that
need document output tested like code.

**Roadmap users:** regulated teams needing PDF/UA-2, PDF/A-4, PDF/X, or
Factur-X with validator-backed receipts; mail operations needing page-budget
fitting and variable-data batches; publishers needing deeper paged-media
typesetting.

**The wedge:** give high-stakes HTML documents a verified PDF outcome, with a
receipt. The first expression of the wedge is profile-based standards tails +
bounded page-budget fitting + deterministic render receipts + separate proof
sheets. The PDF 2.0 pack extends it with validator-gated PDF/A-4 and PDF/UA-2
profiles.

**Non-goals (current):**

- A new browser layout engine from scratch.
- A general PDF editor, office-suite converter, OCR system, or design tool.
- Conversion inside a browser tab or on a phone.
- AI in the deterministic render path.
- Silent, unverified conformance claims.

## 2. Principles

- **Great output with zero flags; every default is deliberate.**
- **Determinism over cleverness.** Anything non-deterministic is explicit and
  recorded.
- **Fail loudly with actionable errors; never silently produce a broken PDF.**
- **Secure by default; loosening is explicit.**
- **The artifact and the proof are separate.** Never alter a PDF to attach its
  receipt; never let a receipt claim more than was checked.
- **Truthful labels.** Shipped, Experimental, Planned, Non-goal. Docs and
  roadmap distinguish them.
- **A contract is only as strong as its checks.** Page budgets run a bounded,
  reported fit plan and fail verification only when the budget still cannot be
  met; standards claims have named validator evidence or are marked applied,
  not certified.
- **Build on Chromium; own the pipeline around it.**
- **Ship in slices. Each slice must be useful on its own.**

## 3. Architecture summary

```text
CLI / library / HTTP
        ↓
capture + clean template → layout engine (section or flow) → finalize
        ↓                                                    ↓
verification + page budget                             standards tails / finishing
        ↓
result → JSON report / render receipt / proof sheet
```

Canonical details: [ARCHITECTURE.md](docs/ARCHITECTURE.md). Core engines and
instruments are the Tympan 0.9 line retained under Colophon:
`src/pipeline.js`, `src/template.js`, `src/detect.js`, `src/flow.js`,
`src/finalize.js`, `src/tagged.js`, `src/security.js`, `src/lint.js`,
`src/golden.js`, `src/preview.js`, `src/serve.js`.

New in 0.10.0: `src/brand.js`, `src/profiles.js`, `src/receipt.js`,
`src/bundle.js`, `src/pdf2.js`, `src/standard.js`, `src/validator.js`,
`src/inspector.js`, `src/acid-corpus.js`, `src/acid.js`, `src/print.js`,
`src/einvoice.js`, bounded page-budget fitting in
`src/verify.js` / `src/fit.js`, documentation system in `docs/`, CLI aliases and
env compatibility.

## 4. Scope shipped in 0.10.0

- **Layout:** section/sheet (default, closed-loop shrink), flow, auto picker;
  prelude/cover capture; footer merge; background; source-width clamping.
- **Document features:** page numbers, static running footer, TOC, outlines,
  fill policies, presets.
- **Profiles:** `web`, `document`, `accessible`, `archive`, `archive4`,
  `accessible2`, `print`, `einvoice`; composition with presets; explicit flags
  win; conflict refusal. The PDF 2.0, print-preflight, and e-invoice gates fail
  closed.
- **Print and e-invoice profiles:** PDF/X-4/X-6 output with GTS_PDFX output
  intent, ICC validation, bleed/trim/crop boxes, DeviceCMYK crop marks,
  spot-color Separation rewriting, built-in structural preflight (recorded
  warnings), and optional external PDF/X validator; Factur-X/ZUGFeRD on the
  PDF/A-3b archival path with embedded `/AFRelationship /Alternative` CII XML,
  Factur-X extension-schema XMP, preflight, and mandatory fail-closed veraPDF
  `3b` + Mustangproject gates. Tails, preflight, and validator results are
  recorded in results, receipts, and proof sheets; the Acid Test runs active
  `standards-pdfx4` and `standards-facturx` cases.
- **PDF 2.0 standards pack:** PDF/A-4/4f/4e and PDF/UA-2 tails (PDF 2.0 header,
  XMP, output intent, embedded-file rules, engineering-file Associated Files
  with `AFRelationship` and 3D/annotation rules for 4e, Document namespace,
  FENote, Associated Files, structure destinations, MathML where the source
  provides it), validated with a named external validator whose version and
  exact findings are recorded in the receipt; combined PDF/A-4/4e + PDF/UA-2
  claims pass only when both validator runs pass.
- **Verification:** page invariants, probes, blank/clipped/overflow checks,
  bounded page-budget fitting (shrink/reflow/alternate template).
- **Page-layout inspector:** `colophon preview` and `colophon-ui` expose page
  and margin boxes, break decisions, source-to-page mapping, overflow and
  clipping overlays, a predicted tag/reading-order view, findings linked to the
  DOM nodes that cause them, and an exportable JSON trace. It reuses the
  printer's measurement pass; no separate layout engine.
- **Proof:** deterministic render receipt (schema 1.0), offline receipt
  verification against the PDF bytes (`colophon verify-receipt` /
  `verifyReceipt()`), separate proof sheet, and capture bundles with
  deterministic offline replay (`colophon bundle` / `colophon replay`,
  tamper-evident integrity hash, engine-pin check, verified PDF bytes +
  receipt id).
- **Paged Media Acid Test:** public versioned 30-case corpus and `colophon
  acid` runner across modern CSS, paged media, international text, standards,
  security and scale, with per-engine/profile scorecards, pinned environment,
  and honest known-gap/skip reasons.
- **Standards tails (measured, flow-only):** tagged output with PDF/UA-1
  identifier; PDF/A-2b-shaped output with sRGB OutputIntent. One claim per XMP
  packet at the pinned validator model.
- **Instruments:** lint, source a11y audit, bytes audit, golden regression with
  diffs, page-layout inspector, Paged Media Acid Test, preview, local UI,
  minify, watermark, split, email variant.
- **Inputs/batch:** files, URLs, stdin, globs, stdout; one warm browser.
- **Security:** default request gate, offline/allow-net, SSRF/file blocks,
  counted blocks; HTTP server policy ownership.
- **HTTP service:** per-tenant keys, queue, TTL, optional durable
  single-machine state, metering, Dockerfile.
- **Engineering:** 52-document corpus, versioned Paged Media Acid Test corpus
  and scorecards, test suite, docs check, compatibility aliases, migration
  guide.

Details and caveats: [CONCEPTS.md](docs/CONCEPTS.md),
[PROFILES.md](docs/PROFILES.md), [RECEIPT.md](docs/RECEIPT.md),
[STANDARDS.md](docs/STANDARDS.md), [SECURITY.md](docs/SECURITY.md).

## 5. Planned scope

Milestones 1–6 (capture bundle/replay, page-budget fitting, PDF 2.0 standards
pack, page-layout inspector, Paged Media Acid Test, print and e-invoice
profiles) are implemented in the 0.10.0 line; verification status is tracked
in [PROGRESS.md](docs/PROGRESS.md). The next milestones are tracked in
[ROADMAP.md](docs/ROADMAP.md).

Later candidates and explicit non-goals are listed in the roadmap.

## 6. Quality bar

- **Tests:** `npm test` covers pure logic, browser-backed conversion, security,
  determinism, serve, golden regression, receipts/proofs/profiles, and docs.
- **Determinism:** same input + options + pinned engine + same OS/font stack →
  byte-identical output; tested in-process and across cold processes. Engine
  bumps are rendering changes.
- **Security:** hostile HTML must not read non-top-level local files or reach
  private/metadata networks by default; blocks are counted and reported; HTTP
  callers cannot submit paths or set network policy.
- **Standards:** every claim has a named measurement or is marked unverified/
  planned. Current measurements are recorded in [STANDARDS.md](docs/STANDARDS.md):
  PDF/UA-1-shaped tagged output 105/106 rules, 809/811 checks; PDF/A-2b
  144/144 rules on artifacts tried.
- **Docs:** required docs, internal links, rename boundary, and CLI/doc
  agreement are checked by `npm run docs:check` and `test/docs.test.mjs`.
- **Performance:** corpus numbers are published with corpus hash, engine pin,
  platform, and date; they are not a throughput promise.

## 7. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Chromium engine drift changes output | Exact-pinned Playwright; doctor check; deliberate engine bumps with full gates; receipts record version |
| Chromium paged-media limits | Two explicit layout engines; honest limits; the Paged Media Acid Test publishes known-gap failures; roadmap for deeper typesetting |
| Claiming more standards compliance than measured | Tails measured with named validator; receipts say "applied"; proof sheet states scope; validator-gated profiles fail closed and record validator identity/findings |
| Rename breaks scripts or deployments | Legacy bin shims and `TYMPAN_*` env fallbacks; migration guide; additive JSON changes |
| Docs drift after rapid work | Single canonical home per fact; docs check; truth labels |
| Untrusted HTML/resource exhaustion | Request gate, offline mode, server policy ownership, container guidance; per-job limits remain an operator concern |
| Scope creep | Charter non-goals; roadmap milestones sized as user-visible features; plan changes recorded in ADRs |

## 8. Adoption decisions

1. **Name and package.** Product/command `colophon`; npm package
   `colophon-pdf` (bare `colophon` taken); repository URL
   `Blvckpanda/Colophon`; compatibility aliases for `tympan`. See ADR-0001 and
   [MIGRATION.md](docs/MIGRATION.md).
2. **Engine.** Playwright's Chromium remains the exact-pinned engine; no custom
   layout engine in the current scope. See ADR-0002.
3. **Determinism scope.** Byte-identical output is promised within a pinned
   runtime, same OS/fonts, unchanged input/assets. Rename changed metadata
   prefixes once. See ADR-0003 and [DETERMINISM.md](docs/DETERMINISM.md).
4. **Profiles vs presets vs flags.** Profiles are contracts; presets are
   furniture; explicit flags win; conflicts fail. See ADR-0004 and
   [PROFILES.md](docs/PROFILES.md).
5. **Page budgets.** `--max-pages` runs a bounded, explicit fit plan (readable
   shrink ladder with a 0.9 floor, flow reflow, optional alternate
   template/slot) and reports the chosen strategy and per-section overflow
   reasons. It fails verification only when the budget still cannot be met;
   it never shrinks unboundedly. See [PROFILES.md](docs/PROFILES.md).
6. **Receipts/proofs.** Separate deterministic artifacts, never appended to
   the master; schema 1.0; not a third-party certificate; unsigned in 1.0. See
   ADR-0005 and [RECEIPT.md](docs/RECEIPT.md).
7. **Network policy.** Blocklist-by-default for private/metadata networks and
   non-top-level `file://`; explicit offline/allowlist; server owns policy. See
   ADR-0006 and [SECURITY.md](docs/SECURITY.md).
8. **Language.** ESM JavaScript plus hand-written `types/index.d.ts`; no build
   step. Revisit after 1.0.
9. **Standards.** Only measured claims are shipped; `--tagged` and `--pdfa`
   cannot combine at the pinned validator model. The PDF 2.0 pack
   (`archive4`, `accessible2`) is validator-backed and fail-closed: the
   external validator's name, version, and exact findings are recorded in the
   receipt, and combined PDF/A-4 + PDF/UA-2 claims are allowed only when both
   validations pass. `print` (PDF/X-4/X-6) runs a fail-closed built-in preflight
   with optional external validator, and `einvoice` (Factur-X on PDF/A-3b)
   requires both veraPDF `3b` and Mustangproject Factur-X validation. See
   [STANDARDS.md](docs/STANDARDS.md).

## 9. Naming

**Colophon** — the note at the end of a book recording how it was made. The
product emits the PDF and the record of how it was made: render receipt and
proof sheet. Former name: **Tympan** (the sheet on a printing press that presses
paper against type), used through 0.9.x.

## 10. Where to look next

- [docs/README.md](docs/README.md) — documentation map
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — system design
- [docs/ROADMAP.md](docs/ROADMAP.md) — milestones
- [docs/adr/README.md](docs/adr/README.md) — decisions
- [CHANGELOG.md](CHANGELOG.md) — history
