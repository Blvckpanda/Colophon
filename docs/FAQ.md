# FAQ

### Is Colophon just Tympan renamed?

Yes and no. Tympan's two layout engines and instruments are the foundation.
Colophon reframes the product as a print compiler and adds contract profiles,
bounded page-budget fitting, deterministic render receipts, proof sheets, a
brand module, a docs system with drift checks, and a roadmap for
next-generation standards. The migration map is in [MIGRATION.md](MIGRATION.md).

### Is it open source?

MIT. See `LICENSE`.

### Why is the npm package called `colophon-pdf`?

The bare `colophon` package name on npm already belongs to an unrelated
configuration helper. `colophon-pdf` is the package; the command is `colophon`.

### Does it run in a browser tab or on a phone?

The conversion engine runs in Node and drives a headless Chromium via
Playwright. The surrounding `colophon preview` and `colophon-ui` surfaces open
in a browser, and `colophon serve` accepts HTTP, but there is no in-tab WASM
converter.

### Does it need Chromium?

Yes. Install it with `npx playwright install chromium` or point
`COLOPHON_CHROMIUM` at an existing Chrome/Chromium executable. `colophon doctor`
checks the environment.

### Is output byte-identical every time?

Within a pinned runtime — same Playwright/Chromium pin, OS, font stack, input
bytes, and assets — yes, and that is tested. A live URL, a font fallback, or an
engine bump can change bytes. Read [DETERMINISM.md](DETERMINISM.md) for the
exact promise and limits.

### What are the two layout engines?

- **Section / sheet layout** puts one detected semantic section on one page,
  shrinking only when needed to preserve the invariant. Best for slide-shaped
  and designed documents.
- **Flow layout** prints the whole body once and lets Chromium paginate prose.

`--layout auto` measures and chooses. See [CONCEPTS.md](CONCEPTS.md).

### What is the difference between a preset and a profile?

A **preset** is document furniture (`deck`, `report`, `book`, `invoice`,
`contract`). A **profile** is a contract about the PDF (`web`, `document`,
`accessible`, `archive`, `archive4`, `archive4e`, `accessible2`, `print`,
`einvoice`). They compose; explicit flags win. See [PROFILES.md](PROFILES.md).

### Does it produce PDF/A and PDF/UA?

It produces **PDF/A-2b-shaped** output (`--pdfa` / `--profile archive`),
**tagged PDF/UA-1-shaped** output (`--tagged` / `--profile accessible`), and
the **PDF 2.0 pack**: `--pdfa4` / `--pdfa4f` / `--pdfa4e` / `--profile archive4`
/ `--profile archive4e` (PDF/A-4/4f/4e) and `--tagged2` / `--profile
accessible2` (PDF/UA-2), with a **fail-closed veraPDF gate** for the PDF 2.0
claims. Measured PDF 1.7 residue and known limits are documented in
[STANDARDS.md](STANDARDS.md). PDF/A-4/4f/4e and PDF/UA-2 require a veraPDF CLI
(`--validator`, `COLOPHON_VERAPDF`, or `verapdf` on PATH) and fail verification
when it is missing or reports non-compliance. **Print** output uses
`--profile print` (PDF/X-4/X-6 with preflight, bleed/marks, output intent, and
optional `--pdfx-validator`), and **e-invoice** output uses `--profile einvoice
--einvoice-xml invoice.xml` (Factur-X on PDF/A-3b, gated by veraPDF `3b` and
Mustangproject via `--facturx-validator` / `COLOPHON_MUSTANG`).

### Can I combine accessible and archive in one PDF?

Not the PDF 1.7 pair: at the pinned PDF 1.7 validator model, one XMP packet
cannot carry both identifications, so passing `--tagged` with `--pdfa` is
refused. The PDF 2.0 pair (`--pdfa4`/`--pdfa4e` + `--tagged2`, for example
`--profile archive4 --tagged2` or `--profile archive4e --tagged2`) is allowed
as a combined claim, and the conversion passes only when both validator runs
(`4`/`4f`/`4e` and `ua2`) pass.

### What is the page-layout inspector?

`colophon preview` and the local UI (`colophon-ui`) show a page inspector built
from the same measurement pass as printing: page and margin boxes, break
decisions, source-to-page mapping, overflow and clipping overlays, a predicted
tag/reading-order view, and findings linked to the DOM nodes that cause them.
Each surface can export a JSON layout trace (`colophon preview <input> --trace
<file>`, `GET /trace`, or `GET /inspector` in the local UI) to diagnose a
failing render. It reuses the existing section measurement pipeline (no new
layout engine); the tag view is the predicted source reading order, not the
finished PDF's tag tree.

### What is a render receipt, and is it a certificate?

It is a deterministic JSON record of a conversion: hashes, checks, warnings,
engine identity, and standards tails applied. It is not a third-party
certificate or signature. See [RECEIPT.md](RECEIPT.md).

### Is the proof sheet part of my PDF?

No. `--proof` writes a separate `<name>-proof.pdf` built from the receipt. It
never changes the master, its page count, or its conformance claims.

### Why did content that appears when I print from a browser disappear?

Colophon intentionally strips the source's runtime print CSS and prints the
screen composition. Content that exists only under `@media print` or an `@page`
rule is not part of that composition. This is what defeats injected print CSS
that fragments pages unpredictably.

