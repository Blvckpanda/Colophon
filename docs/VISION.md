# Vision

> **HTML in. Verified PDF out.**

## The thesis

There is no literal 101% HTML-to-PDF converter. Every serious engine optimizes
a different peak: Chromium owns modern web fidelity; Prince and PDFreactor own
paged-media typesetting, print, and document standards; WeasyPrint owns
open-source paged media. None gives a team a browser-grade render **and**
standards-grade document output **and** a machine-checkable record that the
result is right.

Colophon's bet is that the winning product is not "another converter" but a
**print compiler**: a pipeline that takes HTML/CSS as source, compiles it for a
declared PDF profile, verifies the artifact, and emits a receipt that says what
was produced, how, and what remains uncertain.

The PDF is necessary but not sufficient. The proof is the product.

## What "best" means

A PDF tool can be judged along eight axes that genuinely pull against one
another:

1. **Web fidelity** — modern CSS, fonts, SVG, canvas, shadow DOM, JavaScript.
2. **Paged-media correctness** — margin boxes, running heads, footnotes, TOC,
   cross-references, named pages, widows/orphans, spreads.
3. **Semantic correctness** — tagged structure, reading order, alt text,
   tables, math, language, artifacts.
4. **PDF fitness** — archival (PDF/A), accessibility (PDF/UA), print (PDF/X),
   e-invoice attachments, encryption, signing.
5. **Determinism** — pinned engine, fixed metadata, input-derived identity.
6. **Security** — untrusted HTML and URLs rendered without leaking files or
   internal networks.
7. **Operability** — speed, batch, page budgets, hosted and self-hosted modes.
8. **Debuggability** — findings that name the page and the rule, visual
   regression, and a proof record instead of an opaque "PDF failed".

Colophon does not claim to top every axis today. It claims to **make the
guarantees explicit and measurable**, and to own the growing set of axes that
high-stakes document teams actually need.

## The landscape, in one table

Based on each project's own documentation checked on **2026-12-26**; sources
and detailed notes are in [COMPETITORS.md](COMPETITORS.md).

| Approach | Wins | Ceiling |
|---|---|---|
| Chromium / Playwright / Puppeteer | Modern web fidelity; `@page` margin boxes and `page`/`pages` counters since Chrome 131 | Chrome's own write-up lists `string-set`, cross-references and footnotes as future possibilities; no conformance pipeline; determinism and proof are DIY |
| Prince 17 | Deep CSS Paged Media, footnotes, cross-references, print, forms, encryption, attachments; PDF 2.0 profile + PDF/A-4/4f marked done Dec 2026; fragmented grid, cascade layers, ES6 JS | Proprietary; not a browser engine; PDF/UA-2 and accessible MathML still under investigation on its Dec 2026 roadmap; public output docs lag the roadmap |
| PDFreactor | Own document engine, deep paged layout, print/CMYK/bleed/marks, signatures, forms, Inspector, cloud/on-prem | Own engine, not Chromium; public feature list highlights PDF/A up to 3u and PDF/UA-1 (newer material lists UA-2 / PDF/A-4 combos — verify manual); commercial |
| WeasyPrint 70 | Open-source paged media, broad CSS Paged Media/GCPM, CLI lists PDF/A-4 variants, PDF/UA-2, PDF/X variants | Docs say generated PDF/A and PDF/UA are **not guaranteed valid**; not a browser engine (no JS execution; flex/grid partial; `writing-mode` unsupported) |
| Wrapper APIs (Gotenberg, hosted services) | Convenience, scale, operations | Inherit engine ceilings; rarely return a proof/receipt contract or source-linked findings |
| **Colophon 0.10.0** | Browser-grade engine + two layout engines + profiles + verification + deterministic receipts + separate proof sheets + capture bundle/replay + validator-gated PDF 2.0 profiles (PDF/A-4/4f/4e, PDF/UA-2) + print (PDF/X-4/X-6) and e-invoice (Factur-X on PDF/A-3b) profiles + page-layout inspector/trace + debug tools | Paged-media typesetting is thinner than the document engines; fine-grained CMYK conversion beyond exact spot-color mapping, forms, signatures, and encryption are roadmap/not shipped; PDF 2.0, print, and e-invoice claims rely on their preflight/validator gates |

## The concept: a print compiler

```text
URL / HTML / template + data
        │
        ▼
  Capture & clean template      strip runtime print CSS, keep the screen design
        │
        ▼
  Layout engine                 section (one semantic block per sheet) or flow
        │
        ▼
  Verify + measure              page counts, probes, fill, overflow, output bytes
        │
        ▼
  Standards tail + finishing    deterministic metadata, PDF/UA-1, PDF/A-2b,
        │                       PDF/A-4/4f/4e, PDF/UA-2 (validator-gated),
        │                       watermark, minify, split
        ▼
  PDF + receipt + proof sheet   the artifact and the record of how it was made
```

