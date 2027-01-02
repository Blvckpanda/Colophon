#!/usr/bin/env node
/**
 * colophon — HTML→PDF converter for AI-generated documents.
 * One semantic section per page, runtime print-CSS defeated, self-verifying.
 *
 * Thin wrapper only: flags are parsed in src/argv.js, patterns expand in
 * src/glob.js, batching and warm-browser reuse live in src/pipeline.js, and
 * `colophon test` is src/golden.js. Nothing here does pipeline work.
 */
import { describeAssets } from '../src/completeness.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { convert, convertMany, resolveGeometry, resolveOutputs, buildBatchJsonReport } from '../src/index.js';
import { parseArgv } from '../src/argv.js';
import { formatQualityLine } from '../src/metrics.js';
import { expandInputs, isUrlInput } from '../src/glob.js';
import { applyPreset, PRESET_NAMES } from '../src/presets.js';
import { profileDefaults, PROFILE_NAMES } from '../src/profiles.js';
import { env } from '../src/brand.js';
import { normalizePdf2Options } from '../src/pdf2.js';
import { normalizePrintOptions } from '../src/print.js';
import { normalizeEinvoiceOptions } from '../src/einvoice.js';
import { loadInvoiceData, buildCrossIndustryInvoiceXml } from '../src/invoice.js';

const USAGE = `Usage: colophon <input...> [options]
       colophon bundle <input> [options]
       colophon replay <bundle> [options]
       colophon acid [options]
       colophon doctor [--json]
       colophon serve [--host <addr>] [--port <n>]
       colophon preview <input> [--port <n>] [--trace <file>]
       colophon lint <input...> [--strict] [--json] [--a11y]
       colophon bytes <input...> [--json]
       colophon test <input...> [--update] [--golden <dir>] [--json]
       colophon batch <template> --data <file> [options]
       colophon invoice <data.json|data.html> [options]
       colophon verify-receipt <receipt.json> --pdf <file>

Inputs are file paths, http(s) URLs, quoted glob patterns ("docs/*.html",
"docs/**/*.html"), or "-" to read the document from stdin. Several inputs
convert through ONE warm browser, each to <input>.pdf unless -o names a
directory. A pattern matching nothing is an error, never a silent skip.

Options:
  -o, --out <path>     Output path. A directory when there are several inputs
                       or the path ends in a separator (created if missing);
                       "-" writes the PDF to stdout (single input, no --json)
  --email              Also emit an image-downscaled -email.pdf variant
  --selector <css>     Explicit CSS selector for sections
  --format <fmt>       Page format: a4 (default) or letter
  --orientation <o>    Page orientation: portrait (default) or landscape
  --margin <spec>      Margins in inches: N or T,R,B,L (default 0.4,0.5,0.4,0.5)
  --content-width <px> Lay the document out at this width. Capped at the
                       printable column (sheet minus side margins), which is
                       what keeps pages from being silently scaled down
  --background <css>   Page background color (default: the source's own)
  --teaser <n>         Only convert the first N sections
  --flow              Print the whole body once and let Chromium paginate it
                       (the right mode for prose: pages fill and nothing is
                       shrunk). Section mode stays the default
  --page-numbers      With --flow: "n / total" in the bottom margin
  --layout <mode>     deck (default), flow (alias of --flow), or auto: measure
                       every section first and pick flow only when one section
                       per page would waste sheets or start shrinking
  --fill <which>      With --flow: balanced (default), tight (bounded
                       micro-scale ladder, reported), or loose (keep-together
                       wins, gaps accepted)
  --toc                Generate a Contents page with per-section sheet numbers
  --page-footer <t>   With --flow: running footer in the bottom margin; supports
                       {page}, {pages}, and {title} placeholders
  --page-header <t>   With --flow: running header in the top margin; supports
                       {page}, {pages}, and {title} placeholders
  --skip-first-page-header
                       With --flow --page-header: omit the header on page 1
  --tagged            With --flow: tagged (accessible) PDF — the engine's
                       structure tag tree plus the pipeline's own tail:
                       /Lang, title shown in the reader's window, and a
                       deterministic XMP packet carrying the PDF/UA-1
                       identifier. Deck mode refuses: its pages are merged
                       from one print per section, so no shared tag tree
  --pdfa              With --flow: PDF/A-2b-shaped output — the pdfaid:part/
                       conformance XMP identification plus a GTS_PDFA1
                       OutputIntent bound to the embedded 456-byte sRGB
                       profile (CC0, assets/icc/): no new dependency. What
                       a validator accepts is measured and recorded in
                       SPEC §6, not asserted
                       (a preset may resolve it from the document title)
  --pdfa4             With --flow: PDF 2.0 path + PDF/A-4 claim (PDF/A-4f when
                       attachments are supplied). Validator-gated fail-closed:
                       veraPDF flavour 4/4f must pass or verification fails
  --pdfa4f            With --flow: claim PDF/A-4f explicitly (embedded files)
  --pdfa4e            With --flow: claim PDF/A-4e engineering conformance
                       (pdfaid:conformance E, engineering-file Associated Files
                       with AFRelationship). Validator-gated fail-closed:
                       veraPDF flavour 4e must pass or verification fails
  --tagged2           With --flow: PDF 2.0 tagged path + PDF/UA-2 claim
                       (Document root namespace, FENote, Associated Files,
                       structure destinations, MathML where present).
                       Validator-gated fail-closed: veraPDF flavour ua2 must pass
  --attach <file>     With --pdfa4/--pdfa4f/--pdfa4e or --tagged2: embed a file
                       as an Associated File (repeatable; PDF/A-4 becomes 4f
                       unless 4e is claimed, where CLI engineering files use
                       /AFRelationship /Source)
  --validator <path>  veraPDF-compatible validator CLI for
                       --pdfa4/--pdfa4f/--pdfa4e/--tagged2 and einvoice
                       (default: COLOPHON_VERAPDF or verapdf on PATH)
  --print             With --flow: PDF/X print output (same as --profile print):
                       GTS_PDFX output intent, bleed/trim/crop marks, preflight
  --pdfx <X-4|X-6>    With --flow print output: PDF/X standard (default X-4;
                       X-6 writes a %PDF-2.0 header)
  --bleed <inches>    With --flow print output: bleed per side in inches
                       (default 0.125; 0 to 2)
  --crop-marks        Draw crop marks outside the bleed area (print default)
  --no-crop-marks     Omit crop marks (bleed/trim boxes and output intent remain)
  --icc-profile <f>   With --flow print output: custom ICC output profile file
                       (default: the vendored sRGB profile)
  --impose <spec>     With --flow print output: impose trim-size pages on press
                       sheets. COLSxROWS grid (e.g. 2x2, sides 1..4, row-major
                       from top-left) or "booklet" for saddle-stitch spreads
                       (page count must be a multiple of 4)
  --gutter <inches>   With --impose: gutter between placed trim pages in inches
                       (default 0.125; 0 to 2)
  --spot-color <spec> Map an exact RGB color to a PDF Separation spot color:
                       Name:c,m,y,k:#rrggbb (repeatable; CMYK channels 0..1
                       or 0..100; exact RGB operators in page content are
                       rewritten to the spot color)
  --einvoice          With --flow: Factur-X/ZUGFeRD e-invoice on the PDF/A-3b
                       archival path (same as --profile einvoice); requires
                       --einvoice-xml or --invoice-data. Validator-gated
                       fail-closed: veraPDF
                       flavour 3b and Mustangproject Factur-X validation must
                       both pass
  --einvoice-xml <f>  With --flow: CII CrossIndustryInvoice XML file embedded
                       as factur-x.xml (AFRelationship Alternative). The
                       conformance level is inferred from its guideline URN
  --invoice-data <f>  With --flow einvoice output: structured invoice data
                       (.json or .html with data attributes/table) used to
                       author the embedded CII CrossIndustryInvoice XML at the
                       MINIMUM or EN 16931 level; cannot combine with
                       --einvoice-xml
  --einvoice-conformance <level>
                       Override the inferred Factur-X conformance level:
                       MINIMUM | BASIC WL | BASIC | EN 16931 | EXTENDED |
                       XRECHNUNG (generated invoice data supports MINIMUM and
                       EN 16931)
  --facturx-validator <path>
                       Factur-X validator CLI for einvoice (default:
                       COLOPHON_MUSTANG or mustang on PATH; .jar runs with
                       java -jar, .mjs/.js runs with node)
  --pdfx-validator <path>
                       Optional external PDF/X validator for print output,
                       invoked as <cmd> --validate <file> --standard
                       <PDF/X-4|PDF/X-6>; exit 0 = pass (default:
                       COLOPHON_PDFX_VALIDATOR; built-in preflight always runs)
  --preset <name>     deck | report | book | invoice | contract: a documented
                       bundle of defaults; explicit flags always win
  --profile <name>    web (default) | document | accessible | archive |
                       archive4 | archive4e | accessible2 | print | einvoice:
                       a contract about the PDF.
                       document = flow + page numbers; accessible = flow +
                       tagged (PDF/UA-1); archive = flow + PDF/A-2b;
                       archive4 = flow + PDF/A-4/4f (validator-gated);
                       archive4e = flow + PDF/A-4e engineering (validator-gated);
                       accessible2 = flow + PDF/UA-2 (validator-gated);
                       print = flow + PDF/X-4 print output (preflight, bleed,
                       marks, output intent); einvoice = flow + Factur-X
                       PDF/A-3b (validator-gated). Combines with --preset;
                       explicit flags win
  --max-pages <n>     Page budget: fit a bounded plan (readable shrink ladder
                       down to 90%, reflow to flow, optional alternate
                       template) and fail verification only if the finished
                       PDF still exceeds N pages. Requires verification
  --fit-template <f>  With --max-pages: alternate HTML template file used as a
                       last-resort fit strategy. It must contain the slot
                       marker exactly once (default "<!-- colophon-slot -->")
  --fit-slot <text>   With --fit-template: the slot marker text to replace
                       (default "<!-- colophon-slot -->")
  --receipt <path>    Write a deterministic render receipt (JSON) for the
                       conversion: hashes, checks, warnings, engine version.
                       With several inputs, path must be a directory
  --proof              Write a one-page proof-sheet PDF beside each output
                       (<out>-proof.pdf), summarising the receipt. Separate
                       from the artifact so page budgets and conformance stay
                       untouched
  --bundle-out <path>  With 'colophon bundle': where to write the capture
                       bundle JSON (default: <name>.colophon.json beside a
                       local input; URL/stdin inputs use the current dir,
                       stdin.colophon.json). The PDF still follows -o /
                       the usual output rules
  --allow-engine-mismatch
                       With 'colophon replay': render even when the runtime
                       differs from the bundle's pin, and report the mismatch
                       instead of refusing. Output is marked ok:false
  --outline            Add PDF bookmarks (one per section; section mode at
                       print time, flow mode mapped from the text layer)
  --minify             Shrink the file without touching the document:
                       packs dictionaries into object streams, replaces the
                       xref with one compressed /Type /XRef stream and
                       defeats any unfiltered stream. Numbers, pages,
                       content and text are preserved; encrypted or
                       incrementally-updated PDFs are refused. Measure it
                       with 'colophon bytes'.
  --watermark <t>      Stamp text across every page (e.g. DRAFT): centred,
                       45-degree, grey 15% bold text sized from the page
                       itself. Semantics, not plumbing: stamping both
                       artifacts, a failure aborts the conversion.
  --split              Write the finished document as one artifact per
                       sheet, beside the master: <out>-p01.pdf, -p02, ...
                       The master stays whole; parts carry the document's
                       own info fields and the deterministic metadata tail.
  --title <t>          PDF metadata title (default: source <title>)
  --author <a>         PDF metadata author
  --subject <s>        PDF metadata subject
  --creator <c>        PDF metadata creator (application)
  --wait-for <css>     Wait for this selector before printing (charts, JS-mounted sections)
  --wait-timeout <ms>  Timeout for --wait-for (default 10000)
  --page-timeout <ms>  Give up on a page that has not settled (default 120000, 0 = never)
  --json               Machine-readable report on stdout (progress stays on stderr)
  --offline            Block every network request (fonts, images, CDNs)
  --allow-net <host>   Permit requests to this host (repeatable; wins over the blocklist)
  --probe <text>       Text that must appear on the LAST page (verification)
  --content-threshold <n>
                       Minimum share (0..1) of source letters and digits
                       required in the PDF (default 1)
  --no-content-check   Skip the HTML-vs-PDF text completeness check
  --allow-missing-assets
                       Report a missing local stylesheet or image without failing
  --show-hidden        Also print hidden sections and print-hidden elements
  --no-verify          Skip the verification pass
  --quiet              Suppress per-section progress lines
  -h, --help           Show this help

colophon bundle (capture a self-contained replay bundle):
  Converts one input (file, URL, or stdin) exactly as the normal command does,
  writes its PDF, and writes a .colophon.json bundle containing the captured
  post-load DOM snapshot, inlined local images, every allowed http(s) response
  (status, sanitized headers, base64 body), effective options, content hash,
  engine pin and expected PDF hash / receipt id. Use -o for the PDF and
  --bundle-out for the bundle JSON. --receipt / --proof work too.

colophon replay (reproduce a bundle offline):
  Loads a .colophon.json bundle, validates its integrity hash and engine pin
  (Colophon version, Playwright pin, Chromium version), writes the snapshot to
  a temp file, serves captured responses only (misses fail closed as "not in
  bundle"), and verifies the produced PDF bytes, page count and receipt id
  against the bundle. Default output: <bundle>.pdf; use -o to choose a path.
  --receipt and --proof write fresh side artifacts for the replayed PDF.
  --json emits the normal report plus the bundle verification summary.

colophon serve (HTTP API - the first slice of a hosted tier):
  Converts for a client that is not this machine. Requires API keys:
  COLOPHON_KEYS="key:tenant,key2:tenant2" (a request without a valid key is
  401; a tenant never sees another tenant's job). Sends html or a URL - never
  a server file path - and the network policy is the SERVER's, so a client
  cannot ask for allowNet or offline. Jobs are queued, run by a small worker
  pool, retained for 15 minutes and then deleted with their PDFs.
  GET /healthz  GET /v1/me  POST /v1/jobs  GET /v1/jobs/:id  GET /v1/jobs/:id/pdf
  --port <n>           Port to listen on (default 8080; 0 picks a free one)
  --host <addr>        Address to bind (default 127.0.0.1; env COLOPHON_SERVE_HOST;
                       containers usually pass --host 0.0.0.0)
  --concurrency <n>    Jobs in flight (default 2, env COLOPHON_SERVE_CONCURRENCY)
  --offline            Block every outbound request for every job
  --state-dir <dir>    Opt-in durable state (env COLOPHON_SERVE_STATE_DIR): keys
                       hashed at rest, a job journal re-queued on restart,
                       and per-tenant metering that survives the process
  --validator <path>   Server-configured veraPDF-compatible verdict CLI for
                       PDF/A-4/4f/4e, PDF/UA-2, and e-invoice jobs (clients
                       cannot supply validator paths)
  --facturx-validator <path>
                       Server-configured Mustangproject Factur-X CLI for
                       e-invoice jobs
  --pdfx-validator <path>
                       Server-configured optional PDF/X validator CLI for
                       print jobs
  colophon serve keys add <key:tenant> | list | revoke <key|hash-prefix>
                       Manage the durable key store (needs --state-dir)

colophon preview (see where the cut will fall, before converting):
  Measures the document the way the printer does - its own clean template, its
  own waits - and serves a local page showing one paper-sized sheet per
  detected section: the section's own rendering, the text area drawn to scale,
  the shrink factor, how full the sheet will be and which rules the page trips.
  Save the file and it re-measures. It binds to 127.0.0.1 only.
  --port <n>           Port to listen on (default 4319; 0 picks a free one)
  --trace <file>       Write the page-layout inspector trace (JSON) for the
                       current measurement; refreshed whenever the file changes
                       and downloadable from the preview page too

  Convert options (--selector, --format, --orientation, --margin, --background,
  --content-width, --teaser, --wait-for, --offline, --allow-net,
  --target-fill) apply here too,
  so the preview matches the conversion you are about to run.

colophon lint (diagnostics - why does this PDF look wrong?):
  Converts with the same flags and rules over the measurements: per-page fill,
  stranded headings, pages scaled to fit, images that never loaded, blocked
  requests, the source's own print CSS, fixed-position and viewport-sized
  blocks. It never rasterizes and never guesses, and a sparse page is a
  warning, not a failure (covers and full-bleed figures are meant to be
  sparse); errors, a lost image or no pages at all, fail the run.
  --layout changes which page rules run: flow output (pages measured from the
  PDF text layer) is judged by its own rule set — flow-near-empty, a sheet
  below the 10% flow floor that a break decision stranded, and
  flow-stranded-heading, a heading left alone when its body flowed to
  the next sheet — instead of the per-page fill and heading checks above,
  which only fit pages a section owns entirely.
  --a11y               Run the accessibility rules on the source: missing
  lang, images with no alt, unnamed form controls, text under the WCAG
  1.4.3 contrast floor, torn heading outlines, headerless tables, link
  text that names nothing (warnings and notes; --strict promotes them)
  --strict             Treat warnings and notes as failures too
  --target-fill <f>    Fill below this fraction is flagged (default 0.7; 0 disables)
  -o, --out <dir>      Keep the generated PDFs here for review
  --json               Machine-readable findings on stdout

colophon bytes (where the size is — why does this PDF weigh what it weighs?):
  Converts with the same flags and audits the PRODUCED PDF's bytes: images
  vs embedded font programs vs content streams (the paint list) vs forms
  versus metadata versus structure (xref, dicts, trailer). No judging, no
  decompressing — the share and the largest objects are named so an
  optimization call (SPEC Phase 2's size item) is a measurement, not a
  guess. Convert options apply (--preset, --flow, --format, ...).
  --json               Machine-readable audits on stdout

colophon test (pixel-golden regression — did the pages still look the same?):
  --golden <dir>       Baseline directory (default .colophon/golden)
  --update             Record/refresh baselines instead of comparing
  --diff               Write a side-by-side PNG for every differing page
                       (baseline | current | differing cells), under
                       <golden>/diff/<input>/pNNN.png, and say which parts of
                       the sheet changed
  --tolerance <frac>   Share of differing cells allowed (default 0.02)
  -o, --out <dir>      Keep the generated PDFs in this directory for review
  --json               Machine-readable report on stdout

colophon batch (variable-data batch - one template + CSV/JSON -> one PDF per record):
  Renders <template> once per record from a data file and writes
  <template>-<NNN>.pdf per record into the output directory. Placeholders are
  {{field}} in the template; every value is HTML-escaped. The data file is
  either CSV (first row is the header, quoted fields/newlines supported) or
  JSON (an array of flat objects with string/number/boolean/null values).
  Template placeholders must exist on every record. Every conversion option
  (--profile, --flow, --max-pages, --fit-template, --preset, --offline, ...)
  applies independently to each record, so page-budget fitting works per
  record. At most 500 records per run; malformed data, missing placeholders or
  too many records fail loudly before a browser launches.
  --data <file>        CSV or JSON data file (required; .csv or .json)
  -o, --out <dir>      Output directory (default: <template>-records beside
                       the template; created if missing)
  --receipt <dir>      Write <pdf>.receipt.json for each record in <dir>
  --proof              Write a proof sheet beside each record PDF
  --json               Machine-readable summary (including per-record receipts)
                       on stdout
  --quiet              Suppress per-record progress lines

colophon invoice (author Factur-X CII XML from structured invoice data):
  Reads a JSON or HTML invoice data file and writes a CII
  CrossIndustryInvoice XML document at the MINIMUM or EN 16931 profile level.
  JSON carries invoice/seller/buyer/lines plus optional totals/taxes assertions
  and conformance; HTML uses data-invoice attributes and a table carrying
  data-invoice-lines. Required seller, buyer, line, tax and total fields are
  validated with clear errors before any XML is written.
  --einvoice-conformance <level>
                       MINIMUM | EN 16931 (overrides the data's conformance)
  -o, --out <file.xml> Write the XML to a file instead of stdout
  --quiet              Suppress the written-file message on stderr

colophon verify-receipt (verify a receipt against a PDF offline):
  Recomputes the PDF SHA-256 and byte count and the receipt id, and checks the
  schema version, status, standards claim fields, and standards validation
  record. Exits 0 when every check matches; 1 on a mismatch or malformed
  receipt; 2 on bad invocation or a missing file.
  --pdf <file>         PDF file the receipt describes (required)

colophon acid (Paged Media Acid Test - public versioned corpus + scorecards):
  Runs the public, versioned Acid Test corpus through one warm browser, grouped
  by layout engine (section, flow) and profile (web, document, accessible,
  archive, archive4, accessible2, print, einvoice). Each scorecard records the
  pinned environment and exact pass/fail/skip reasons. Known gaps fail honestly
  and are marked; only unexpected failures make the default exit code non-zero.
  Corpus categories: modern-css, paged-media, international, standards,
  security, scale.
  --list               List corpus cases and exit (no browser needed)
  --emit <dir>         Write the public corpus (HTML files + manifest.json) and exit
  --case <ids>         Run only these case ids (comma-separated)
  --category <names>   Run only these categories (comma-separated)
  --engine <names>     Run only these engines: section, flow
  --profile <names>    Run only these profiles: web, document, accessible,
                       archive, archive4, accessible2, print, einvoice
  --limit <n>          Run only the first N selected runs
  --validator <path>   veraPDF-compatible validator for archive4/accessible2/
                       einvoice (default: COLOPHON_VERAPDF or verapdf on PATH)
  --facturx-validator <path>
                       Mustangproject/Factur-X validator for einvoice (default:
                       COLOPHON_MUSTANG or mustang on PATH)
  --pdfx-validator <path>
                       Optional external PDF/X validator for print cases
  -o, --out <dir>      Keep converted PDFs in this directory for inspection
  --scorecard-dir <d>  Write scorecard.json and SCORECARD.md into a directory
  --markdown <file>    Write the Markdown scorecard to a file
  --strict             Make known-gap failures fail the exit code too
  --json               Machine-readable scorecard JSON on stdout
  --quiet              Suppress per-run progress lines`;