### Why is a page blank or my image missing?

Run `colophon lint <input> --a11y` and inspect blocked-request warnings. The
security gate blocks non-top-level `file://` requests and private/metadata
networks by default; local sibling images are inlined, other assets may need
network access or `--allow-net`. Flow blank/clipped pages fail verification.
See [TROUBLESHOOTING.md](TROUBLESHOOTING.md).

### Can I choose the number of pages?

Set a **page budget** with `--max-pages N` (library `maxPages`). Colophon first
renders normally; if the result exceeds N pages it runs a bounded fit plan: a
readable shrink ladder down to 90%, a reflow into flow layout, and an optional
alternate template/slot (`fit.alternateTemplate` / `--fit-template`). The
result, receipt, and proof sheet record the chosen strategy and scale; if the
budget still cannot be met, verification fails and lists per-section overflow
reasons. The plan never shrinks unboundedly. In flow mode without a budget,
`--fill tight` still tries its 1 / 0.98 / 0.97 micro-scale ladder.

### Does it support footnotes, running strings, or indexes?

Chromium's print pipeline has limited CSS Paged Media support. Today Colophon
offers a static running footer in flow mode, a generated Contents page,
outlines, page numbers, and TOC/outline mapping. Paged-media typesetting beyond
that is future work. Colophon does not pretend Chromium supports what it does
not; the Paged Media Acid Test reports these limits as honest known-gap
failures. See [ACID.md](ACID.md).

### What is the Paged Media Acid Test?

It is a public, versioned 30-case corpus and a `colophon acid` runner that
converts deterministic documents through one warm browser and publishes
per-engine/profile scorecards with a pinned environment and exact pass/fail/
skip reasons. It covers modern CSS, paged media, international text, standards,
security, and scale; documented Chromium/Colophon gaps fail visibly as known
gaps, validator-gated profiles skip when no veraPDF is available (and einvoice
also when Mustangproject is missing), and print/e-invoice cases run their
preflight/gates. Run `colophon acid --scorecard-dir acid-scorecard` and read
[ACID.md](ACID.md).

### Can it sign, encrypt, or redact PDFs?

Not yet as first-class pipelines. Current finishing includes deterministic
minify, watermark, and split; receipts can be externally signed. Signing,
redaction, and PDF 2.0 encryption are roadmap considerations. Verify claims in
[STANDARDS.md](STANDARDS.md) and [ROADMAP.md](ROADMAP.md) before relying on
them.

### Is there a hosted service?

`colophon serve` is a production-shaped, single-machine HTTP service with
per-tenant keys, queueing, TTL retention, and optional durable state. A paid
hosted tier is not built. See [SERVE.md](SERVE.md).

### How is untrusted HTML handled?

A default request gate blocks local-file reads and private/metadata network
targets, and optionally blocks all network access. The HTTP service accepts
only `html` or `url` (never server paths) and owns network policy. See
[SECURITY.md](SECURITY.md) for the honest limits (for example, per-job cgroup
limits are an operator responsibility in 0.10.0).

### Does AI run inside the renderer?

No. The render path is deterministic. AI may help author HTML or explain
findings in surrounding tools, but it is not allowed to silently change a
document or decide whether verification passed.

### What is a capture bundle, and why replay?

`colophon bundle` converts a document and writes a self-contained
`.colophon.json` archive of the post-script source snapshot, captured allowed
responses (CSS/fonts/images), normalized options, engine pins, and expected PDF
hash / receipt id. `colophon replay` reproduces the PDF offline from that
archive in the pinned runtime, refuses tampered bundles or engine drift unless
explicitly allowed, and verifies the PDF bytes and receipt id. See
[BUNDLE.md](BUNDLE.md). Limits: canvas bitmaps, JS `blob:` URLs and dynamic
iframe DOM are not captured.

### Is Colophon better than Prince, PDFreactor, or WeasyPrint?

Not across the board, and the docs do not claim that. Colophon's edge is
browser-grade fidelity plus proof: deterministic receipts, separate proof
sheets, capture bundle/replay, default security, validator-gated PDF 2.0 claims
with recorded validator findings, and debugging instruments in one pipeline.
Incumbents are ahead on paged-media typesetting (footnotes, running strings,
cross-references), print production, forms/signatures, and the full standards
matrix (PDF/X, Factur-X versions); WeasyPrint lists PDF/A-4 and PDF/UA-2
variants with a validity caveat, PDFreactor documents PDF/UA-2/PDF/A-4 modes in
recent material, and Prince marked PDF/A-4/4f and PDF 2.0 profile done in
December 2026. See the dated, sourced comparison in [COMPETITORS.md](COMPETITORS.md)
and the plan to compete on validator-backed proof in [ROADMAP.md](ROADMAP.md).

### Do the docs include a progress tracker?

Yes: [PROGRESS.md](PROGRESS.md) is the live status tracker (overall status,
milestones, release readiness, blockers). [ROADMAP.md](ROADMAP.md) holds the
durable milestone descriptions.

### Where do I report bugs or contribute?

Use the repository issues/PRs. Read [CONTRIBUTING.md](../CONTRIBUTING.md),
[ARCHITECTURE.md](ARCHITECTURE.md), and [TESTING.md](TESTING.md) first.
