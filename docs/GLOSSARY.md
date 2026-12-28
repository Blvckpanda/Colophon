# Glossary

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

**Master** — the primary output PDF.

**Page budget** — `--max-pages N` / `maxPages`: a verification contract that
fails when the finished PDF exceeds N pages. Assertion only in 0.10.0; fit
plans are planned.

**Prelude / hero** — content before the first detected section, printed as a
cover/prelude page.

**Preset** — document furniture bundle (`deck`, `report`, `book`, `invoice`,
`contract`). Presets do not make standards claims.

**Print compiler** — Colophon's framing: capture → lay out → finish → verify →
attest, with a declared target profile.

**Producer** — PDF Info/XMP field naming the generating software:
`colophon <version>`.

**Profile** — a contract bundle (`web`, `document`, `accessible`, `archive`)
that selects layout/standards flags. Composes with presets.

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

**Standards tail** — the flow-only passes that add tagged metadata or PDF/A-2b
identification to a finished print.

**Tagged PDF** — PDF with a logical structure tree and marked content for
accessibility and reuse. Colophon's tagged tail is PDF/UA-1-shaped and measured
with known engine residue.

**Template (in code)** — `src/template.js` builds the clean printing document.
This is unrelated to a planned "document template" product feature.

**Tympan** — the project's former name through 0.9.x. Still accepted as a
legacy command alias and in `TYMPAN_*` environment fallbacks.

**Warm browser** — one Chromium launch reused across a batch of conversions via
`options.browser`.

**XMP** — Extensible Metadata Platform, the RDF/XML metadata packet in a PDF.
Standards tails write deterministic XMP with fixed dates and producer.

**PDF/A** — ISO archival PDF family. Shipped shape: PDF/A-2b (flow-only).
PDF/A-4/4f/4e are planned.

**PDF/UA** — ISO accessible PDF standard. Shipped shape: tagged output with
the PDF/UA-1 identifier and measured residue. PDF/UA-2 is planned.

**PDF/X** — ISO print-exchange family. Planned (PDF/X-4/X-6).

**Factur-X / ZUGFeRD** — hybrid e-invoice combining a PDF with embedded XML.
Planned.