const SPEC = {
  valued: [
    '-o',
    '--out',
    '--selector',
    '--format',
    '--orientation',
    '--margin',
    '--content-width',
    '--background',
    '--teaser',
    '--title',
    '--author',
    '--subject',
    '--creator',
    '--probe',
    '--content-threshold',
    '--wait-for',
    '--wait-timeout',
    '--page-timeout',
    '--golden',
    '--tolerance',
    '--target-fill',
    '--host',
    '--port',
    '--trace',
    '--concurrency',
    '--state-dir',
    '--layout',
    '--fill',    '--page-footer',    '--page-header',
    '--preset',
    '--profile',
    '--max-pages',
    '--fit-template',
    '--fit-slot',
    '--validator',
    '--pdfx',
    '--bleed',
    '--icc-profile',
    '--impose',
    '--gutter',
    '--spot-color',
    '--pdf',
    '--einvoice-xml',
    '--invoice-data',
    '--einvoice-conformance',
    '--facturx-validator',
    '--pdfx-validator',
    '--receipt',
    '--bundle-out',
    '--watermark',
    '--data',
    '--case',
    '--category',
    '--engine',
    '--markdown',
    '--scorecard-dir',
    '--emit',
    '--limit',
  ],
  repeatable: ['--allow-net', '--attach', '--spot-color'],
  // (boolean list is below; --toc joins it)
  boolean: [
    '--email',
    '--outline',
    '--json',
    '--offline',
    '--no-content-check',
    '--allow-missing-assets',
    '--show-hidden',
    '--no-verify',
    '--quiet',
    '--update',
    '--diff',
    '--strict',
    '--flow',
    '--proof',
    '--allow-engine-mismatch',
    '--page-numbers',    '--toc',
    '--skip-first-page-header',
    '--page-header-skip-first',
    '--no-first-page-header',
    '--skip-first-page',
    '--a11y',
    '--minify',
    '--split',
    '--tagged',
    '--pdfa',
    '--pdfa4',
    '--pdfa4f',
    '--pdfa4e',
    '--tagged2',
    '--print',
    '--crop-marks',
    '--no-crop-marks',
    '--einvoice',
    '--list',
    '-h',
    '--help',
  ],
};

