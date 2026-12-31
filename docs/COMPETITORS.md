# Competitor landscape (researched 2026-12-26)

This document records what major alternatives actually offer according to
their own documentation as checked on **2026-12-26**, and what that means for
Colophon. Competitor products change; verify the linked sources before using
this page in a sales or compliance claim.

## Sources checked

- Chrome for Developers — “Add content to the margins of web pages when printed
  using CSS” (published 2024-10-30):
  <https://developer.chrome.com/blog/print-margins>
- Prince — features, Prince 17 release notes (Sep 2026), Prince Output
  documentation, and public roadmap (last updated 2026-12-03):
  <https://www.princexml.com/>, <https://www.princexml.com/releases/17/>,
  <https://www.princexml.com/doc/prince-output/>,
  <https://www.princexml.com/roadmap/>
- PDFreactor — home page, features page, PDF/A page, PDF/UA page (checked
  2026-12-26): <https://www.pdfreactor.com/>,
  <https://www.pdfreactor.com/pdfreactor-features/>,
  <https://www.pdfreactor.com/pdfa/>
- WeasyPrint 70.0 — API reference / supported features (checked 2026-12-26):
  <https://doc.courtbouillon.org/weasyprint/stable/api_reference.html>
- npm — trusted publishing, access tokens, staged publishing, `npm trust`
  (checked 2026-12-26): see [RELEASING.md](RELEASING.md)

## What each alternative is good at

| Product | Engine | Verified strengths (per its own docs) | Notable limits / not claimed |
|---|---|---|---|
| **Chromium / Playwright** | Browser engine | Best modern web fidelity; Chrome 131 (Oct 2024) added `@page` margin boxes and `page`/`pages` counters. Full JS/CSS/canvas/SVG. | Chrome's own article lists `string-set` running strings, `target-counter` cross-references, and footnotes as **future possibilities** with open Chromium bugs. No determinism, conformance, receipt, or security-gate pipeline out of the box. |
| **Prince 17** (Sep 2026) | Proprietary engine | Deep paged media: headers/footers, footnotes, cross-references, duplex, tables/columns/floats; fragmented CSS grid, cascade layers, nested CSS, `@property`, `@counter-style` (17); JS ES6 classes; Markdown; PDF forms, encryption, attachments, annotations, tag-type controls; PDF/X-4p in 17. Roadmap marks **PDF 2.0 profile and PDF/A-4 / PDF/A-4f support done 2026-12-02**. Also advertises a capture/replay debugging system and structured logs. | Not Chromium: modern CSS arrives feature by feature (container queries still roadmap). PDF/UA-2 + accessible MathML are still **“investigate”** items on the Dec 2026 roadmap. Its public “Prince Output” page still lists profiles only up to PDF 1.7-era PDF/A-3 and PDF/UA-1 (older than the roadmap). Commercial license. |
| **PDFreactor** | Own engine (“no browser inside”) | Very broad document output: PDF/A-1a…3u, PDF/UA-1, PDF/X; signatures and encryption; footnotes, page floats, cross-references, TOC, columns, hyphenation, shrink-to-fit, exceeding-content warnings; CMYK, bleed, printer marks; SVG/MathML (MathJax); forms; cloud + on-prem; interactive **Inspector** showing DOM/pages/boxes like browser devtools. | Public site highlights PDF/A up to 3u and PDF/UA-1; third-party/recent handbook material mentions PDF/UA-2 and `PDFA4_PDFUA2` conformance modes, so verify the exact current conformance enum in its manual for a specific claim. Own engine, not Chromium; commercial. |
| **WeasyPrint 70.0** | Own CSS layout engine (Python/Pango) | Open source; very broad CSS Paged Media/GCPM: margin boxes, named pages, running elements, footnotes, cross-references, leaders, `target-counter`/`target-text`, PDF forms, attachments. CLI lists PDF variants: `pdf/a-1b`, `pdf/a-2b`, `pdf/a-3b`, `pdf/a-2u`, `pdf/a-3u`, `pdf/a-4u`, `pdf/a-1a`, `pdf/a-2a`, `pdf/a-3a`, `pdf/a-4e`, `pdf/a-4f`, `pdf/ua-1`, `pdf/ua-2`, `pdf/x-1a`, `pdf/x-3`, `pdf/x-4`, `pdf/x-5g`. | Docs explicitly state generated PDF/A and PDF/UA documents **“are not guaranteed to be valid”**; users must check the rules. Not a browser engine: docs list `writing-mode` unsupported, simple multi-column only, flex “not deeply tested,” grid with a long unsupported list, no mention of page JavaScript execution. No receipts/proofs/determinism contract/SSRF gate documented in the same scope. |
| **Gotenberg 9.x** | Chromium + PDF engines (self-hosted API) | Free open-source self-hosted API with `/forms/pdf/validate` and `/forms/pdf/remediate` covering PDF/A-1a..4f/4e, PDF/UA-1/2, and Factur-X (checked `gotenberg.dev`, 2026-12-31). | Documents standards validation/remediation; does not advertise HTML-vs-PDF text-completeness checks or deterministic render receipts. |
| **Colophon 0.10.1** | Chromium via exact-pinned Playwright + pipeline | Modern web fidelity; HTML-vs-PDF content-completeness verification (fails loudly listing missing words); semantic-children coverage fallback; two layout engines (designed sheets with closed-loop shrink; flowing prose); print-CSS defeat; deterministic metadata; default file/SSRF gate; verification, lint + a11y audit, byte audit, golden regression, preview; page-layout inspector with linked findings and trace export; render receipts + separate proof sheets; capture bundle & replay; measured PDF/UA-1-shaped tagged and PDF/A-2b output; PDF 2.0 output path with validator-gated fail-closed PDF/A-4/4f/4e and PDF/UA-2 profiles (combined claim allowed only when both validations pass) and recorded findings in receipts; print PDF/X-4/X-6 (preflight, bleed/marks, output intent, spot colors, optional external validator) and Factur-X/ZUGFeRD e-invoice on PDF/A-3b (embedded CII XML, veraPDF 3b + Mustangproject gates). | Paged-media features are thinner than Prince/PDFreactor/WeasyPrint: no native footnotes/running strings/cross-references; static flow footer only; PDF 1.7 tagged/PDF/A are flow-only and cannot combine at the pinned validator; spot-color mapping covers exact RGB colors rather than full CMYK color management; no forms/signatures/encryption; younger project, no hosted paid tier. |

