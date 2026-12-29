# Glossary

**Associated File / AF** — a file attached to a PDF catalog or structure element
with an `AFRelationship` and an embedded-file stream; PDF/A-4f and PDF/UA-2
constrain these. The PDF 2.0 pack embeds `--attach` files and source `<math>`
MathML as Associated Files.

**Artifact** — the final PDF (or a derived file such as a proof sheet). The
master PDF is the primary artifact; email variants, split parts, receipts, and
proof sheets are side artifacts.

**Blind exchange** — an interchange workflow where the receiver can process a
PDF (for example PDF/X) without extra technical coordination. PDF/X is designed
for this; it is planned, not shipped.

**Capture bundle (shipped, 0.10.0 line)** — a self-contained JSON archive of a
convert's post-script source snapshot, captured HTTP(S) responses, effective
options, content hash, engine pins, and expected PDF/receipt identity.
`colophon replay` renders it offline in the pinned runtime and verifies the
result against the expectations. See [BUNDLE.md](BUNDLE.md).

**Clean template** — the source's screen composition rebuilt without runtime
print CSS or application runtime, used as the printing document.

**Content hash / contentHash** — 16-hex-character digest of the source plus
output-affecting options, written into the PDF keyword and the receipt.

**Contract profile** — see **Profile**.

**Deterministic tail** — the finalization steps that fix timestamps, `/ID`,
keyword, producer, and metadata order so repeated runs yield identical bytes
under the pinned runtime.

**Deck / section layout** — the engine that prints one detected semantic
section per page and shrinks to preserve the one-page invariant. The flag value
`deck` is retained; current results call the layout `"section"`.

**Flow layout** — the engine that prints the whole body once and lets Chromium
paginate. Pages fill by flowing.

**Footer band** — a trailing block (for example a centered footer or
`<footer>`) merged into the last section instead of becoming its own page.

**Golden test** — `colophon test`: rasterizes each page into a small RGB grid
fingerprint and compares with recorded baselines; `--diff` writes side-by-side
images.

**Keep-together** — a block with `break-inside: avoid` that should not split
across pages. In flow mode Chromium does not expose its page mapping, so
Colophon reports `keepTogether.measured: false` rather than claiming it was
checked.

**Layout engine** — section or flow; the strategy that turns the clean
document into pages. `--layout auto` measures first and picks one.

**Layout trace** — the exported JSON record of the page-layout inspector
(`schema: colophon-layout-trace`): geometry, boxes, pages with break decisions
and overlays, source-to-page mapping, reading order, and linked findings. A
diagnostic artifact, not a render receipt; see `colophon preview --trace` and
`GET /trace`.

**Master** — the primary output PDF.

**Page inspector** — the visual page model in `colophon preview` and the local
UI: page and margin boxes, break decisions, source-to-page mapping, overflow
and clipping overlays, a predicted tag / reading-order view, and findings
linked to source DOM nodes.

**FENote** — a PDF 2.0 note-related structure element type used for
notes/asides/footnotes in the PDF 2.0 namespace; the PDF/UA-2 tail normalises
Chromium note tags to `/FENote` with deterministic IDs.

**Fit plan** — the bounded page-budget strategy recorded in `result.fitPlan`
(and the receipt): ordered attempts across a readable shrink ladder (floor
0.9), reflow into flow layout, and an optional alternate template/slot; plus
the chosen strategy/scale and per-section overflow reasons.

**Page budget** — `--max-pages N` / `maxPages`: a page-count contract. Colophon
tries the bounded fit plan first and fails verification only when the finished
PDF still exceeds N pages; see **Fit plan**.

**Prelude / hero** — content before the first detected section, printed as a
cover/prelude page.

**Preset** — document furniture bundle (`deck`, `report`, `book`, `invoice`,
`contract`). Presets do not make standards claims.

**Print compiler** — Colophon's framing: capture → lay out → finish → verify →
attest, with a declared target profile.

**Producer** — PDF Info/XMP field naming the generating software:
`colophon <version>`.

**Profile** — a contract bundle (`web`, `document`, `accessible`, `archive`,
`archive4`, `archive4e`, `accessible2`, `print`, `einvoice`) that selects
layout/standards flags. Composes with presets.

**Proof sheet** — a separate one-page PDF generated from a render receipt. It
never alters the master.