/** Bad invocation (exit 2), with the usage text. */
function usageError(msg) {
  console.error(`colophon: ${msg}\n\n${USAGE}`);
  process.exit(2);
}

/** Conversion or verification failure (exit 1) — the command was well-formed. */
function fail(msg) {
  console.error(`colophon: ${msg}`);
  process.exit(1);
}

const args = parseArgv(process.argv.slice(2), SPEC);
if (args.has('-h') || args.has('--help')) {
  console.log(USAGE);
  process.exit(0);
}
if (args.errors.length) usageError(args.errors.join('\n  '));

/** Scratch files/dirs this run created; removed however the process ends. */
const scratch = [];
process.on('exit', () => {
  for (const f of scratch) {
    try {
      fs.rmSync(f, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
});

function parseMargin(spec) {
  const parts = String(spec).split(',').map((s) => parseFloat(s.trim()));
  if (parts.length === 1 && Number.isFinite(parts[0])) {
    const all = parts[0];
    return { top: all, right: all, bottom: all, left: all };
  }
  if (parts.length === 4 && parts.every(Number.isFinite)) {
    const [top, right, bottom, left] = parts;
    return { top, right, bottom, left };
  }
  return null;
}

const receiptArg = args.value('--receipt');
const proofWanted = args.has('--proof');

/** Proof sheets sit beside their artifact and never alter it. */
function proofPathFor(master) {
  return /\.pdf$/i.test(master) ? master.replace(/\.pdf$/i, '-proof.pdf') : `${master}-proof.pdf`;
}

/** Display label for receipts/reports: no absolute local paths. */
function displayLabel(input) {
  if (input === '-') return '-';
  if (/^https?:\/\//i.test(String(input))) return String(input);
  const cwd = process.cwd();
  const rel = path.relative(cwd, String(input));
  if (rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) {
    return rel.split(path.sep).join('/');
  }
  return path.basename(String(input));
}

/**
 * Write the optional render receipt and/or proof sheet for one finished
 * conversion. Artifacts are written even when verification failed: a failed
 * receipt is exactly the record a developer needs.
 */
async function writeSideArtifacts(result, label, receiptPath) {
  if (!receiptPath && !proofWanted) return;
  const { writeReceipt, writeProofSheet } = await import('../src/receipt.js');
  let receipt = null;
  if (receiptPath) receipt = writeReceipt(result, { input: label }, receiptPath).receipt;
  if (proofWanted) await writeProofSheet(result, { input: label }, proofPathFor(result.master), receipt);
}

/** Assemble convert() options from the parsed flags (validating early). */
function convertOptions() {
  const opts = {
    email: args.has('--email'),
    selector: args.value('--selector'),
    background: args.value('--background'),
    offline: args.has('--offline'),
    allowNet: args.list('--allow-net').length ? args.list('--allow-net') : undefined,
    subject: args.value('--subject'),
    creator: args.value('--creator'),
    title: args.value('--title'),
    author: args.value('--author'),
    probe: args.value('--probe'),
    waitFor: args.value('--wait-for'),
    outline: args.has('--outline'),
    verify: !args.has('--no-verify'),
    flow: args.has('--flow'),
    pageNumbers: args.has('--page-numbers'),
    toc: args.has('--toc'),
    // lint's accessibility half: gathered on the load visit when on.
    auditA11y: args.has('--a11y'),    // The size pass (SPEC Phase 2): same document, smaller file.
    minify: args.has('--minify'),    // Stamping (SPEC Phase 2): semantics the document must carry.
    watermark: args.value('--watermark'),
    // Splitting (SPEC Phase 2): the master, as one artifact per sheet.
    split: args.has('--split'),
    // Standards output (SPEC Phase 2): the engine's tag tree plus the
    // deterministic self-description (Lang, PDF/UA-1 XMP), and — opt-in —
    // the PDF/A-2 tail (OutputIntent + pdfaid XMP) on the finished print.
    // Flow-only.
    tagged: args.has('--tagged'),
    pdfa: args.has('--pdfa'),
    pdfa4: args.has('--pdfa4') || args.has('--pdfa4f') || args.has('--pdfa4e'),
    pdfa4Conformance: args.has('--pdfa4e') ? '4e' : args.has('--pdfa4f') ? '4f' : undefined,
    tagged2: args.has('--tagged2'),
    print: args.has('--print'),
    pdfx: args.value('--pdfx'),
    bleed: args.has('--bleed') ? args.value('--bleed') : undefined,
    cropMarks: args.has('--crop-marks') ? true : args.has('--no-crop-marks') ? false : undefined,
    impose: args.value('--impose'),
    gutter: args.value('--gutter'),
    spotColors: args.list('--spot-color').length ? args.list('--spot-color') : undefined,
    einvoice: args.has('--einvoice'),
    einvoiceXml: undefined,
    einvoiceConformance: args.value('--einvoice-conformance'),
    facturxValidatorPath: args.value('--facturx-validator') || undefined,
    pdfxValidatorPath: args.value('--pdfx-validator') || undefined,
    validatorPath: args.value('--validator') || undefined,
  };
  // A preset sets documented defaults; explicit flags always win over them.
  // Applied FIRST so later reads of opts read the folded values.
  if (args.has('--preset')) {
    const name = args.value('--preset');
    if (!PRESET_NAMES.includes(name)) {
      usageError(`--preset must be one of ${PRESET_NAMES.join('|')}, got: ${name}`);
    }
    const folded = applyPreset(name, opts);
    opts.flow = folded.flow;
    opts.pageNumbers = folded.pageNumbers;
    opts.toc = folded.toc;
    opts.footerFromTitle = folded.footerFromTitle;
    opts.margins = folded.margins;
  }
  // A profile is a contract, not furniture; it layers over the preset and
  // under explicit flags. Only the flags the profile actually asks for are
  // set here, and only when the user did not name them.
  if (args.has('--profile')) {
    const name = args.value('--profile').toLowerCase();
    if (!PROFILE_NAMES.includes(name)) {
      usageError(`--profile must be one of ${PROFILE_NAMES.join('|')}, got: ${args.value('--profile')}`);
    }
    const defaults = profileDefaults(name);
    if (defaults.flow && args.has('--layout') && args.value('--layout').toLowerCase() === 'auto') {
      usageError(`--profile ${name} requires flow layout; it cannot combine with --layout auto (pass --flow, or drop --layout auto)`);
    }
    if (defaults.flow && !args.has('--flow') && !args.has('--layout')) opts.flow = true;
    if (defaults.pageNumbers && !args.has('--page-numbers')) opts.pageNumbers = true;
    if (defaults.tagged && !args.has('--tagged')) opts.tagged = true;
    if (defaults.pdfa && !args.has('--pdfa')) opts.pdfa = true;
    if (defaults.pdfa4 && !args.has('--pdfa4') && !args.has('--pdfa4f') && !args.has('--pdfa4e')) opts.pdfa4 = true;
    if (defaults.pdfa4Conformance && !args.has('--pdfa4f') && !args.has('--pdfa4e')) {
      opts.pdfa4Conformance = defaults.pdfa4Conformance;
    }
    if (defaults.tagged2 && !args.has('--tagged2')) opts.tagged2 = true;
    if (defaults.print && !args.has('--print')) opts.print = true;
    if (defaults.pdfx && !args.has('--pdfx')) opts.pdfx = defaults.pdfx;
    if (defaults.bleed != null && !args.has('--bleed')) opts.bleed = defaults.bleed;
    if (
      defaults.cropMarks != null &&
      !args.has('--crop-marks') &&
      !args.has('--no-crop-marks')
    ) {
      opts.cropMarks = defaults.cropMarks;
    }
    if (defaults.einvoice && !args.has('--einvoice') && !args.has('--einvoice-xml')) {
      opts.einvoice = true;
    }
    opts.profile = name;
  }
  if (args.has('--crop-marks') && args.has('--no-crop-marks')) {
    usageError('--crop-marks and --no-crop-marks contradict each other');
  }
  if (args.has('--pdfa4e') && args.has('--pdfa4f')) {
    usageError('--pdfa4e and --pdfa4f cannot combine: pick one PDF/A-4 conformance (4e or 4f)');
  }
  if (args.has('--icc-profile')) {
    const p = args.value('--icc-profile');
    if (!String(p || '').trim()) usageError('--icc-profile expects a file path');
    if (!fs.existsSync(p) || !fs.statSync(p).isFile()) usageError(`--icc-profile not found: ${p}`);
    opts.iccProfile = fs.readFileSync(p).toString('base64');
    opts.iccProfileName = path.basename(p);
  }
  if (args.has('--einvoice-xml')) {
    const p = args.value('--einvoice-xml');
    if (!String(p || '').trim()) usageError('--einvoice-xml expects a file path');
    if (!fs.existsSync(p) || !fs.statSync(p).isFile()) usageError(`--einvoice-xml not found: ${p}`);
    if (fs.statSync(p).size > 16 * 1024 * 1024) {
      usageError(`--einvoice-xml exceeds ${16 * 1024 * 1024} bytes: ${p}`);
    }
    opts.einvoiceXml = fs.readFileSync(p, 'utf8');
    opts.einvoice = true;
  }
  if (args.has('--invoice-data')) {
    if (args.has('--einvoice-xml')) {
      usageError('--invoice-data and --einvoice-xml cannot combine: provide structured invoice data or XML, not both');
    }
    const p = args.value('--invoice-data');
    if (!String(p || '').trim()) usageError('--invoice-data expects a JSON or HTML file path');
    if (!fs.existsSync(p) || !fs.statSync(p).isFile()) usageError(`--invoice-data not found: ${p}`);
    try {
      const data = loadInvoiceData(p, {
        conformance: args.value('--einvoice-conformance') ?? undefined,
      });
      opts.einvoiceXml = buildCrossIndustryInvoiceXml(data);
      opts.einvoice = true;
    } catch (e) {
      usageError(e && e.message ? e.message : String(e));
    }
  }
  if (
    args.has('--pdfx') ||
    args.has('--bleed') ||
    args.has('--icc-profile') ||
    args.has('--spot-color') ||
    args.has('--crop-marks') ||
    args.has('--no-crop-marks') ||
    args.has('--impose') ||
    args.has('--gutter')
  ) {
    opts.print = true;
  }
  // Validate the print/einvoice contracts early: option errors and conflicting
  // claims must be usage errors (exit 2) before any browser work.
  try {
    normalizePrintOptions(opts);
    normalizeEinvoiceOptions(opts);
  } catch (e) {
    usageError(e && e.message ? e.message : String(e));
  }
  if (args.has('--max-pages')) {
    const n = Number(args.value('--max-pages'));
    if (!Number.isInteger(n) || n < 1) {
      usageError(`--max-pages expects a positive integer, got: ${args.value('--max-pages')}`);
    }
    if (args.has('--no-verify')) {
      usageError('--max-pages requires verification; remove --no-verify');
    }
    opts.maxPages = n;
  }
  if (args.has('--fit-slot') && !args.has('--fit-template')) {
    usageError('--fit-slot requires --fit-template');
  }
  if (args.has('--fit-template')) {
    if (!args.has('--max-pages')) usageError('--fit-template requires --max-pages');
    const templatePath = args.value('--fit-template');
    if (!fs.existsSync(templatePath) || !fs.statSync(templatePath).isFile()) {
      usageError(`--fit-template not found: ${templatePath}`);
    }
    const fit = { alternateTemplate: fs.readFileSync(templatePath, 'utf8') };
    if (args.has('--fit-slot')) fit.slot = args.value('--fit-slot');
    opts.fit = fit;
  }
  if (args.has('--layout')) {
    const layout = args.value('--layout').toLowerCase();
    if (!['deck', 'flow', 'auto'].includes(layout)) {
      usageError(`--layout must be deck, flow or auto, got: ${layout}`);
    }
    opts.layout = layout;
    // Explicit --layout beats both --flow and a preset's flow decision.
    if (layout === 'flow') opts.flow = true;
    if (layout === 'deck') opts.flow = false; // deck runs the section engine, always
    if (layout === 'auto' && opts.flow) {
      usageError('--flow and --layout auto contradict each other; pass just one');
    }
  }
  if (opts.flow && (opts.layout === 'auto')) {
    usageError('--flow and --layout auto contradict each other; pass just one');
  }
  if (opts.tagged && !opts.flow) {
    usageError(
      '--tagged applies to --flow only: deck mode merges one print per section, so the pages cannot share one structure tree (pass --flow, or --layout flow)'
    );
  }
  if ((opts.print || args.has('--pdfx') || args.has('--bleed') || args.has('--icc-profile') || args.has('--spot-color')) && !opts.flow) {
    usageError(
      '--print / PDF/X / --impose flags apply to --flow only: the print tail and page boxes land on the finished single print (pass --flow, or --layout flow)'
    );
  }
  if ((opts.einvoice || args.has('--einvoice-xml')) && !opts.flow) {
    usageError(
      '--einvoice applies to --flow only: the archival tail and embedded XML land on the finished single print (pass --flow, or --layout flow)'
    );
  }
  if (opts.pdfa && !opts.flow) {
    usageError(
      '--pdfa applies to --flow only: the OutputIntent and PDF/A XMP identification land on the finished single print (pass --flow, or --layout flow)'
    );
  }
  if (opts.pdfa && opts.tagged) {
    usageError(
      '--pdfa and --tagged cannot combine: one XMP packet cannot carry the attested PDF/A identification and the PDF/UA-1 identifier at the validator build this pipeline is measured against (see SPEC §6); pick one claim'
    );
  }
  const pdfa4Flag =
    opts.pdfa4Conformance === '4e' ? '--pdfa4e' : opts.pdfa4Conformance === '4f' ? '--pdfa4f' : '--pdfa4';
  if (opts.pdfa4 && !opts.flow) {
    usageError(
      `${pdfa4Flag} applies to --flow only: the PDF 2.0 structure and standards tail land on the finished single print (pass --flow, or --layout flow)`
    );
  }
  if (opts.tagged2 && !opts.flow) {
    usageError(
      '--tagged2 applies to --flow only: the PDF 2.0 structure and standards tail land on the finished single print (pass --flow, or --layout flow)'
    );
  }
  if (opts.pdfa && opts.pdfa4) {
    usageError(
      opts.pdfa4Conformance === '4e'
        ? '--pdfa and --pdfa4e cannot combine: pick one archival claim (PDF/A-2b or PDF/A-4e)'
        : '--pdfa and --pdfa4 cannot combine: pick one archival claim (PDF/A-2b or PDF/A-4)'
    );
  }
  if (opts.tagged && opts.tagged2) {
    usageError('--tagged and --tagged2 cannot combine: pick one accessibility claim (PDF/UA-1 or PDF/UA-2)');
  }
  if (opts.pdfa4 && opts.tagged) {
    usageError(
      opts.pdfa4Conformance === '4e'
        ? '--pdfa4e cannot combine with --tagged (PDF/UA-1): use --tagged2 for the PDF 2.0 accessibility claim'
        : '--pdfa4 cannot combine with --tagged (PDF/UA-1): use --tagged2 for the PDF 2.0 accessibility claim'
    );
  }
  if (opts.pdfa && opts.tagged2) {
    usageError('--pdfa (PDF/A-2b) cannot combine with --tagged2 (PDF/UA-2): use --pdfa4/--pdfa4e with --tagged2');
  }
  const attachPaths = args.list('--attach');
  if (attachPaths.length && !opts.pdfa4 && !opts.tagged2) {
    usageError('--attach requires --pdfa4 or --tagged2 (or profile archive4 / archive4e / accessible2)');
  }
  if (attachPaths.length) {
    const MIME_BY_EXT = {
      '.xml': 'application/xml',
      '.json': 'application/json',
      '.pdf': 'application/pdf',
      '.csv': 'text/csv',
      '.txt': 'text/plain',
      '.html': 'text/html',
      '.htm': 'text/html',
      '.mml': 'application/mathml+xml',
      '.u3d': 'model/u3d',
      '.prc': 'application/vnd.prc',
      '.step': 'model/step',
      '.stp': 'model/step',
      '.ifc': 'application/x-step',
      '.glb': 'model/gltf-binary',
      '.gltf': 'model/gltf+json',
    };
    const engineeringRelationship = opts.pdfa4Conformance === '4e' ? 'Source' : 'Unspecified';
    opts.attachments = attachPaths.map((p) => {
      if (!fs.existsSync(p) || !fs.statSync(p).isFile()) usageError(`--attach not found: ${p}`);
      const ext = path.extname(p).toLowerCase();
      return {
        name: path.basename(p),
        data: fs.readFileSync(p).toString('base64'),
        encoding: 'base64',
        mimeType: MIME_BY_EXT[ext] || 'application/octet-stream',
        afRelationship: engineeringRelationship,
      };
    });
  }
  if (opts.pdfa4 || opts.tagged2 || (opts.attachments && opts.attachments.length)) {
    try {
      const pdf2 = normalizePdf2Options(opts);
      opts.pdfa4 = pdf2.pdfa4;
      opts.pdfa4Conformance = pdf2.pdfa4Conformance;
      opts.tagged2 = pdf2.tagged2;
      opts.attachments = pdf2.attachments;
    } catch (e) {
      usageError(e && e.message ? e.message : String(e));
    }
  }
  if (args.has('--fill')) {
    const fill = args.value('--fill').toLowerCase();
    if (!['balanced', 'tight', 'loose'].includes(fill)) {
      usageError(`--fill must be balanced, tight or loose, got: ${fill}`);
    }
    opts.fill = fill;
  }
  if (opts.fill && opts.fill !== 'balanced' && !opts.flow) {
    usageError(`--fill ${opts.fill} applies to --flow only (section mode never flows)`);
  }
  if (args.has('--page-footer')) {
    const footer = args.value('--page-footer');
    if (!String(footer || '').trim()) usageError('--page-footer expects a non-empty string');
    opts.pageFooter = footer;
  }
  if ((opts.pageFooter || opts.footerFromTitle) && !opts.flow) {
    usageError('--page-footer (and a preset running footer) applies to --flow only');
  }
  if (args.has('--page-header')) {
    const header = args.value('--page-header');
    if (!String(header || '').trim()) usageError('--page-header expects a non-empty string');
    opts.pageHeader = header;
  }
  if (
    args.has('--skip-first-page-header') ||
    args.has('--page-header-skip-first') ||
    args.has('--no-first-page-header') ||
    args.has('--skip-first-page')
  ) {
    opts.pageHeaderSkipFirst = true;
  }
  if (opts.pageHeaderSkipFirst && !opts.pageHeader) {
    usageError('--skip-first-page-header requires --page-header');
  }
  if ((opts.pageHeader || opts.pageHeaderSkipFirst) && !opts.flow) {
    usageError('--page-header applies to --flow only: running headers are printed in the top margin of the single flow print (pass --flow, or --layout flow)');
  }
  if (opts.pageNumbers && !opts.flow) {
    usageError('--page-numbers applies to --flow only (section mode numbers pages itself)');
  }
  if (opts.flow && opts.email) {
    usageError('--email is section-mode only: pass --flow without --email');
  }
  if (args.has('--format')) {
    const format = args.value('--format').toLowerCase();
    if (format !== 'a4' && format !== 'letter') usageError(`--format must be a4 or letter, got: ${format}`);
    opts.format = format;
  }
  if (args.has('--orientation')) {
    const orientation = args.value('--orientation').toLowerCase();
    if (orientation !== 'landscape' && orientation !== 'portrait') {
      usageError(`--orientation must be landscape or portrait, got: ${orientation}`);
    }
    opts.orientation = orientation;
  }
  if (args.has('--margin')) {
    opts.margins = parseMargin(args.value('--margin'));
    if (!opts.margins) usageError(`--margin expects N or T,R,B,L in inches, got: ${args.value('--margin')}`);
  }
  if (args.has('--content-width')) {
    const n = Number(args.value('--content-width'));
    // A floor, not a ceiling: the printable column is the ceiling, and it is
    // derived from the paper and margins (see resolveGeometry).
    if (!Number.isInteger(n) || n < 320) {
      usageError(`--content-width expects an integer of at least 320 (px), got: ${args.value('--content-width')}`);
    }
    opts.contentWidth = n;
  }
  // 0 is a real value, not a missing one: it turns the fill rules off, which
  // is what a deliberately sparse deck (full-bleed pages) needs.
  const targetFill = (() => {
    if (!args.has('--target-fill')) return undefined;
    const n = Number(args.value('--target-fill'));
    if (!Number.isFinite(n) || n < 0 || n > 1) {
      usageError(
        `--target-fill expects a fraction from 0 to 1 (0 disables the fill rule), got: ${args.value('--target-fill')}`
      );
    }
    return n;
  })();
  opts.targetFill = targetFill;
  if (args.has('--teaser')) {
    const n = Number(args.value('--teaser'));
    if (!Number.isInteger(n) || n < 1) usageError(`--teaser expects a positive integer, got: ${args.value('--teaser')}`);
    opts.teaser = n;
  }
  if (args.has('--wait-timeout')) {
    const n = Number(args.value('--wait-timeout'));
    if (!Number.isInteger(n) || n < 0) {
      usageError(`--wait-timeout expects a non-negative integer (ms), got: ${args.value('--wait-timeout')}`);
    }
    opts.waitTimeout = n;
  }
  if (args.has('--page-timeout')) {
    const n = Number(args.value('--page-timeout'));
    if (!Number.isInteger(n) || n < 0) {
      usageError(`--page-timeout expects a non-negative integer (ms), got: ${args.value('--page-timeout')}`);
    }
    opts.pageTimeout = n;
  }
  if (args.has('--no-content-check')) opts.contentCheck = false;
  if (args.has('--allow-missing-assets')) opts.allowMissingAssets = true;
  if (args.has('--show-hidden')) opts.showHidden = true;
  if (args.has('--content-threshold')) {
    const n = Number(args.value('--content-threshold'));
    if (!Number.isFinite(n) || n < 0 || n > 1) {
      usageError(`--content-threshold expects a number from 0 to 1, got: ${args.value('--content-threshold')}`);
    }
    opts.contentThreshold = n;
  }
  if (!args.has('--quiet') && !args.has('--json')) {
    opts.onProgress = (event, data) => {
      if (event === 'batch-input') console.error(`colophon: [${data.index}/${data.total}] ${data.input}`);
      else if (event === 'detected') console.error(`colophon: ${data.sections.length} section(s) via ${data.strategy}`);
      else if (event === 'section') console.error(`colophon: section ${data.index}/${data.total} (${data.id})`);
      else if (event === 'pass-done') {
        console.error(
          data.layout === 'flow'
            ? `colophon: compiled ${data.pages ?? data.sections} page(s)`
            : `colophon: merged ${data.sections} page(s)`
        );
      }
    };
  }
  return opts;
}

/** Why a run failed verification, one phrase per cause. */
function describeFailure(result) {
  const v = result.verification || {};
  return [
    v.blankPages?.length ? `blank page(s): ${v.blankPages.join(', ')}` : null,
    v.clippedPages?.length ? `clipped page(s): ${v.clippedPages.join(', ')}` : null,
    v.overflowPx > 0 ? `content ${v.overflowPx}px wider than the column` : null,
    v.probeOk === false ? 'probe text not found on the last page' : null,
    ...(v.assets && !v.assets.ok ? describeAssets(v.assets) : []),
    v.content && v.content.ok === false
      ? `missing text: ${(Math.floor(v.content.ratio * 1000) / 10).toFixed(1)}% found (${Math.round(v.content.threshold * 1000) / 10}% required)` +
        (v.content.missingWords?.length ? ` — missing: ${v.content.missingWords.slice(0, 10).map((w) => JSON.stringify(w)).join(', ')}` : '')
      : null,
    v.pageBudget && v.pageBudget.ok === false
      ? `page budget exceeded: ${v.pageBudget.pages} page(s), ${v.pageBudget.max} allowed` +
        (result.fitPlan && result.fitPlan.chosen
          ? ` (fit plan: strategy ${result.fitPlan.chosen.strategy}, scale ${result.fitPlan.chosen.scale})`
          : '')
      : null,
    result.standardsValidation && result.standardsValidation.ok === false
      ? `standards validation failed: ${result.standardsValidation.error || 'see receipt'}`
      : null,
  ].filter(Boolean);
}

/**
 * Write to stdout and wait for the flush. `process.exit()` discards a piped
 * write that has not drained yet, which would truncate a large --json report
 * (or a PDF) mid-stream.
 */
async function writeStdout(text) {
  await new Promise((resolve) => process.stdout.write(text, resolve));
}

/** Read the whole of stdin (a piped document). */
async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/**
 * Turn positional arguments into a validated input list.
 *
 * `-` becomes a scratch file in the CURRENT directory (not the temp dir) so
 * the piped document's relative references — images, stylesheets, fonts —
 * resolve the way they would for a file in the shell's directory.
 * @returns {Promise<{inputs: string[], stdinPath: string|null}>}
 */
async function resolveInputs(raw) {
  if (raw.length === 0) usageError('no input given');
  let stdinPath = null;
  const positionals = [];
  for (const arg of raw) {
    if (arg === '-') {
      if (stdinPath) usageError("stdin ('-') was given more than once");
      stdinPath = path.join(process.cwd(), `.colophon-stdin-${process.pid}.html`);
      fs.writeFileSync(stdinPath, await readStdin());
      scratch.push(stdinPath);
      positionals.push(stdinPath);
    } else {
      positionals.push(arg);
    }
  }
  const { inputs, unmatched } = expandInputs(positionals, { cwd: process.cwd() });
  if (unmatched.length) usageError(`no files match: ${unmatched.join(', ')}`);
  for (const input of inputs) {
    if (/^https?:\/\//i.test(input)) continue; // fetched by the pipeline
    if (isUrlInput(input)) {
      // A URL-shaped argument must never be looked up on disk, and `file://`
      // is not a supported scheme — say so instead of reporting a missing file.
      usageError(`unsupported URL scheme: ${input} (http and https are supported; pass a path for local files)`);
    }
    if (!fs.existsSync(input)) usageError(`input not found: ${input}`);
    if (!fs.statSync(input).isFile()) usageError(`input is not a file: ${input}`);
  }
  return { inputs, stdinPath };
}

/**
 * Where each input's PDF goes, given the -o value and the input count.
 *
 * `-o` is a directory when the path ends in a separator (created if needed —
 * that is what `-o dist/` means and it must work on a clean checkout) or when
 * it already is one; otherwise it is a file, which several inputs cannot share.
 */
function outputPlan({ inputs, stdinPath }) {
  const out = args.value('--out') ?? args.value('-o');
  const given = out !== undefined && out !== '-';
  const resolved = given ? path.resolve(out) : null;
  const isDir = given && (fs.existsSync(resolved) ? fs.statSync(resolved).isDirectory() : /[\\/]$/.test(out));
  // The default is explicit (rather than left to convert()) so stdin lands on
  // `stdin.pdf` instead of on a name borrowed from the scratch file the user
  // never typed.
  const defaultPdf = (input) =>
    input === stdinPath ? path.resolve(process.cwd(), 'stdin.pdf') : resolveOutputs(input, {}).master;

  if (out === '-') {
    if (inputs.length > 1) usageError("'-o -' writes one document to stdout — give exactly one input");
    if (args.has('--json')) usageError("--json and '-o -' both write to stdout");
    if (args.has('--email')) usageError("'-o -' has no file name to hang -email.pdf off of");
    return { toStdout: true, defaultPdf };
  }
  if (isDir) {
    fs.mkdirSync(resolved, { recursive: true });
    return { outDir: resolved, defaultPdf };
  }
  // No -o with several inputs is fine: each PDF lands beside its own source.
  if (given && inputs.length > 1) {
    usageError(
      `with ${inputs.length} inputs, -o must be a directory — an existing one, or a new one ending in a separator (got ${out})`
    );
  }
  return { out: given ? resolved : undefined, defaultPdf };
}

/** The output path for one input, whichever shape the plan took. */
function outFor(plan, input) {
  if (plan.outDir) return path.join(plan.outDir, path.basename(plan.defaultPdf(input)));
  return plan.out ?? plan.defaultPdf(input);
}

const positionals = args.positionals;

try {
// -------------------------------------------------------------- acid
if (positionals[0] === 'acid') {
  const rest = positionals.slice(1);
  if (rest.length) usageError(`colophon acid takes no positional inputs, got: ${rest.join(' ')}`);
  const {
    ACID_CATEGORY_NAMES,
    ACID_SCHEMA,
    ACID_CORPUS_VERSION,
    acidCorpusManifest,
    buildAcidCorpus,
    writeAcidCorpus,
  } = await import('../src/acid-corpus.js');
  const {
    ACID_ENGINES,
    ACID_PROFILES,
    acidExitCode,
    formatAcidReport,
    runAcid,
    writeAcidScorecard,
  } = await import('../src/acid.js');
  const splitList = (value) =>
    String(value || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  const allCases = buildAcidCorpus();
  const caseIds = args.has('--case') ? splitList(args.value('--case')) : undefined;
  const categories = args.has('--category') ? splitList(args.value('--category')) : undefined;
  const engines = args.has('--engine') ? splitList(args.value('--engine')) : undefined;
  const profiles = args.has('--profile') ? splitList(args.value('--profile')) : undefined;
  if (caseIds) {
    const known = new Set(allCases.map((c) => c.id));
    const unknown = caseIds.filter((id) => !known.has(id));
    if (!caseIds.length || unknown.length) {
      usageError(`--case must name known acid cases${unknown.length ? ` (unknown: ${unknown.join(', ')})` : ''}; run 'colophon acid --list'`);
    }
  }
  if (categories) {
    const unknown = categories.filter((c) => !ACID_CATEGORY_NAMES.includes(c));
    if (!categories.length || unknown.length) {
      usageError(`--category must be one of ${ACID_CATEGORY_NAMES.join('|')}${unknown.length ? ` (got: ${unknown.join(', ')})` : ''}`);
    }
  }
  if (engines) {
    const unknown = engines.filter((e) => !ACID_ENGINES.includes(e));
    if (!engines.length || unknown.length) {
      usageError(`--engine must be one of ${ACID_ENGINES.join('|')}${unknown.length ? ` (got: ${unknown.join(', ')})` : ''}`);
    }
  }
  if (profiles) {
    const unknown = profiles.filter((p) => !ACID_PROFILES.includes(p));
    if (!profiles.length || unknown.length) {
      usageError(`acid --profile must be one of ${ACID_PROFILES.join('|')}${unknown.length ? ` (got: ${unknown.join(', ')})` : ''}`);
    }
  }
  let limit;
  if (args.has('--limit')) {
    limit = Number(args.value('--limit'));
    if (!Number.isInteger(limit) || limit < 1) {
      usageError(`--limit expects a positive integer, got: ${args.value('--limit')}`);
    }
  }

  const listFlag = args.has('--list');
  const emitArg = args.value('--emit');
  if (args.has('--emit')) {
    if (!String(emitArg || '').trim()) usageError('--emit expects a directory');
    const target = path.resolve(emitArg);
    if (fs.existsSync(target) && !fs.statSync(target).isDirectory()) {
      usageError(`--emit expects a directory, got file: ${emitArg}`);
    }
    let emitted;
    try {
      emitted = writeAcidCorpus(target);
    } catch (e) {
      fail(e && e.message ? e.message : String(e));
    }
    if (args.has('--json') && !listFlag) {
      await writeStdout(JSON.stringify(emitted.manifest, null, 2) + '\n');
    } else if (!args.has('--quiet')) {
      console.error(
        `colophon acid: emitted ${emitted.count} case(s), corpus ${ACID_SCHEMA} ${ACID_CORPUS_VERSION} (hash ${emitted.hash}) to ${target}`
      );
    }
    if (!listFlag) process.exit(0);
  }
  if (listFlag) {
    if (args.has('--json')) {
      await writeStdout(JSON.stringify(acidCorpusManifest(allCases), null, 2) + '\n');
    } else {
      const lines = allCases.map(
        (c) => `${c.id}\t${c.category}\t${c.engines.join(',')}\t${c.profile}\t${c.hazards.join(',')}${c.planned ? '\tplanned' : ''}`
      );
      await writeStdout(lines.join('\n') + '\n');
    }
    process.exit(0);
  }

  const outArg = args.value('--out') ?? args.value('-o');
  if (outArg === '-') usageError("colophon acid cannot write PDFs to stdout; --out is a directory");
  let keepDir;
  if (outArg !== undefined) {
    keepDir = path.resolve(outArg);
    if (fs.existsSync(keepDir) && !fs.statSync(keepDir).isDirectory()) {
      usageError(`--out expects a directory for acid, got file: ${outArg}`);
    }
  }
  let scorecardDir;
  if (args.has('--scorecard-dir')) {
    const v = args.value('--scorecard-dir');
    if (!String(v || '').trim()) usageError('--scorecard-dir expects a directory');
    scorecardDir = path.resolve(v);
    if (fs.existsSync(scorecardDir) && !fs.statSync(scorecardDir).isDirectory()) {
      usageError(`--scorecard-dir expects a directory, got file: ${v}`);
    }
  }
  let markdownFile;
  if (args.has('--markdown')) {
    const v = args.value('--markdown');
    if (!String(v || '').trim()) usageError('--markdown expects a file path');
    markdownFile = path.resolve(v);
    if (fs.existsSync(markdownFile) && fs.statSync(markdownFile).isDirectory()) {
      usageError(`--markdown expects a file path, got directory: ${v}`);
    }
  }
  let validatorPath;
  if (args.has('--validator')) {
    const v = args.value('--validator');
    if (!String(v || '').trim()) usageError('--validator expects a path or command');
    validatorPath = v;
  }
  let facturxValidatorPath;
  if (args.has('--facturx-validator')) {
    const v = args.value('--facturx-validator');
    if (!String(v || '').trim()) usageError('--facturx-validator expects a path or command');
    facturxValidatorPath = v;
  }
  let pdfxValidatorPath;
  if (args.has('--pdfx-validator')) {
    const v = args.value('--pdfx-validator');
    if (!String(v || '').trim()) usageError('--pdfx-validator expects a path or command');
    pdfxValidatorPath = v;
  }

  let report;
  try {
    report = await runAcid({
      caseIds,
      categories,
      engines,
      profiles,
      limit,
      validatorPath,
      facturxValidatorPath,
      pdfxValidatorPath,
      keepDir,
      onProgress: args.has('--quiet')
        ? undefined
        : (p) => {
            const mark = p.status === 'pass' ? 'pass' : p.status === 'fail' ? 'FAIL' : 'skip';
            const gap = p.knownGap ? ' (known gap)' : '';
            const why = p.reason ? ` — ${p.reason}` : '';
            process.stderr.write(
              `colophon acid: [${p.index}/${p.total}] ${p.caseId} (${p.engine}/${p.profile}) ${mark}${gap}${why}\n`
            );
          },
    });
  } catch (e) {
    fail(e && e.message ? e.message : String(e));
  }
  let written = null;
  if (scorecardDir || markdownFile) {
    try {
      written = writeAcidScorecard(report, { dir: scorecardDir, markdown: markdownFile });
    } catch (e) {
      fail(e && e.message ? e.message : String(e));
    }
  }
  if (args.has('--json')) {
    await writeStdout(JSON.stringify(report, null, 2) + '\n');
  } else {
    console.error(formatAcidReport(report));
    if (written && written.files.length) {
      console.error(`colophon acid: wrote ${written.files.join(', ')}`);
    }
  }
  process.exit(acidExitCode(report, { strict: args.has('--strict') }));
}

// ---------------------------------------------------------------- doctor
if (positionals[0] === 'doctor') {
  const { runDoctor, formatDoctorReport } = await import('../src/doctor.js');
  const rep = runDoctor();
  if (args.has('--json')) await writeStdout(JSON.stringify(rep, null, 2) + '\n');
  else console.error(formatDoctorReport(rep));
  process.exit(rep.summary.ok ? 0 : 1);
}

// ------------------------------------------------------- verify-receipt
if (positionals[0] === 'verify-receipt') {
  const { verifyReceipt } = await import('../src/receipt.js');
  const rest = positionals.slice(1);
  if (rest.length === 0) usageError('colophon verify-receipt needs one receipt JSON file');
  if (rest.length > 1) usageError(`colophon verify-receipt takes one receipt JSON file, got ${rest.length}`);
  const receiptPath = rest[0];
  if (isUrlInput(receiptPath)) {
    usageError(`colophon verify-receipt takes a local receipt JSON file, not a URL: ${receiptPath}`);
  }
  if (!fs.existsSync(receiptPath)) usageError(`receipt file not found: ${receiptPath}`);
  if (!fs.statSync(receiptPath).isFile()) usageError(`receipt path is not a file: ${receiptPath}`);
  const pdfArg = args.value('--pdf');
  if (pdfArg === undefined || !String(pdfArg).trim()) {
    usageError('colophon verify-receipt requires --pdf <file>');
  }
  const pdfPath = String(pdfArg);
  if (isUrlInput(pdfPath)) {
    usageError(`colophon verify-receipt --pdf takes a local PDF file, not a URL: ${pdfPath}`);
  }
  if (!fs.existsSync(pdfPath)) usageError(`PDF file not found: ${pdfPath}`);
  if (!fs.statSync(pdfPath).isFile()) usageError(`PDF path is not a file: ${pdfPath}`);
  let receipt;
  try {
    receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  } catch (e) {
    fail(`invalid receipt JSON ${receiptPath}: ${e && e.message ? e.message : e}`);
  }
  let report;
  try {
    report = verifyReceipt(receipt, fs.readFileSync(pdfPath));
  } catch (e) {
    fail(e && e.message ? e.message : String(e));
  }
  if (report.ok) {
    console.error(
      `colophon verify-receipt: verified ${path.basename(receiptPath)} against ${path.basename(pdfPath)}`
    );
    console.error(`  receiptId ${report.receiptId ?? '-'}`);
    console.error(`  status ${report.status ?? '-'}`);
    console.error(`  pdf sha256 ${report.pdfSha256 ?? '-'}`);
    process.exit(0);
  }
  for (const error of report.errors) {
    console.error(`colophon verify-receipt: ${error}`);
  }
  fail('receipt verification failed');
}

// ---------------------------------------------------------------- bundle
if (positionals[0] === 'bundle') {
  const { bundle, defaultBundlePath } = await import('../src/bundle.js');
  const rest = positionals.slice(1);
  if (rest.length === 0) usageError('colophon bundle needs one input');
  if (rest.length > 1) usageError('colophon bundle takes one document');
  const resolvedBundle = await resolveInputs(rest);
  if (resolvedBundle.inputs.length !== 1) usageError('colophon bundle takes one document');
  const input = resolvedBundle.inputs[0];
  if (args.value('--out') === '-' || args.value('-o') === '-') {
    usageError("colophon bundle cannot write the PDF to stdout (the bundle needs a file to hash)");
  }
  const opts = convertOptions();
  const label = resolvedBundle.stdinPath ? '-' : displayLabel(input);
  const pdfOut = args.value('--out') ?? args.value('-o') ??
    (resolvedBundle.stdinPath ? path.resolve(process.cwd(), 'stdin.pdf') : resolveOutputs(input, {}).master);
  const bundleOut = args.value('--bundle-out') ||
    defaultBundlePath(resolvedBundle.stdinPath ? path.join(process.cwd(), 'stdin.html') : input, process.cwd());
  const started = Date.now();
  let result;
  try {
    result = await bundle(input, { ...opts, out: pdfOut, bundleOut, _label: label });
  } catch (e) {
    fail(e && e.message ? e.message : String(e));
  }
  await writeSideArtifacts(result, label, receiptArg);
  const ok = result.verification ? result.verification.ok !== false : true;
  if (args.has('--json')) {
    const { buildJsonReport } = await import('../src/report.js');
    await writeStdout(JSON.stringify(buildJsonReport(result, { input: label, totalMs: Date.now() - started }), null, 2) + '\n');
  } else if (ok) {
    console.error(`colophon: wrote ${result.master}`);
    console.error(`colophon: bundle ${result.bundle.path} (${result.bundle.bundleHash.slice(0, 16)}…)`);
    if (receiptArg) console.error(`colophon: receipt ${path.resolve(receiptArg)}`);
    if (proofWanted) console.error(`colophon: proof sheet ${proofPathFor(result.master)}`);
  }
  if (!args.has('--json') && result.quality) console.error(`colophon: ${formatQualityLine(result.quality)}`);
  if (!ok) fail('verification failed');
  process.exit(0);
}

// ---------------------------------------------------------------- replay
if (positionals[0] === 'replay') {
  const { replay } = await import('../src/bundle.js');
  const rest = positionals.slice(1);
  if (rest.length === 0) usageError('colophon replay needs one bundle');
  if (rest.length > 1) usageError('colophon replay takes one bundle');
  const bundlePath = rest[0];
  if (!fs.existsSync(bundlePath)) usageError(`bundle not found: ${bundlePath}`);
  if (!fs.statSync(bundlePath).isFile()) usageError(`bundle is not a file: ${bundlePath}`);
  const outArg = args.value('--out') ?? args.value('-o');
  if (outArg === '-') usageError("colophon replay cannot write the PDF to stdout");
  const started = Date.now();
  let result;
  try {
    result = await replay(bundlePath, {
      ...(outArg ? { out: path.resolve(outArg) } : {}),
      allowEngineMismatch: args.has('--allow-engine-mismatch'),
    });
  } catch (e) {
    fail(e && e.message ? e.message : String(e));
  }
  const label = displayLabel(result.bundle.sourceLabel);
  await writeSideArtifacts(result, label, receiptArg);
  const verificationOk = result.verification ? result.verification.ok !== false : true;
  const mismatches = [];
  if (!result.bundle.engineMatch) {
    mismatches.push(
      'engine mismatch' +
      (result.bundle.engineProblems && result.bundle.engineProblems.length
        ? ` (${result.bundle.engineProblems.join('; ')})`
        : '') +
      (result.bundle.browserMismatch ? ' (Chromium version differs)' : '')
    );
  }
  for (const key of ['pdf', 'bytes', 'pages', 'receipt']) {
    if (!result.bundle.matches[key]) {
      const detail = key === 'pdf' ? `expected ${result.bundle.expected.pdfSha256.slice(0, 16)}…, got ${result.bundle.actual.pdfSha256.slice(0, 16)}…`
        : key === 'bytes' ? `expected ${result.bundle.expected.pdfBytes}, got ${result.bundle.actual.pdfBytes}`
        : key === 'pages' ? `expected ${result.bundle.expected.pages}, got ${result.bundle.actual.pages}`
        : `expected ${result.bundle.expected.receiptId}, got ${result.bundle.actual.receiptId}`;
      mismatches.push(`${key} mismatch (${detail})`);
    }
  }
  if (args.has('--json')) {
    const { buildJsonReport } = await import('../src/report.js');
    await writeStdout(JSON.stringify(buildJsonReport(result, { input: label, totalMs: Date.now() - started }), null, 2) + '\n');
  } else {
    console.error(`colophon: replayed ${result.master}`);
    console.error(
      `colophon: bundle ${result.bundle.ok ? 'verified' : 'MISMATCH'} ${result.bundle.bundleHash.slice(0, 16)}…` +
      ` (${result.bundle.matches.pdf ? 'PDF bytes match' : 'PDF bytes differ'}; receipt ${result.bundle.matches.receipt ? 'matches' : 'differs'})`
    );
    if (receiptArg) console.error(`colophon: receipt ${path.resolve(receiptArg)}`);
    if (proofWanted) console.error(`colophon: proof sheet ${proofPathFor(result.master)}`);
    if (mismatches.length) console.error(`colophon: ${mismatches.join('; ')}`);
    if (result.quality) console.error(`colophon: ${formatQualityLine(result.quality)}`);
  }
  if (!verificationOk) fail('verification failed');
  if (!result.bundle.ok) fail('replay did not reproduce the bundle');
  process.exit(0);
}

// -------------------------------------------------------------- serve
if (positionals[0] === 'serve') {
  const { createServeServer, parseApiKeys, servePolicy, SERVE_DEFAULT_PORT } = await import('../src/serve.js');
  const { openServeState, hashKey, keyFingerprint } = await import('../src/serve-state.js');
  let stateDir = args.has('--state-dir') ? args.value('--state-dir') : env('SERVE_STATE_DIR') || null;
  if (args.has('--state-dir') && !String(stateDir || '').trim()) {
    usageError('--state-dir expects a directory');
  }
  if (positionals[1] === 'keys') {
    const sub = positionals[2];
    if (!stateDir) {
      usageError('serve keys needs --state-dir <dir> (or COLOPHON_SERVE_STATE_DIR): the store must live where the operator names it');
    }
    const store = openServeState(stateDir);
    if (sub === 'add') {
      const pair = positionals[3];
      const idx = typeof pair === 'string' ? pair.indexOf(':') : -1;
      if (idx <= 0 || idx === pair.length - 1) {
        usageError('serve keys add expects <key:tenant>, e.g. key_live_abc:acme');
      }
      const hash = hashKey(pair.slice(0, idx).trim());
      const tenant = pair.slice(idx + 1).trim();
      const added = store.addKey(hash, tenant);
      console.error(`colophon serve keys: ${added ? 'added' : 'already present'} ${keyFingerprint(hash)} -> ${tenant}`);
    } else if (sub === 'list') {
      const keys = store.loadKeys();
      if (!keys.length) {
        console.error(`colophon serve keys: no keys in ${stateDir}`);
      }
      for (const rec of keys) {
        console.error(`${keyFingerprint(rec.hash)}  ${rec.tenant}  ${rec.createdAt}`);
      }
    } else if (sub === 'revoke') {
      const arg = String(positionals[3] || '').trim();
      if (!arg) usageError('serve keys revoke expects the key itself or a hash prefix (8+ hex chars)');
      const keys = store.loadKeys();
      const direct = hashKey(arg);
      let targets = keys.filter((k) => k.hash === direct);
      if (!targets.length && /^[0-9a-f]{8,}$/i.test(arg)) {
        targets = keys.filter((k) => k.hash.startsWith(arg.toLowerCase()));
      }
      if (!targets.length) fail(`no key in ${stateDir} matches that key or hash prefix`);
      if (targets.length > 1) fail(`hash prefix matches ${targets.length} keys; give more characters`);
      store.revokeKey(targets[0].hash);
      console.error(`colophon serve keys: revoked ${keyFingerprint(targets[0].hash)} -> ${targets[0].tenant}`);
    } else {
      usageError('serve keys expects add, list or revoke');
    }
    process.exit(0);
  }
  let host = args.has('--host') ? args.value('--host') : env('SERVE_HOST') || '127.0.0.1';
  if (!String(host || '').trim()) usageError('--host expects a listen address');
  host = String(host).trim();
  let port = SERVE_DEFAULT_PORT;
  if (args.has('--port')) {
    port = Number(args.value('--port'));
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      usageError(`--port expects an integer between 0 and 65535, got: ${args.value('--port')}`);
    }
  }
  let concurrency;
  if (args.has('--concurrency')) {
    concurrency = Number(args.value('--concurrency'));
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      usageError(`--concurrency expects a positive integer, got: ${args.value('--concurrency')}`);
    }
  }
  const keys = parseApiKeys(env('KEYS'));
  const storedKeys = stateDir ? openServeState(stateDir).loadKeys().length : 0;
  if (keys.size === 0 && storedKeys === 0) {
    fail(
      'no API keys configured. Set COLOPHON_KEYS="key:tenant,key2:tenant2", or add one with `colophon serve keys add key:tenant --state-dir <dir>`.'
    );
  }
  const readServeValidator = (flag) => {
    if (!args.has(flag)) return undefined;
    const value = args.value(flag);
    if (!String(value || '').trim()) usageError(`${flag} expects a path or command`);
    return String(value);
  };
  const validatorPath = readServeValidator('--validator');
  const facturxValidatorPath = readServeValidator('--facturx-validator');
  const pdfxValidatorPath = readServeValidator('--pdfx-validator');
  const policy = servePolicy({ concurrency, offline: args.has('--offline'), stateDir });
  let serve;
  try {
    serve = await createServeServer({
      host,
      port,
      concurrency,
      offline: args.has('--offline'),
      stateDir,
      ...(validatorPath ? { validatorPath } : {}),
      ...(facturxValidatorPath ? { facturxValidatorPath } : {}),
      ...(pdfxValidatorPath ? { pdfxValidatorPath } : {}),
    });
  } catch (e) {
    fail(e && e.message ? e.message : String(e));
  }
  console.error(
    `colophon serve: ${serve.url} - ${keys.size + storedKeys} tenant key(s), concurrency ${policy.concurrency}, retention ${Math.round(policy.ttlMs / 60000)} min${policy.offline ? ', offline' : ''}${stateDir ? `, state ${stateDir}` : ''}`
  );
  console.error('  GET /healthz  GET /v1/me  POST /v1/jobs  GET /v1/jobs/:id  GET /v1/jobs/:id/pdf');
  const shutdown = async () => {
    await serve.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  await new Promise(() => {});
}

// ------------------------------------------------------------ preview
if (positionals[0] === 'preview') {
  const { createPreviewServer, PREVIEW_DEFAULT_PORT } = await import('../src/preview.js');
  const rest = positionals.slice(1);
  if (rest.length === 0) usageError('colophon preview needs one input');
  if (rest.length > 1) usageError(`colophon preview takes one document, got ${rest.length} (run one per document)`);
  const { inputs } = await resolveInputs(rest);
  if (inputs.length !== 1) usageError('colophon preview takes one document');
  let port = PREVIEW_DEFAULT_PORT;
  if (args.has('--port')) {
    port = Number(args.value('--port'));
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      usageError(`--port expects an integer between 0 and 65535, got: ${args.value('--port')}`);
    }
  }
  const opts = convertOptions();
  delete opts.onProgress;
  const traceArg = args.value('--trace');
  let tracePath = null;
  if (traceArg != null) {
    tracePath = path.resolve(traceArg);
    if (fs.existsSync(tracePath) && fs.statSync(tracePath).isDirectory()) {
      usageError(`--trace expects a file path, got directory: ${traceArg}`);
    }
  }
  let server;
  try {
    server = await createPreviewServer({
      ...opts,
      input: inputs[0],
      port,
      ...(tracePath ? { tracePath } : {}),
    });
  } catch (e) {
    fail(e && e.message ? e.message : String(e));
  }
  const report = server.report();
  if (report) console.error(`colophon preview: ${report.pages.length} page(s). ${report.qualityLine}`);
  if (tracePath) {
    const traceErr = server.traceError ? server.traceError() : null;
    if (traceErr) console.error(`colophon preview: trace not written: ${traceErr}`);
    else if (report) console.error(`colophon preview: trace ${tracePath}`);
    else console.error('colophon preview: trace not written: initial measurement failed');
  }
  console.error(`colophon preview: ${server.url}  (Ctrl-C to stop)`);
  const stop = async () => {
    await server.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  // Top-level await that never resolves: the HTTP server (not a timer) keeps
  // the process alive, and nothing below this line runs — so 'preview' is never
  // re-read as an input path on the way to the convert branch.
  await new Promise(() => {});
}

// --------------------------------------------------------------- lint
if (positionals[0] === 'lint') {
  const { lintDocument, formatLintReport, lintExitCode, failureReport, summarizeLint } = await import('../src/lint.js');
  const { formatQualityLine } = await import('../src/metrics.js');
  const resolved = await resolveInputs(positionals.slice(1));
  const opts = convertOptions();
  // lint's report IS the output; per-section progress would bury it.
  delete opts.onProgress;
  const keepDir = args.value('--out') ?? args.value('-o');
  if (keepDir === '-') usageError('colophon lint does not write to stdout');
  const geo = resolveGeometry(opts);
  const pdfDir = keepDir ? path.resolve(keepDir) : fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-lint-'));
  if (keepDir) fs.mkdirSync(pdfDir, { recursive: true });
  else scratch.push(pdfDir);
  const batch = await convertMany(resolved.inputs, {
    ...opts,
    verify: false,
    perInput: (input) => ({ out: path.join(pdfDir, path.basename(resolveOutputs(input, {}).master)) }),
  });
  const reports = batch.entries.map((entry) => {
    const label = entry.input === resolved.stdinPath ? '-' : entry.input;
    if (!entry.ok || !entry.result) return failureReport(label, entry.error || 'conversion failed');
    const r = entry.result;
    return lintDocument({
      input: label,
      pages: r.pages,
      quality: r.quality,
      geometry: geo,
      // The mode, said per document and not inferred: the conversion result
      // carries its actual layout ('flow' or 'section' — the pipeline sets
      // both), which --layout auto needs, where the flag alone cannot name
      // the per-document choice. A result predating the field falls back to
      // the flag (flow rules run for `--flow`, section's for the default;
      // a null would fall through to lint's own inference).
      layout: r.layout ?? (opts.flow ? 'flow' : 'section'),
      layoutWidthPx: r.contentMaxWidth,
      requestedLayoutWidthPx: r.contentWidthRequested,
      audit: r.audit,
      // --a11y rides the SAME convertMany call (the audit is gathered on
      // the load visit pipeline already makes); the finding joins the
      // report when the result carries the audit.
      a11y: r.a11y ?? null,
      targetFill: opts.targetFill,
    });
  });
  if (keepDir) console.error(`colophon lint: kept the generated PDFs in ${pdfDir}`);
  if (args.has('--json')) {
    await writeStdout(JSON.stringify({ count: reports.length, ...summarizeLint(reports), reports }, null, 2) + '\n');
  } else {
    console.error(formatLintReport(reports, { qualityLine: formatQualityLine }));
  }
  process.exit(lintExitCode(reports, { strict: args.has('--strict') }));
}

// ------------------------------------------------------- bytes (size audit)
if (positionals[0] === 'bytes') {
  const { auditPdfBytes, formatBytesReport } = await import('../src/bytes.js');
  const resolved = await resolveInputs(positionals.slice(1));
  const opts = convertOptions();
  // bytes' report IS the output; per-section progress would bury it.
  delete opts.onProgress;
  const keepDir = args.value('--out') ?? args.value('-o');
  if (keepDir === '-') usageError('colophon bytes does not write to stdout');
  const pdfDir = keepDir ? path.resolve(keepDir) : fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-bytes-'));
  if (keepDir) fs.mkdirSync(pdfDir, { recursive: true });
  else scratch.push(pdfDir);
  // The audit must not spin verification twice: the PDF is measured, not
  // asserted. Everything else (flags, presets, --flow) is a conversion.
  const batch = await convertMany(resolved.inputs, {
    ...opts,
    verify: false,
    perInput: (input) => ({ out: path.join(pdfDir, path.basename(resolveOutputs(input, {}).master)) }),
  });
  const scale = (n) => `${(n / 1024).toFixed(1)} KB`;
  const reports = batch.entries.map((entry) => {
    const label = entry.input === resolved.stdinPath ? '-' : entry.input;
    if (!entry.ok || !entry.result) return { input: label, ok: false, error: entry.error || 'conversion failed' };
    const pdf = fs.readFileSync(entry.result.master);
    const audit = auditPdfBytes(pdf);
    return {
      input: label,
      ok: true,
      totalBytes: audit.totalBytes,
      pages: Array.isArray(entry.result.pages) ? entry.result.pages.length : null,
      mode: entry.result.layout ?? null,
      audit,
    };
  });
  if (keepDir) console.error(`colophon bytes: kept the converted PDFs in ${pdfDir}`);
  if (args.has('--json')) {
    await writeStdout(JSON.stringify({ count: reports.length, reports }, null, 2) + '\n');
  } else {
    console.error(formatBytesReport(reports));
  }
  // A failed conversion is the audit's only failure: the report names it,
  // the run says so, nothing else carries judgement (visibility, like lint).
  process.exit(reports.some((r) => !r.ok) ? 1 : 0);
}

// ------------------------------------------------------- test (goldens)
if (positionals[0] === 'test') {
  const { goldenTest, formatGoldenReport } = await import('../src/golden.js');
  const resolved = await resolveInputs(positionals.slice(1));
  const opts = convertOptions();
  const keepDir = args.value('--out') ?? args.value('-o');
  if (keepDir === '-') usageError("colophon test does not write to stdout");
  let tolerance;
  if (args.has('--tolerance')) {
    tolerance = Number(args.value('--tolerance'));
    if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 1) {
      usageError(`--tolerance expects a fraction between 0 and 1, got: ${args.value('--tolerance')}`);
    }
  }
  let report;
  try {
    report = await goldenTest(resolved.inputs, {
      ...opts,
      goldenDir: args.value('--golden') || '.colophon/golden',
      update: args.has('--update'),
      diff: args.has('--diff'),
      tolerance,
      keepDir: keepDir ? path.resolve(keepDir) : undefined,
    });
  } catch (e) {
    fail(e && e.message ? e.message : String(e));
  }
  // Report the stdin marker, not the scratch file the user never named.
  if (resolved.stdinPath) {
    for (const entry of report.entries) if (entry.input === resolved.stdinPath) entry.input = '-';
  }
  if (keepDir) console.error(`colophon test: kept the generated PDFs in ${path.resolve(keepDir)}`);
  if (args.has('--json')) await writeStdout(JSON.stringify(report, null, 2) + '\n');
  else console.error(formatGoldenReport(report));
  // CI guard: an adopted baseline means the fill floors were never compared.
  // Locally the first compare adopts non-breakingly by design; in CI that
  // would green-light a build whose golden coverage is nil, so it fails.
  if (report.fillBaselinesAdopted && process.env.CI) {
    console.error('colophon test: fill baselines were ADOPTED, not compared - run once with --update locally, commit the baselines, and let CI verify against them.');
    process.exit(1);
  }
  process.exit(report.ok ? 0 : 1);
}

// ----------------------------------------------- batch (variable data)
if (positionals[0] === 'batch') {
  const { convertRecords } = await import('../src/records.js');
  const rest = positionals.slice(1);
  if (rest.length === 0) usageError('colophon batch needs one HTML template');
  if (rest.length > 1) usageError(`colophon batch takes one HTML template, got ${rest.length}`);
  const templatePath = rest[0];
  if (isUrlInput(templatePath)) {
    usageError(`colophon batch takes a local template file, not a URL: ${templatePath}`);
  }
  if (!fs.existsSync(templatePath)) usageError(`template not found: ${templatePath}`);
  if (!fs.statSync(templatePath).isFile()) usageError(`template is not a file: ${templatePath}`);
  if (!args.has('--data')) usageError('colophon batch requires --data <file.csv|file.json>');
  const dataPath = args.value('--data');
  if (!String(dataPath || '').trim()) usageError('--data expects a CSV or JSON file path');
  if (!fs.existsSync(dataPath)) usageError(`data file not found: ${dataPath}`);
  if (!fs.statSync(dataPath).isFile()) usageError(`data file is not a file: ${dataPath}`);
  const outArg = args.value('--out') ?? args.value('-o');
  if (outArg === '-') usageError("colophon batch cannot write PDFs to stdout; -o is a directory");
  let outDir;
  if (outArg !== undefined) {
    if (!String(outArg || '').trim()) usageError('--out expects a directory');
    outDir = path.resolve(outArg);
    if (fs.existsSync(outDir) && !fs.statSync(outDir).isDirectory()) {
      usageError(`--out expects a directory for batch, got file: ${outArg}`);
    }
  }
  let receiptDir;
  if (receiptArg) {
    if (!String(receiptArg || '').trim()) usageError('--receipt expects a directory for batch');
    receiptDir = path.resolve(receiptArg);
    if (fs.existsSync(receiptDir) && !fs.statSync(receiptDir).isDirectory()) {
      usageError(`--receipt expects a directory for batch, got file: ${receiptArg}`);
    }
  }
  const opts = convertOptions();
  delete opts.onProgress;
  if (!args.has('--quiet') && !args.has('--json')) {
    opts.onProgress = (event, data) => {
      if (event === 'record') {
        console.error(`colophon batch: [${data.index}/${data.total}] ${data.label}`);
      }
    };
  }
  let summary;
  try {
    summary = await convertRecords(templatePath, dataPath, {
      ...opts,
      ...(outDir ? { outDir } : {}),
      ...(receiptDir ? { receiptDir } : {}),
      proof: proofWanted,
    });
  } catch (e) {
    fail(e && e.message ? e.message : String(e));
  }
  if (args.has('--json')) {
    await writeStdout(JSON.stringify(summary, null, 2) + '\n');
  } else {
    for (const rec of summary.records) {
      if (rec.ok) {
        console.error(`[ok] ${rec.label} → ${rec.pdf} (${rec.pages ?? '?'} page(s))`);
      } else {
        console.error(`[FAIL] ${rec.label}: ${rec.error || 'conversion failed'}`);
      }
    }
    console.error(
      `colophon batch: wrote ${summary.passed} of ${summary.count} record(s) to ${summary.outDir}` +
        (summary.failed ? ` (${summary.failed} failed)` : '')
    );
    if (receiptDir) console.error(`colophon batch: receipts in ${receiptDir}`);
  }
  process.exit(summary.ok ? 0 : 1);
}

// ------------------------------------------------------------- invoice XML
if (positionals[0] === 'invoice') {
  const rest = positionals.slice(1);
  if (rest.length === 0) usageError('colophon invoice needs one invoice data file (.json, .html or .htm)');
  if (rest.length > 1) usageError(`colophon invoice takes one data file, got ${rest.length}`);
  const dataPath = rest[0];
  if (isUrlInput(dataPath)) {
    usageError(`colophon invoice takes a local invoice data file, not a URL: ${dataPath}`);
  }
  if (!fs.existsSync(dataPath)) usageError(`invoice data file not found: ${dataPath}`);
  if (!fs.statSync(dataPath).isFile()) usageError(`invoice data path is not a file: ${dataPath}`);
  const outArg = args.value('--out') ?? args.value('-o');
  let outPath = null;
  if (outArg !== undefined && outArg !== '-') {
    if (!String(outArg || '').trim()) usageError('colophon invoice -o expects a file path');
    outPath = path.resolve(outArg);
    if (fs.existsSync(outPath) && fs.statSync(outPath).isDirectory()) {
      usageError(`colophon invoice -o expects a file path, got directory: ${outArg}`);
    }
  }
  let xml;
  try {
    const data = loadInvoiceData(dataPath, {
      conformance: args.value('--einvoice-conformance') ?? undefined,
    });
    xml = buildCrossIndustryInvoiceXml(data);
  } catch (e) {
    fail(e && e.message ? e.message : String(e));
  }
  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, xml);
    if (!args.has('--quiet')) console.error(`colophon invoice: wrote ${outPath}`);
  } else {
    await writeStdout(xml);
  }
  process.exit(0);
}

// ------------------------------------------------------------- convert
const resolved = await resolveInputs(positionals);
const opts = convertOptions();
const plan = outputPlan(resolved);
const started = Date.now();

let batchReceiptDir = null;
if (receiptArg && resolved.inputs.length > 1) {
  const resolvedReceipt = path.resolve(receiptArg);
  const isDir = fs.existsSync(resolvedReceipt)
    ? fs.statSync(resolvedReceipt).isDirectory()
    : /[\\/]$/.test(receiptArg);
  if (!isDir) {
    usageError('with several inputs, --receipt must name a directory (existing, or ending in a separator)');
  }
  fs.mkdirSync(resolvedReceipt, { recursive: true });
  batchReceiptDir = resolvedReceipt;
}

if (plan.toStdout) {
  if (proofWanted) usageError("--proof needs a file output; it cannot combine with '-o -'");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-stdout-'));
  scratch.push(dir);
  const result = await convert(resolved.inputs[0], { ...opts, out: path.join(dir, 'out.pdf'), email: false });
  if (receiptArg) await writeSideArtifacts(result, resolved.stdinPath ? '-' : displayLabel(resolved.inputs[0]), receiptArg);
  if (result.verification && result.verification.ok === false) fail('verification failed');
  const bytes = fs.readFileSync(result.master);
  await new Promise((resolve) => process.stdout.write(bytes, resolve));
  process.exit(0);
}

if (resolved.inputs.length === 1) {
  const result = await convert(resolved.inputs[0], { ...opts, out: outFor(plan, resolved.inputs[0]) });
  const label = resolved.stdinPath ? '-' : displayLabel(resolved.inputs[0]);
  await writeSideArtifacts(result, label, receiptArg);
  // Section mode proves itself per output file (pages === sections); flow mode
  // proves a different set (no blank page, no clipped content, nothing wider
  // than the column). Both arrive here as one `ok`, so a failed flow run exits
  // non-zero exactly like a failed section run — it used to exit 0 because the
  // loop below only had `outputs` to look at and flow has none.
  let ok = result.verification ? result.verification.ok !== false : true;
  if (!ok && !args.has('--json')) {
    const why = describeFailure(result);
    console.error(`colophon: ${result.master}: verification failed${why.length ? ' — ' + why.join('; ') : ''}`);
    for (const reason of (result.fitPlan && result.fitPlan.overflow) || []) {
      console.error(`colophon:   overflow: ${reason.sectionId || 'section'} — ${reason.detail}`);
    }
    for (const finding of ((result.standardsValidation && result.standardsValidation.findings) || []).slice(0, 10)) {
      console.error(
        `colophon:   finding: ${finding.claim || 'standard'} clause ${finding.clause || '?'} test ${finding.testNumber || '?'}` +
          (finding.description ? ` — ${finding.description}` : '')
      );
    }
  }
  for (const o of result.verification?.outputs || []) {
    if (o.probeOk === false || !o.pagesOk) ok = false;
    if (!args.has('--json')) {
      console.error(
        `${o.file}: ${o.pages}/${o.expected} pages` +
          (o.probeOk === false ? ' PROBE FAILED' : '') +
          (o.pagesOk ? '' : ' PAGE COUNT MISMATCH')
      );
    }
  }
  if (args.has('--json')) {
    const { buildJsonReport } = await import('../src/report.js');
    await writeStdout(JSON.stringify(buildJsonReport(result, { input: label, totalMs: Date.now() - started }), null, 2) + '\n');
  } else if (ok) {
    console.error(`colophon: wrote ${result.master}${result.email ? ` + ${result.email}` : ''}`);
    if (receiptArg) console.error(`colophon: receipt ${path.resolve(receiptArg)}`);
    if (proofWanted) console.error(`colophon: proof sheet ${proofPathFor(result.master)}`);
  }
  const printHidden = result.verification?.printHidden || [];
  if (printHidden.length && !args.has('--json') && !args.has('--quiet')) {
    const sample = printHidden.slice(0, 5).map((t) => JSON.stringify(t)).join(', ');
    console.error(`colophon: left out because the page's print CSS hides it: ${sample}${printHidden.length > 5 ? `, and ${printHidden.length - 5} more` : ''} (--show-hidden keeps it)`);
  }
  const unread = result.verification?.unreadText || [];
  if (unread.length && !args.has('--json') && !args.has('--quiet')) {
    const sample = unread.slice(0, 5).map((t) => JSON.stringify(t)).join(', ');
    console.error(`colophon: a screen reader will skip text filed as decoration: ${sample}${unread.length > 5 ? `, and ${unread.length - 5} more` : ''}`);
  }
  if (!args.has('--json') && result.quality) console.error(`colophon: ${formatQualityLine(result.quality)}`);
  // The detailed failure line (when not --json) already says "verification
  // failed"; do not print a second, context-free copy.
  if (!ok) process.exit(1);
  process.exit(0);
}

const batch = await convertMany(resolved.inputs, {
  ...opts,
  perInput: (input) => ({ out: outFor(plan, input) }),
});
if (receiptArg || proofWanted) {
  const { writeReceipt, writeProofSheet } = await import('../src/receipt.js');
  for (const entry of batch.entries) {
    if (!entry.result) continue;
    const display = entry.input === resolved.stdinPath ? '-' : displayLabel(entry.input);
    let receipt = null;
    if (receiptArg) {
      const name = path.basename(entry.result.master).replace(/\.pdf$/i, '') + '.receipt.json';
      receipt = writeReceipt(entry.result, { input: display }, path.join(batchReceiptDir, name)).receipt;
    }
    if (proofWanted) {
      await writeProofSheet(entry.result, { input: display }, proofPathFor(entry.result.master), receipt);
    }
  }
}
const report = buildBatchJsonReport(batch, { totalMs: Date.now() - started });
// Report the caller's label, never an absolute local path (stdin is `-`).
for (const r of report.results) {
  r.input = r.input === resolved.stdinPath ? '-' : displayLabel(r.input);
}

if (args.has('--json')) {
  await writeStdout(JSON.stringify(report, null, 2) + '\n');
} else {
  for (const b of batch.entries) {
    const display = b.input === resolved.stdinPath ? '-' : displayLabel(b.input);
    if (!b.ok) {
      const why = b.result ? describeFailure(b.result).join('; ') : '';
      console.error(`[FAIL] ${display}: ${b.error || 'conversion failed'}${why ? ` — ${why}` : ''}`);
      continue;
    }
    const pages = (b.result.verification?.outputs || []).map((o) => `${o.pages}/${o.expected} pages`).join(', ') +
      (b.result.quality && !args.has('--json') ? ` | ${formatQualityLine(b.result.quality)}` : '');
    console.error(`[ok] ${display} → ${b.result.master} (${pages})${b.result.email ? ` + ${b.result.email}` : ''}`);
  }
  console.error(`colophon: wrote ${report.count - report.failed} of ${report.count} document(s)`);
}
if (!report.ok) fail(`${report.failed} of ${report.count} input(s) failed`);
} catch (err) {
  if (err && process.env.COLOPHON_DEBUG === '1') console.error(err.stack || err);
  fail(err && err.message ? err.message : String(err));
}