The idea is deliberately concrete. Colophon never asks a user to learn a new
layout language. It uses standard HTML and CSS, with semantic sectioning where
a document has natural page units and flowing layout where the content is prose.
It does not hide what it measures: a warning names a rule, a page, and a source
where possible.

## Three promises

1. **It looks right.** Semantic sheet layout keeps designed pages whole; flow
   layout lets prose fill sheets without shrinking type. The source's own print
   CSS is stripped before printing, so a hostile `@page` rule cannot fragment
   an AI-generated deck.
2. **It is right.** Verification checks what can be checked: page invariants,
   blank pages, clipping, overflow, probes, page budgets, and the finished
   bytes. Standards claims are attached only when the measured path supports
   them, with the known residue documented.
3. **You can prove it.** `--receipt` writes a deterministic JSON record with
   hashes, checks, warnings, and engine identity. `--proof` writes a one-page
   PDF proof sheet beside the artifact, without changing the artifact.

## Who it is for

**Primary users (shipped today):**

- Developers producing invoices, reports, contracts, proposals, briefs, and
  statements from HTML, in CI, on servers, or locally.
- Teams generating single-file HTML decks and documents with an AI assistant
  that inject sensitive runtime print CSS.
- Platform teams that need SSRF-safe, file-safe conversion of untrusted HTML.
- Teams maintaining document output like software: `colophon test` gives
  pixel-golden regression, `colophon lint` explains layout findings, and
  `--receipt` gives CI a stable contract.

**The roadmap serves next:**

- Regulated teams needing PDF/A-4/4f/4e or PDF/UA-2 output (validator-gated)
  now, print (PDF/X-4/X-6) and e-invoice (Factur-X/ZUGFeRD) profiles next.
  See [ROADMAP.md](ROADMAP.md).
- Publishers needing richer paged-media typesetting (footnotes, running
  strings, indexes) beyond what Chromium's print pipeline offers.
- Mail operations needing page-budget fitting strategies and variable-data
  batches.

## The wedge

The sharpest current wedge is not "convert HTML to PDF" — that is crowded. It
is:

> **Give high-stakes HTML documents a verified PDF outcome, with a receipt.**

The shipped profile paths (`accessible`, `archive`, and the validator-gated
`archive4` and `accessible2`), the bounded page-budget fit plan, the page-layout
inspector with trace export, and the receipt/proof pair are the first concrete
expressions of that wedge. The Paged Media Acid Test (implemented in the 0.10.0
line; verification pending in [PROGRESS.md](PROGRESS.md)) turns those claims
into a public, repeatable scorecard with honest gaps. The next milestone is
print and e-invoice profiles.

## Relationship to Tympan

Tympan was the first implementation: a deterministic, secure HTML-to-PDF
converter that defeated runtime print CSS and put one semantic section on each
page. It found a real niche — AI-generated single-file HTML — and proved the
hard parts: closed-loop shrink-to-fit, deterministic metadata, an SSRF/file
gate, preview, lint, golden regression, and a warm-browser batch pipeline.

Colophon keeps those engines and instruments. It changes the framing and the
surface:

- **From** a converter with flags **to** a print compiler with contracts,
  verification, and proof.
- **From** a single product name in every string **to** one brand module and a
  compatibility layer (`src/brand.js`, legacy CLI aliases, legacy env vars).
- **From** docs that grow beside the code **to** a checked documentation system.

See [MIGRATION.md](MIGRATION.md) for the exact rename map and compatibility
window.

## Non-goals (current)

- Building a new browser layout engine from scratch. Colophon uses Chromium via
  an exact-pinned Playwright engine and owns the pipeline around it.
- A general-purpose PDF editor, office-suite converter, OCR system, or design
  tool.
- Running conversion inside a browser tab or on a phone. Colophon is a Node
  program driving a headless engine; its UI and preview surfaces are served
  locally or remotely.
- AI in the render path. Optional AI help belongs in authoring and diagnosis,
  not in deterministic rendering.
- Silent automatic fixes that change a legal or financial document without a
  visible diff and a re-render.

## How we know we are succeeding

- The **Paged Media Acid Test**'s public, pinned-environment scorecards — with
  honest known gaps and skip reasons — become the benchmark buyers cite.
- A receipt is trusted in CI and audit because every claim in it maps to a
  measured check, a named validator, or an explicitly marked unverified item.
- Teams stop manually checking every PDF page and start reviewing diffs.
- A user can move from `tympan` to `colophon` without breaking their scripts
  during the migration window.

See [CONCEPTS.md](CONCEPTS.md) for the operational model and
[ROADMAP.md](ROADMAP.md) for the sequence.