## Where Colophon is genuinely ahead or different

1. **Browser-grade rendering + a proof layer.** The Chromium-based tools give
   web fidelity without a conformance/proof pipeline; the document engines give
   paged-media features without Chromium. Colophon connects Chromium fidelity
   to verification, receipts, and replay.
2. **Deterministic receipts and proof sheets.** In the sources reviewed, no
   competitor publishes a deterministic, content-hashed receipt paired with a
   separate proof-sheet artifact. Prince has a capture/replay *debugging*
   system; Colophon's bundle is an archival replay contract with expected PDF
   hash + receipt id and an engine-pin gate.
3. **Secure defaults for untrusted HTML.** Block non-top-level `file://` and
   private/metadata targets by default, count/report blocks, and make the HTTP
   service own network policy. PDFreactor markets strong cloud protections too,
   so this is a differentiator in defaults, not a unique claim.
4. **Debugging instruments in the box.** `lint`, `--a11y`, `bytes`, `test`
   with page fingerprints/diff images, preview, and receipts together; PDFreactor
   has an Inspector, but the combination with CLI/CI gates is distinctive.

## Where Colophon is behind (do not claim otherwise)

1. **Paged-media typesetting.** Prince, PDFreactor, and WeasyPrint have
   footnotes, running headers/strings, cross-references, advanced columns, and
   mature print breaking. Colophon currently relies on Chromium fragmentation,
   static running footers, a generated TOC, and outline mapping.
2. **Standards coverage.** Colophon ships PDF/UA-1-shaped tagged and PDF/A-2b
   output, plus a validator-gated fail-closed PDF 2.0 pack (PDF/A-4/4f/4e,
   PDF/UA-2, and a combined claim only when both validations pass). WeasyPrint
   lists PDF/UA-2 and PDF/A-4 variants (with a validity caveat); PDFreactor
   documents PDF/UA-2 / PDF/A-4 combinations in current material; Prince marked
   PDF 2.0 profile and PDF/A-4/4f done in Dec 2026. Colophon's print and
   e-invoice profiles add PDF/X-4/X-6 and Factur-X, but its print control is
   narrower than mature vendor color pipelines.
3. **Print production, forms, signatures, encryption, attachments.** PDFreactor
   and Prince are far ahead on full color management, forms, and signatures;
   Colophon now has PDF/X print tails, bleed/marks, exact spot-color mapping,
   and e-invoice attachments, but not full CMYK conversion or forms.
4. **Maturity and ecosystem.** Decades-old vendors, hosted APIs, SDKs, case
   studies, support organizations.

## What this means for strategy

- **Compete on the proof and fidelity layer first:** verified browser-faithful
  PDFs, deterministic receipts, capture/replay, fail-closed security, and
  debugging that names a page and a rule. This is the wedge that is real today.
- **Do not market standards as a lead.** The PDF 2.0 pack's differentiator is
  **validator-gated, fail-closed evidence recorded in the receipt**, not merely
  having a `pdf/ua-2` switch (WeasyPrint already has variants; PDFreactor/Prince
  are close or already there).
- **Capture bundle vs Prince capture/replay:** Prince's capture/replay is a
  support/debug feature; Colophon's is a portable archival bundle with hash and
  engine-pin verification. Keep that distinction clear and honest.
- **Acid Test matters:** a public, reproducible scorecard is how a younger
  project earns trust against incumbents; it must publish failures, not only
  wins. The Paged Media Acid Test now implements this with a versioned corpus,
  pinned environment, per-engine/profile scorecards, and honest known-gap and
  skip reasons; see [ACID.md](ACID.md).
- **Roadmap order remains right:** bundle/replay (done in this line) → page
  budget fitting (done in this line) → validator-gated PDF 2.0 profiles (done
  in this line) → layout inspector (done in this line) → Acid Test (implemented
  in this line; verification pending) → print/e-invoice profiles.

See [VISION.md](VISION.md) for positioning, [STANDARDS.md](STANDARDS.md) for
Colophon's measured claims, and [ROADMAP.md](ROADMAP.md) for the sequence.