**Receipt / render receipt** — deterministic JSON record of a conversion:
product/engine identity, hashes, checks, warnings, profile, standards tails,
quality, and deterministic timestamp.

**Receipt id** — `rcpt_` plus 24 hex characters derived from schema version,
input/output hashes, page count, layout, and status.

**Render gate / request gate** — the Playwright routing layer that blocks
non-top-level `file://` and private/metadata network targets by default.

**SSRF** — Server-Side Request Forgery: tricking a server-side renderer into
fetching internal or metadata endpoints. Colophon's gate blocks private,
loopback, link-local, and metadata address ranges by default.

**Shrink-to-fit** — the closed loop in section layout: print, count pages, and
reduce scale only as much as needed until a section fits on one sheet.

**Standards tail** — the flow-only passes that add tagged metadata, PDF/A-2b
identification, or the PDF 2.0 pack (PDF/A-4/4f/4e, PDF/UA-2) to a finished
print. The PDF 2.0 tail also writes the PDF 2.0 header, structure namespace,
notes, Associated Files, and structure destinations, and invokes the validator
gate.

**Structure destination / SD** — a `/SD` entry pointing a link, outline item, or
OpenAction at a target structure element; required for accessible internal
navigation in PDF/UA-2.

**Tagged PDF** — PDF with a logical structure tree and marked content for
accessibility and reuse. Colophon's tagged tail is PDF/UA-1-shaped; the PDF/UA-2
path adds the PDF 2.0 structure namespace, notes, Associated Files, structure
destinations, and requires a passing validator gate.

**Validator gate** — the fail-closed PDF 2.0 check that runs an external
veraPDF-compatible CLI per requested claim (`4`, `4f`, `ua2`) and records the
validator name, version, counts, and exact findings in the receipt; a missing,
malformed, or non-compliant result fails verification.

**Template (in code)** — `src/template.js` builds the clean printing document.
This is unrelated to a planned "document template" product feature.

**Tympan** — the project's former name through 0.9.x. Still accepted as a
legacy command alias and in `TYMPAN_*` environment fallbacks.

**Warm browser** — one Chromium launch reused across a batch of conversions via
`options.browser`.

**XMP** — Extensible Metadata Platform, the RDF/XML metadata packet in a PDF.
Standards tails write deterministic XMP with fixed dates and producer.

**PDF/A** — ISO archival PDF family. Shipped shapes: PDF/A-2b (flow-only,
measured), PDF/A-4/4f/4e (flow-only, PDF 2.0, validator-gated fail-closed),
and PDF/A-3b as the archival path of the Factur-X `einvoice` profile. PDF/A-4e
adds engineering content (3D U3D/PRC streams, permitted 3D/RichMedia/Projection
annotations) and requires pdfaid:conformance `E` with engineering-file
Associated Files carrying `AFRelationship`.

**PDF/UA** — ISO accessible PDF standard. Shipped shapes: tagged output with the
PDF/UA-1 identifier and measured residue, and PDF/UA-2 (flow-only, PDF 2.0,
validator-gated fail-closed).

**PDF/X** — ISO print-exchange family. Shipped for PDF/X-4 and PDF/X-6
through the `print` profile, with built-in structural preflight, bleed/trim/crop
boxes, GTS_PDFX output intent, and optional external validator gate.

**Factur-X / ZUGFeRD** — hybrid e-invoice combining a PDF with embedded XML.
Shipped through the `einvoice` profile on the PDF/A-3b archival path, gated by
veraPDF `3b` and Mustangproject.

**Paged Media Acid Test** — Colophon's public, versioned test corpus and
`colophon acid` runner covering modern CSS, paged media, international text,
standards, security, and scale. It publishes per-engine/profile scorecards with
a pinned environment and exact pass/fail/skip reasons. See [ACID.md](ACID.md).

**Acid scorecard** — the JSON/Markdown result of an Acid Test run
(`schema: colophon-acid-scorecard`), including the pinned environment, corpus
version/hash, engine/profile summaries, and every run's status and reason.

**Known gap (Acid Test)** — a corpus check marked as a documented
Chromium/Colophon limitation. It still reports `fail` on the scorecard; the
default exit code ignores known-gap failures while `--strict` promotes them.
