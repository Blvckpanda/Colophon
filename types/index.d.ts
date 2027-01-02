/**
 * colophon-pdf (Colophon) — deterministic, secure, verifiable HTML→PDF.
 * Two layout engines (semantic sheet and flowing document), profiles,
 * render receipts and proof sheets.
 */

export interface ConvertOptions {
  /** CSS selector overriding automatic section detection. */
  selector?: string;
  /** Page format. Default "a4". */
  format?: 'a4' | 'letter';
  /** Page orientation. Default "portrait" (landscape for slide decks). */
  orientation?: 'landscape' | 'portrait';
  /** Page background CSS color (default: the source's own html/body background). */
  background?: string;
  /** Page margins in inches. */
  margins?: { top?: number; bottom?: number; left?: number; right?: number };
  /** Also produce an email-optimized variant (images downscaled). */
  email?: boolean;
  /** Maximum image width (px) for the email variant. Default 1600. */
  emailMaxWidth?: number;
  /** JPEG quality (0-1) for the email variant. Default 0.82. */
  emailQuality?: number;
  /** Output path for the master PDF (default: input path with .pdf). */
  out?: string;
  /** Output path for the email PDF (default: master with -email suffix). */
  emailOut?: string;
  /** Text probe (string matched literally, or RegExp) asserted against the
   *  last page; case-insensitive and whitespace-flexible (extraction gaps
   *  of any width count as one space). */
  probe?: string | RegExp;
  /** Only convert the first N sections (teaser/summary PDF). */
  teaser?: number;
  /** Add a PDF outline (bookmarks panel) with one entry per section. */
  outline?: boolean;
  /** Shrink the file without touching the document (SPEC §4 Phase 2). */
  minify?: boolean;
  /** Stamp this text as a watermark across every page (SPEC §4 Phase 2). */
  watermark?: string;
  /** Write the finished document as one artifact per sheet (SPEC §4 Phase 2). */
  split?: boolean;
  /** PDF metadata title (default: the source document's <title>). */
  title?: string;
  /** PDF metadata author. */
  author?: string;
  /** PDF metadata subject. */
  subject?: string;
  /** PDF metadata creator (producing application). */
  creator?: string;
  /** Block every network request (offline conversion). */
  offline?: boolean;
  /** Hosts allowed despite the private-network blocklist (SSRF guard). */
  allowNet?: string[];
  /** Wait for this CSS selector before printing (charts, JS-mounted sections). */
  waitFor?: string;
  /** Timeout (ms) for `waitFor`. Default 10000. */
  waitTimeout?: number;
  /** Milliseconds before an unsettled page is abandoned. Default 120000; 0 disables. */
  pageTimeout?: number;
  /** Override the detected content max-width (px) of the clean column. */
  contentMaxWidth?: number;
  /**
   * Lay the document out at this width (px). Narrowing is allowed; widening is
   * capped at the printable column, because a layout wider than the paper is
   * what made Chromium silently scale every page down.
   */
  contentWidth?: number;
  /**
   * Print the whole body once and let Chromium paginate it, instead of one
   * section per page. Fills pages by flowing, not by shrinking; `--flow`.
   * Section mode stays the default, so existing output bytes do not move.
   */
  flow?: boolean;
  /** With `flow`: print "n / total" in the bottom margin (Chrome 131+). */
  pageNumbers?: boolean;
  /**
   * Layout picker: `deck` (default, one section per sheet), `flow` (sets
   * `flow: true`), or `auto` — measures every section first and picks flow
   * only when deck wastes more sheet area than `targetFill` allows or a
   * section starts shrinking below 0.95 (`--layout`).
   */
  layout?: 'deck' | 'flow' | 'auto';
  /**
   * With `flow`: fill policy. `balanced` (default) flows natively; `tight`
   * tries a bounded micro-scale ladder (1, 0.98, 0.97) and keeps the
   * fewest-pages winner (reported as `result.fillPolicy`); `loose` extends
   * keep-together to `li, dd, dt` and accepts gaps.
   */
  fill?: 'balanced' | 'tight' | 'loose';
  /**
   * Flow-only running footer the engine prints in the bottom margin. Supports
   * `{page}`, `{pages}`, and `{title}` placeholders: `{page}`/`{pages}` are CSS
   * page counters, and `{title}` resolves from `title` or the source <title>.
   * The book/contract presets resolve it from the document <title> instead.
   */
  pageFooter?: string;
  /**
   * Flow-only running header printed in the top margin. Supports `{page}`,
   * `{pages}`, and `{title}` placeholders: `{page}`/`{pages}` are CSS page
   * counters, and `{title}` resolves from `title` or the source <title>.
   */
  pageHeader?: string;
  /** With `pageHeader`: omit the running header on page 1. */
  pageHeaderSkipFirst?: boolean;
  /** (book/contract presets) resolve the running footer from <title>. */
  footerFromTitle?: boolean;
  /** Generate a Contents page with per-section sheet numbers (`--toc`). */
  toc?: boolean;
  /**
   * Documented option bundle: deck, report, book, invoice, contract.
   * Explicit flags win over every preset default.
   */
  preset?: 'deck' | 'report' | 'book' | 'invoice' | 'contract';
  /**
   * Contract profile: web (default), document (flow + page numbers),
   * accessible (flow + tagged, PDF/UA-1), archive (flow + PDF/A-2b),
   * archive4 (flow + PDF/A-4/4f, validator-gated), archive4e (flow +
   * PDF/A-4e engineering, validator-gated), accessible2 (flow + PDF/UA-2,
   * validator-gated). Combines with a preset; explicit options win.
   */
  profile?:
    | 'web'
    | 'document'
    | 'accessible'
    | 'archive'
    | 'archive4'
    | 'archive4e'
    | 'accessible2'
    | 'print'
    | 'einvoice';
  /**
   * Page budget. When the first render exceeds it, Colophon runs a bounded,
   * reported fit plan (readable shrink ladder, flow reflow, optional alternate
   * template) and fails verification only if the budget still cannot be met.
   */
  maxPages?: number;
  /**
   * Page-budget fit options; require `maxPages`. `alternateTemplate` is a
   * complete HTML document string containing `slot` exactly once; the marker
   * is replaced by the document content. Default slot: DEFAULT_FIT_SLOT
   * (`<!-- colophon-slot -->`).
   */
  fit?: {
    alternateTemplate?: string;
    slot?: string;
  };
  /** Flow-only: tagged output with the PDF/UA-1-shaped deterministic tail. */
  tagged?: boolean;
  /** Flow-only: PDF/A-2b-shaped output with sRGB OutputIntent. */
  pdfa?: boolean;
  /**
   * Flow-only PDF 2.0 archive claim (PDF/A-4, PDF/A-4f, or PDF/A-4e when
   * `pdfa4Conformance` is `'4e'`). Validator-gated fail-closed: veraPDF
   * flavour 4/4e/4f must pass or the conversion's verification fails. Cannot
   * combine with `pdfa` or `tagged`.
   */
  pdfa4?: boolean;
  /** Explicit PDF/A-4 conformance (`4`, `4e`, or `4f`); requires `pdfa4`. */
  pdfa4Conformance?: '4' | '4e' | '4f';
  /**
   * Flow-only PDF 2.0 accessibility claim (PDF/UA-2). Validator-gated
   * fail-closed: veraPDF flavour ua2 must pass. Cannot combine with `tagged`.
   * May combine with `pdfa4`; both validators must pass.
   */
  tagged2?: boolean;
  /**
   * Files embedded as Associated Files (requires `pdfa4` or `tagged2`).
   * Under `pdfa4` the claim becomes PDF/A-4f automatically unless
   * `pdfa4Conformance` says otherwise.
   */
  attachments?: AttachmentInput[];
  /** Executable for the external standards validator (default COLOPHON_VERAPDF or verapdf). */
  validatorPath?: string;
  /** Timeout in ms for one validator invocation. Default 120000. */
  validatorTimeoutMs?: number;
  /** Flow-only: PDF/X print output (same as profile `print`). */
  print?: boolean;
  /** PDF/X standard for print output: `X-4` (default) or `X-6` (PDF 2.0 header). */
  pdfx?: 'X-4' | 'X-6';
  /** Bleed per side in inches for print output (default 0.125; 0..2). */
  bleed?: number;
  /** Draw crop marks outside the bleed area (print default: true). */
  cropMarks?: boolean;
  /**
   * Prepress imposition on the flow print path: a fixed grid string
   * (`COLSxROWS`, e.g. `2x2`, sides 1..4, row-major from top-left), `booklet`
   * for saddle-stitch spreads (source page count must be a multiple of 4), or
   * an object `{ mode: 'grid', columns, rows }` / `{ mode: 'booklet' }`.
   */
  impose?: string | ImpositionOptions;
  /** Gutter between placed trim pages in inches for imposition (default 0.125; 0..2). */
  gutter?: number;
  /** Base64-encoded custom ICC output profile for print (default: vendored sRGB). */
  iccProfile?: string;
  /** Display name for the custom ICC profile. */
  iccProfileName?: string;
  /**
   * Map exact RGB colors to PDF Separation spot colors. Entries are
   * `Name:c,m,y,k:#rrggbb` (CMYK 0..1 or 0..100) or objects.
   */
  spotColors?: Array<string | SpotColorInput>;
  /** Flow-only: Factur-X/ZUGFeRD e-invoice on the PDF/A-3b archival path. */
  einvoice?: boolean;
  /** CII CrossIndustryInvoice XML content (required when `einvoice` is on). */
  einvoiceXml?: string;
  /**
   * Structured invoice data used to author the CII XML at the MINIMUM or
   * EN 16931 level instead of supplying `einvoiceXml` directly. Accepts an
   * `InvoiceInput` object or a JSON/HTML string. Cannot combine with
   * `einvoiceXml`.
   */
  invoiceData?: InvoiceInput | string;
  /** Embedded XML file name (default `factur-x.xml`). */
  einvoiceFileName?: string;
  /** Override the inferred Factur-X conformance level. */
  einvoiceConformance?: FacturxConformanceLevel;
  /** Factur-X XML version written to XMP (default `1.0`). */
  einvoiceVersion?: string;
  /** Mustangproject-compatible Factur-X validator (default COLOPHON_MUSTANG or mustang). */
  facturxValidatorPath?: string;
  /** Optional external PDF/X validator (default COLOPHON_PDFX_VALIDATOR; unset = preflight only). */
  pdfxValidatorPath?: string;
  /**
   * Collect the page-layout inspector model on the result (`result.inspector`).
   * Uses the same measurement pass as the converter; section layout only.
   */
  inspector?: boolean;
  /** Set false to skip self-verification. Default true. */
  verify?: boolean;
  /** Set false to skip HTML-vs-PDF text completeness verification. Default true. */
  contentCheck?: boolean;
  /** Minimum share (0..1) of reader-visible letters and digits required in the PDF. Default 1. */
  contentThreshold?: number;
  /** Report missing local stylesheets or images without failing verification. */
  allowMissingAssets?: boolean;
  /** Also print sections that are hidden on screen. */
  showHidden?: boolean;
  /** Gather the source accessibility audit (used by `lint --a11y`). */
  auditA11y?: boolean;
  /**
   * Share of the usable text area a page should carry before it is reported
   * as underfilled. Reporting only — nothing shrinks or reflows because of it.
   * Default 0.7 (TARGET_FILL).
   */
  targetFill?: number;
  /** Path to a Chromium executable (else COLOPHON_CHROMIUM / legacy TYMPAN_CHROMIUM / Playwright cache). */
  executablePath?: string;
  /** Progress callback: (event, data). */
  onProgress?: (event: string, data: unknown) => void;
  /**
   * Reuse an already-launched browser instead of launching one (batch runs).
   * A browser passed in is never closed by convert() — the caller owns it.
   */
  browser?: import('playwright').Browser;
}

export interface SectionDetection {
  strategy: 'selector' | 'page-section-class' | 'data-attribute' | 'semantic-children' | 'whole-document';
  confidence: number;
  fallbackFrom?: 'semantic-children';
  coverageBeforeFallback?: number;
  sections: Array<{ html: string; id: string; title?: string | null; lead?: string | null; prelude?: boolean }>;
}

export interface ContentCompleteness {
  ok: boolean;
  ratio: number;
  threshold: number;
  sourceChars: number;
  matchedChars: number;
  missingChars: number;
  missingWords: string[];
}

export interface OutputVerification {
  file: string;
  pages: number;
  expected: number;
  pagesOk: boolean;
  probeOk: boolean | null;
  contentOk?: boolean;
  sizeBytes: number;
}

/** One printed page's measurements, judged. Measured in the DOM before the
 * print — never read off the rendered pixels, where a painted background
 * makes a sparse page look full. */
export interface PageQuality {
  /** 1-based page number in the final PDF. */
  index: number;
  /** Detected section this page came from. */
  sectionId: string | null;
  /** Measured content height, carried through the shrink actually applied. */
  contentHeightPx: number;
  /** The usable text area: page height minus margins (px at 96/inch). */
  usableHeightPx: number;
  /** Height left blank at the bottom of the page (clamped at 0). */
  blankTailPx: number;
  /** contentHeightPx / usableHeightPx, 0-1. */
  fillRatio: number;
  /** Shrink factor applied to make the page fit (1 when nothing shrank). */
  scaleApplied: number;
  /** Shrink the width bound alone required (1 when the content fit the column). */
  widthScale: number;
  /** Why the page shrank — the two causes want opposite fixes. */
  scaledFor: 'height' | 'width' | 'none';
  /**
   * True when fillRatio is below the target (default 0.7) — the SECTION-mode
   * judgement. `null` when the caller said the run is flow (flow pages share
   * sheets, so "under 70%" is not a question the mode can answer); the same
   * tri-state as `keptTogether`'s unmeasured. Boolean when the caller did not
   * pass a layout, unchanged.
   */
  underfilled: boolean | null;
  /** True when the page's last block is a heading, stranding its section. */
  strandedHeading: boolean;
  /**
   * False when a `break-inside: avoid` block was split across pages. `null`
   * means unmeasured (flow mode: Chromium does not map a block to a page), and
   * is never the same claim as `true`.
   */
  keptTogether: boolean | null;
  /** Where the measurement came from: the DOM before printing, or the PDF. */
  measuredFrom?: 'dom' | 'pdf';
  /** Kind of the last block on the page. */
  lastBlockKind: 'heading' | 'text' | 'figure' | 'table' | null;
}

/** Document-level page-quality rollup. */
export interface QualitySummary {
  pages: number;
  targetFill: number;
  meanFill: number;
  minFill: number;
  /** 1-based page numbers below the target. */
  underfilledPages: number[];
  strandedHeadings: number[];
  splitKeepTogether: number[];
  /** Pages shrunk because their section was too tall (type size varies). */
  shrunkPages: number[];
  /** Pages shrunk because their content is wider than the column. */
  overflowPages: number[];
}

export interface SourceAssetRef {
  src: string;
  alt?: string;
  /** Printed page the image was missing from (null on the source-page list). */
  page?: number | null;
}

/**
 * What the document asked for and did not get. Gathered during the conversion
 * visit (read-only) and carried on the result so it can be reported or gated
 * on without a second run of the pipeline.
 */
export interface SourceAudit {
  /** The document's own print CSS, read through the CSSOM (never by regex). */
  printCss: { mediaPrint: number; pageRules: number; sheets: number; unreadableSheets: number };
  /** `position: fixed` blocks — printed once, at whatever they were over. */
  fixedElements: string[];
  /** Blocks sized to the viewport (vh), i.e. taller than the sheet. */
  viewportClamps: string[];
  /** Images that failed to load in the printed layout, per page. */
  brokenImages: SourceAssetRef[];
  /** Images that failed to load on the source page (fallback signal). */
  sourceBrokenImages: SourceAssetRef[];
  /** Requests refused by the security gate, with the reason. */
  blockedRequests: Array<{ url: string; reason: string }>;
  /** Number of <img> elements in the source document. */
  imageCount?: number | null;
}

export interface AttachmentInput {
  /** Plain file name (no path separators). */
  name: string;
  /** File contents; base64 when `encoding` is "base64" (default utf8). */
  data: string;
  encoding?: 'utf8' | 'base64';
  /** MIME type. Default "application/octet-stream". */
  mimeType?: string;
  description?: string;
  /** /AFRelationship value. Default "Unspecified". */
  afRelationship?:
    | 'Source'
    | 'Data'
    | 'Alternative'
    | 'Supplement'
    | 'EncryptedPayload'
    | 'FormData'
    | 'Schema'
    | 'Unspecified';
}

export interface EngineeringModelInput {
  /** Plain file name ending in .u3d or .prc for tail normalization. */
  name?: string;
  /** Raw model bytes (normalization/tail helper). */
  bytes?: Buffer | Uint8Array;
  /** Base64 model contents (normalization helper). */
  data?: string;
  encoding?: 'utf8' | 'base64';
  description?: string | null;
  /** Local reference path collected from data-engineering-model. */
  src?: string;
}

export interface NormalizedEngineeringModel {
  name: string;
  bytes: Buffer;
  subtype: 'U3D' | 'PRC';
  mimeType: string;
  description: string | null;
  source?: string;
}

export type FitStrategy = 'none' | 'shrink' | 'reflow' | 'alternate-template';

export interface FitAttempt {
  strategy: FitStrategy;
  scale: number;
  layout: 'section' | 'flow';
  pages: number;
  fits: boolean;
}

export interface FitOverflowReason {
  sectionId: string | null;
  title: string | null;
  page: number;
  endPage?: number;
  pages: number;
  reason: string;
  detail: string;
  floorReached: boolean;
}

export interface FitPlan {
  budget: number;
  initialLayout: 'section' | 'flow';
  floor: number;
  ladder: number[];
  maxAttempts: number;
  stopped: 'fits' | 'exhausted';
  floorReached: boolean;
  chosen: FitAttempt | null;
  attempts: FitAttempt[];
  skipped: Array<{ strategy: string; reason: string }>;
  overflow: FitOverflowReason[];
}

export interface StandardsFinding {
  specification: string | null;
  clause: string | null;
  testNumber: string | null;
  status: string;
  passedChecks: number;
  failedChecks: number;
  description: string | null;
  object: string | null;
  test: string | null;
  contexts: string[];
  claim?: string;
  flavour?: string;
}

export interface StandardsClaimResult {
  claim: string;
  flavour: string;
  ok: boolean;
  compliant: boolean | null;
  profileName: string | null;
  statement: string | null;
  counts: {
    passedRules: number;
    failedRules: number;
    passedChecks: number;
    failedChecks: number;
  } | null;
  findings: StandardsFinding[];
  exitCode: number | null;
  error: string | null;
}

export interface StandardsPreflightFinding {
  severity: 'error' | 'warning';
  claim: string;
  code: string;
  description: string;
  detail?: unknown;
}

export interface StandardsValidation {
  gate: 'fail-closed';
  ok: boolean;
  validatorOk: boolean;
  validator: { name: string; version: string | null; rawVersion: string | null };
  claims: StandardsClaimResult[];
  findings: StandardsFinding[];
  error: string | null;
  preflight: { ok: boolean; findings: StandardsPreflightFinding[] };
  structure: Record<string, unknown> | null;
  /** True when only Colophon's built-in preflight ran (no external validator configured). */
  preflightOnly?: boolean;
  /** Additional mandatory validator results (e.g. Mustangproject Factur-X validation). */
  additionalValidators?: FacturxValidationResult[];
}

export type FacturxConformanceLevel =
  | 'MINIMUM'
  | 'BASIC WL'
  | 'BASIC'
  | 'EN 16931'
  | 'EXTENDED'
  | 'XRECHNUNG';

export interface SpotColorInput {
  name: string;
  cmyk: [number, number, number, number] | string | { c: number; m: number; y: number; k: number };
  rgb: string;
}

export interface SpotColorSpec {
  name: string;
  cmyk: number[];
  rgb: { r: number; g: number; b: number };
  hex: string;
}

/* ------------------------------------------- Factur-X invoice authoring */

export type InvoiceAuthoringLevel = 'MINIMUM' | 'EN 16931';

export interface InvoicePartyInput {
  name?: string;
  vatId?: string;
  vat?: string;
  taxId?: string;
  legalId?: string;
  legalOrganization?: string;
  street?: string;
  address?: string;
  postcode?: string;
  postalCode?: string;
  city?: string;
  town?: string;
  country?: string;
  countryCode?: string;
  email?: string;
}

export interface InvoiceLineInput {
  id?: string | number;
  lineId?: string | number;
  description?: string;
  name?: string;
  product?: string;
  item?: string;
  quantity?: number | string;
  qty?: number | string;
  unit?: string;
  unitCode?: string;
  unitPrice?: number | string;
  price?: number | string;
  netPrice?: number | string;
  vatRate?: number | string;
  taxRate?: number | string;
  vatCategory?: string;
  taxCategory?: string;
  exemptionReason?: string;
  exemptionReasonCode?: string;
  lineTotal?: number | string;
  amount?: number | string;
}

export interface InvoiceTotalsInput {
  net?: number | string;
  subtotal?: number | string;
  lineTotal?: number | string;
  taxBasis?: number | string;
  tax?: number | string;
  taxTotal?: number | string;
  gross?: number | string;
  grandTotal?: number | string;
  total?: number | string;
  due?: number | string;
  duePayable?: number | string;
}

export interface InvoiceTaxInput {
  category?: string;
  vatCategory?: string;
  taxCategory?: string;
  rate?: number | string;
  vatRate?: number | string;
  taxRate?: number | string;
  basis?: number | string;
  taxableAmount?: number | string;
  amount?: number | string;
  taxAmount?: number | string;
  exemptionReason?: string;
  exemptionReasonCode?: string;
}

export interface InvoiceInput {
  conformance?: InvoiceAuthoringLevel | string;
  level?: InvoiceAuthoringLevel | string;
  profile?: string;
  invoice?: {
    number?: string | number;
    invoiceNumber?: string | number;
    issueDate?: string | number;
    date?: string | number;
    currency?: string;
    typeCode?: string | number;
    dueDate?: string | number;
    buyerReference?: string;
    deliveryDate?: string | number;
    deliveryCountry?: string;
  };
  number?: string | number;
  invoiceNumber?: string | number;
  issueDate?: string | number;
  date?: string | number;
  currency?: string;
  typeCode?: string | number;
  dueDate?: string | number;
  buyerReference?: string;
  seller?: InvoicePartyInput;
  supplier?: InvoicePartyInput;
  buyer?: InvoicePartyInput;
  customer?: InvoicePartyInput;
  lines?: InvoiceLineInput[];
  items?: InvoiceLineInput[];
  lineItems?: InvoiceLineInput[];
  totals?: InvoiceTotalsInput;
  taxes?: InvoiceTaxInput[];
}

export interface InvoiceParty {
  name: string;
  country: string;
  vatId?: string;
  taxId?: string;
  legalId?: string;
  street?: string;
  postcode?: string;
  city?: string;
  email?: string;
}

export interface InvoiceLine {
  id: string;
  description: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  vatCategory: string;
  vatRate: number;
  lineTotal: number;
}

export interface InvoiceTaxGroup {
  category: string;
  rate: number;
  basis: number;
  amount: number;
}

export interface InvoiceTotals {
  net: number;
  tax: number;
  gross: number;
  due: number;
}

export interface InvoiceData {
  conformance: InvoiceAuthoringLevel;
  guideline: string;
  invoice: {
    number: string;
    issueDate: string;
    typeCode: string;
    currency: string;
    dueDate?: string;
    buyerReference?: string;
  };
  seller: InvoiceParty;
  buyer: InvoiceParty;
  lines: InvoiceLine[];
  taxes: InvoiceTaxGroup[];
  totals: InvoiceTotals;
}

export interface ImpositionOptions {
  mode: 'grid' | 'booklet';
  /** Grid columns (1..4); required when mode is 'grid'. */
  columns?: number;
  /** Grid rows (1..4); required when mode is 'grid'. */
  rows?: number;
}

export interface ImpositionPlacement {
  /** 1-based press-sheet page number. */
  sheet: number;
  /** 1-based slot within the press sheet. */
  slot: number;
  /** 1-based source page number. */
  sourcePage: number;
  /** 1-based row from the top of the sheet. */
  row: number;
  /** 1-based column from the left of the sheet. */
  column: number;
  /** Trim-box origin (pt, bottom-left of the press-sheet trim area). */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ImpositionPlan {
  mode: 'grid' | 'booklet';
  columns: number;
  rows: number;
  slotsPerSheet: number;
  gutterIn: number;
  gutterPt: number;
  sourcePages: number;
  pageWidthPt: number;
  pageHeightPt: number;
  sheetWidthPt: number;
  sheetHeightPt: number;
  /** Output press-sheet pages. */
  sheets: number;
  /** Folded sheets for a saddle-stitch booklet (`sourcePages / 4`); null for grids. */
  foldedSheets: number | null;
  blankSlots: number;
  placements: ImpositionPlacement[];
}

export interface PrintTailInfo {
  applied: true;
  standard: string;
  pdfx: 'X-4' | 'X-6';
  headerVersion: string;
  bleedIn: number;
  bleedPt: number;
  cropMarks: boolean;
  markMarginPt: number;
  offsetPt: number;
  iccProfile: { name: string; description: string; channels: number; colorSpace: string };
  outputIntent: string;
  spotColors: Array<{ name: string; hex: string; cmyk: number[]; replacements: number }>;
  pages: number;
  /** Imposition plan when `impose` was requested; null otherwise. */
  imposition: ImpositionPlan | null;
  content: { rgbOperators: number; replacements: number };
  preflight: PrintPreflight;
}

export interface EinvoiceTailInfo {
  applied: true;
  profile: string;
  flavour: string;
  part: string;
  conformance: string;
  xmlFileName: string;
  xmlVersion: string;
  xmlConformance: FacturxConformanceLevel;
  xmlGuideline: string | null;
  xmlBytes: number;
  afRelationship: string;
  mimeType: string;
  outputIntent: string;
  embeddedFileRef: string;
  headerVersion: string;
  preflight: PrintPreflight;
}

export interface PrintPreflight {
  ok: boolean;
  findings: StandardsPreflightFinding[];
  structure: Record<string, unknown> | null;
}

export interface FacturxValidationResult {
  gate: 'fail-closed';
  ok: boolean;
  validator: { name: string; version: string | null; rawVersion: string | null };
  claim: string;
  flavour: string;
  valid: boolean | null;
  status: string | null;
  errors: string[];
  notices: string[];
  findings: StandardsFinding[];
  exitCode: number | null;
  error: string | null;
}

export interface PdfxValidationResult {
  configured: boolean;
  gate: 'fail-closed';
  ok: boolean;
  skipped: boolean;
  standard: string;
  validator: { name: string; version: string | null; rawVersion: string | null };
  findings: StandardsPreflightFinding[];
  exitCode: number | null;
  error: string | null;
}

export interface ConvertResult {
  /** Path of the master PDF. */
  master: string;
  /** Path of the email PDF (when options.email). */
  email: string | null;
  /** Image downscale stats for the email variant, when produced. */
  emailStats?: { resized: number; skipped: number; failed: number; total: number } | null;
  /** How sections were detected. */
  detection: SectionDetection;
  /** Content max-width (px) detected from the source container and applied. */
  contentMaxWidth: number;
  /** Content width the document asked for, before the column cap (px). */
  contentWidthRequested: number;
  /** Deterministic content digest recorded in the PDF keyword (missing on old results). */
  contentHash?: string;
  /** Contract profile used for the run (default "web"). */
  profile?:
    | 'web'
    | 'document'
    | 'accessible'
    | 'archive'
    | 'archive4'
    | 'archive4e'
    | 'accessible2'
    | 'print'
    | 'einvoice';
  /** Present for bundle()/replay() results: capture/replay verification metadata. */
  bundle?: BundleInfo | null;
  /** Present with `pdfa4`: PDF/A-4/4f/4e tail applied (validated in standardsValidation). */
  pdfa4?: {
    applied: true;
    claim?: string;
    profile: string;
    part: string;
    rev: string;
    conformance: string | null;
    flavour: '4' | '4e' | '4f';
  } | null;
  /** Present with `tagged2`: PDF/UA-2 tagged tail applied. */
  tagged2?: { applied: true; lang: string | null } | null;
  /** Present with `print`: PDF/X tail applied (with built-in preflight result). */
  print?: PrintTailInfo | null;
  /** Present with `einvoice`: Factur-X PDF/A-3b tail applied (with preflight). */
  einvoice?: EinvoiceTailInfo | null;
  /** Built-in standards preflight summary when a print/einvoice profile ran. */
  preflight?: { ok: boolean; findings: StandardsPreflightFinding[] } | null;
  /** Present with `pdfa4`/`tagged2`/`print`/`einvoice`: fail-closed gate record. */
  standardsValidation?: StandardsValidation | null;
  /** Present when `inspector: true`: page-layout inspector model (section layout). */
  inspector?: InspectorReport | null;
  /** Resolved page geometry, including `columnW` and `loadW`. */
  geometry: ReturnType<typeof resolveGeometry>;
  /** The resolved page background carried into the output. */
  background: string;
  /** Number of requests blocked by the security gate. */
  blockedRequests: number;
  /** Verification report (when options.verify !== false). */
  verification: {
    ok: boolean;
    /** Flow mode only: page count, blank pages, clipped pages, overflow. */
    mode?: 'flow' | 'section';
    pages?: number;
    pagesOk?: boolean;
    blankPages?: number[];
    clippedPages?: number[];
    overflowPx?: number;
    scaleApplied?: number;
    strandedHeadingPages?: number[];
    /** Flow mode: whether keep-together could be measured at all. */
    keepTogether?: { measured: boolean; blocks: number | null };
    /** Present when options.maxPages was set. */
    pageBudget?: { max: number; pages: number; ok: boolean } | null;
    /** Present when HTML-vs-PDF text completeness ran. */
    content?: ContentCompleteness | null;
    probeOk?: boolean | null;
    sizeBytes?: number | null;
    sectionCount?: number;
    outputs?: OutputVerification[];
  };
  /** Flow mode only: the DOM overflow that verification checked. */
  flow?: {
    overflowPx: number;
    widthPx: number;
    pageNumbers: boolean;
    pageFooter?: string | null;
    pageHeader?: string | null;
    pageHeaderSkipFirst?: boolean;
    keepTogetherBlocks: number | null;
  };
  /** Flow mode: "n / total" printed in the bottom margin. */
  pageNumbers?: boolean;
  /** Resolved running footer (`{title}` substituted; `{page}`/`{pages}` stay per-page tokens; from --page-footer or a preset's title). */
  pageFooter?: string | null;
  /** Resolved running header (`{title}` substituted; `{page}`/`{pages}` stay per-page tokens). */
  pageHeader?: string | null;
  /** Flow mode: the running header is omitted on page 1. */
  pageHeaderSkipFirst?: boolean;
  /** Section or image pages inlined as data URIs when the request gate refused them. */
  assetInlining?: { inlined: number; urls: string[]; bytes: number; skipped: Array<{ url: string; reason: string }> };
  /** Set with --layout auto: the picked layout and the arithmetic behind it. */
  layoutChoice?: {
    picked: 'deck' | 'flow';
    reason: string;
    deckFill: number;
    flowFill: number;
    deckPages: number;
    flowPages: number;
  } | null;
  /** Set with --toc: the Contents metadata and per-section sheet numbers. */
  toc?: { pages: number; entries: number; stable: boolean; iterations: number; numbers: number[] } | null;
  /** Set with --fill tight: the bounded ladder and which candidate won. */
  fillPolicy?: { policy: string; scaleApplied: number; candidates: number[]; attempts: Array<{ scale: number; pages: number }> } | null;
  /** Set with --outline: how the outline destinations were mapped. */
  outline?: { entries: number; mappedBy: 'text-layer' | 'section-order' } | null;
  /** Set with --minify: the size pass's byte accounting (or a refusal). */
  minify?: MinifyStats | null;
  /** Set with --watermark: pages stamped and the text actually drawn. */
  stamp?: { pages: number; text: string } | null;
  /** Set with --split: parts written beside the master, in page order. */
  split?: { parts: number; files: string[] } | null;
  /** Set with --tagged: applied tagged tail metadata. */
  tagged?: { applied: true; lang: string | null } | null;
  /** Set with --pdfa: applied PDF/A tail metadata. */
  pdfa?: { applied: true; part: string | null; conformance: string | null; profile: string | null } | null;
  /** Pagination strategy used for this output. */
  layout: 'section' | 'flow';
  /** Per-page quality measurements, index-aligned with the final PDF. */
  pages: PageQuality[];
  /** Page-budget fit plan when `maxPages` was set (absent otherwise). */
  fitPlan?: FitPlan | null;
  /** Rollup of `pages`: fill, stranded headings, splits, shrinks. */
  quality: QualitySummary;
  /** Source-document audit behind the `colophon lint` rules. */
  audit: SourceAudit;
}

export declare function convert(inputPath: string, options?: ConvertOptions): Promise<ConvertResult>;

/** Stamp every page of a produced PDF with centred rotated watermark text, in place. */
export declare function stampPdf(file: string, text: string): Promise<{ pages: number; text: string }>;

/** Write one artifact per page of a produced PDF beside the master, in page order. */
export declare function splitPdf(file: string, opts?: { dir?: string }): Promise<{ parts: number; files: string[] }>;

export interface BatchEntry {
  input: string;
  /** False when the conversion threw or self-verification failed. */
  ok: boolean;
  result: ConvertResult | null;
  error: string | null;
}

export interface BatchResult {
  ok: boolean;
  entries: BatchEntry[];
}

/**
 * Convert several inputs through one warm browser. A failure is contained:
 * the remaining inputs still convert and every input appears in `entries`.
 */
export declare function convertMany(
  inputs: string[],
  options?: ConvertOptions & {
    /** Per-input option overrides (typically `out`, since a batch has no single output path). */
    perInput?: (input: string, index: number) => ConvertOptions | undefined;
  }
): Promise<BatchResult>;

export declare function resolveGeometry(options?: ConvertOptions): {
  W: number;
  H: number;
  W_IN: number;
  H_IN: number;
  /** Printable column width (px): the sheet minus its side margins. */
  columnW: number;
  /** Print layout width (px), capped at `columnW`. */
  contentW: number;
  /** Width the source is rendered at while measuring (not the print width). */
  loadW: number;
  margins: { top: number; bottom: number; left: number; right: number };
};

export declare function findChromium(options?: { executablePath?: string }): string | null;
export declare function pinnedChromiumPath(): string | null;

/** Environment/engine checks behind `colophon doctor`. */
export declare function enginePin(): { pinned: string | null; installed: string | null; exact: boolean };
export declare function doctorChecks(env: unknown): Array<{ name: string; ok: boolean; required: boolean; detail: string }>;
export declare function runDoctor(): { checks: Array<{ name: string; ok: boolean; required: boolean; detail: string }>; summary: { ok: boolean; failed: number }; nodeVersion: string };
export declare function formatDoctorReport(report: { checks: Array<{ name: string; ok: boolean; required: boolean; detail: string }>; summary: { ok: boolean; failed: number } }): string;

/** Stable machine-readable report for `--json` output. */
export declare function buildJsonReport(result: unknown, meta?: { input?: string; totalMs?: number }): object;

/** Batch `--json` report: one entry per input, each in the single-document shape. */
export declare function buildBatchJsonReport(batch: BatchResult | unknown, meta?: { totalMs?: number }): object;

/** Share of the usable text area a page should carry before it is flagged. */
export declare const TARGET_FILL: number;
/** Content height as a share of the usable text area (0-1, clamped). */
export declare function fillRatio(contentHeightPx: number, usableHeightPx: number): number;
/** Height left blank at the bottom of a page (never negative). */
export declare function blankTailPx(contentHeightPx: number, usableHeightPx: number): number;
/** Judge one page from its raw measurements. */
export declare function judgePage(
  page: {
    index?: number;
    sectionId?: string | null;
    contentHeightPx: number;
    usableHeightPx: number;
    scaleApplied?: number;
    widthScale?: number;
    lastBlockKind?: string | null;
    keptTogether?: boolean;
  },
  options?: { targetFill?: number; layout?: 'section' | 'flow' }
): PageQuality;
/** Roll a document's pages up into one summary. */
export declare function summarizeQuality(
  pages: Array<Parameters<typeof judgePage>[0]>,
  options?: { targetFill?: number; layout?: 'section' | 'flow' }
): QualitySummary;
/** One human-readable line naming every quality finding present. */
export declare function formatQualityLine(summary: QualitySummary): string;

export type LintSeverity = 'error' | 'warning' | 'note';

export interface LintFinding {
  rule: string;
  severity: LintSeverity;
  message: string;
  /** 1-based page the finding is about, when it is about one page. */
  page?: number;
  sectionId?: string | null;
  [detail: string]: unknown;
}

export interface LintReport {
  input: string | null;
  /** False only when the document has errors (a lost image, no pages). */
  ok: boolean;
  findings: LintFinding[];
  errors: number;
  warnings: number;
  notes: number;
  quality: QualitySummary | null;
}

export interface LintContext {
  input?: string;
  pages?: PageQuality[];
  quality?: QualitySummary | null;
  /** Resolved page geometry (metrics and column width come from here). */
  geometry?: { W_IN: number; H_IN: number; columnW?: number; contentW: number; margins: { top: number; bottom: number; left: number; right: number } };
  /** Width the source document was laid out at (px). */
  layoutWidthPx?: number;
  /** Width the source document ASKED for, before the column cap (px). */
  requestedLayoutWidthPx?: number;
  audit?: Partial<SourceAudit>;
  /** Source accessibility audit when `auditA11y` ran; lint maps it to findings. */
  a11y?: Partial<A11yAudit> | null;
  targetFill?: number;
  /** The output's print mode: flow pages are judged by the flow rules
   *  (flow-near-empty, flow-stranded-heading). Omitted: inferred from pages
   *  carrying `measuredFrom: 'pdf'`. */
  layout?: 'section' | 'flow' | null;
}

/** Severity ranking (higher wins when a run is summarized). */
export declare const SEVERITY_RANK: { error: number; warning: number; note: number };
/** Scale below which a shrink is a warning rather than a note (0.9). */
export declare const SCALE_WARN: number;
/** Spread across pages' scales that counts as inconsistent (0.05). */
export declare const SCALE_SPREAD: number;

/** Run every lint rule over one document's measurements (pure). */
export declare function lintDocument(ctx: LintContext): LintReport;
/** Totals across a lint run. */
export declare function summarizeLint(reports: LintReport[]): { errors: number; warnings: number; notes: number; ok: boolean };
/** A document that could not be converted, in lint-report shape. */
export declare function failureReport(input: string, message?: string): LintReport;
/** 0 clean, 1 findings that matter (`strict` also fails on warnings). */
export declare function lintExitCode(reports: LintReport[], opts?: { strict?: boolean }): 0 | 1;
/** Human-readable lint report (pure). */
export declare function formatLintReport(
  reports: LintReport[],
  opts?: { qualityLine?: (q: QualitySummary) => string }
): string;

/** Because the audit is opt-in, not always present. */
export interface A11yAudit {
  lang: string | null;
  h1Count: number;
  headingTotal: number;
  headingSkips: { from: string; to: string }[];
  imageTotal: number;
  missingAltCount: number;
  missingAlt: { src: string }[];
  controlTotal: number;
  unlabeledCount: number;
  unlabeled: string[];
  linkTotal: number;
  genericCount: number;
  genericLinks: { text: string }[];
  tableTotal: number;
  headerlessCount: number;
  headerlessTables: string[];
  lowContrastCount: number;
  lowestContrast: { describe: string; ratio: number; large: boolean } | null;
  lowContrast: { el: string; ratio: number; large: boolean }[];
}

/** One scanned PDF stream with its buckets, for `colophon bytes`. */
export interface ByteKindRollup {
  bytes: number;
  objects: number;
  largest: { num: number; kind: string; bytes: number; width: number | null; height: number | null; declaredBytes: number | null } | null;
  examples: Array<{ num: number; kind: string; bytes: number; width: number | null; height: number | null; declaredBytes: number | null }>;
}

/** Where in the produced PDF the bytes went (pure; no decompression). */
/** Accounting from the --minify size pass (same document, smaller file). */
export interface MinifyStats {
  /** Bytes of the input PDF. */
  bytesBefore: number;
  /** Bytes of the rewritten PDF. */
  bytesAfter: number;
  /** Dictionaries packed into object streams. */
  objectsPacked: number;
  /** /Type /ObjStm streams written. */
  objectStreams: number;
  /** Streams that lost an unfiltered state and gained /FlateDecode. */
  streamsRecompressed: number;
  /** Their on-disk bytes before and after recompression. */
  streamBytesBefore: number;
  streamBytesAfter: number;
}

export declare const OBJSTM_MAX_OBJECTS: number;
export declare const OBJSTM_MAX_BYTES: number;
export declare const MINIFY_LEVEL: number;
export declare function minifyPdf(src: Buffer | Uint8Array): { pdf: Buffer; stats: MinifyStats };

export interface ByteAudit {
  totalBytes: number;
  byKind: Record<string, ByteKindRollup>;
  structureBytes: number;
  structureObjects: number;
  streams: Array<{ num: number; kind: string; bytes: number; width: number | null; height: number | null; declaredBytes: number | null }>;
  pageCount: number | null;
  objectCount: number;
}

export declare const BYTE_KINDS: string[];
export declare function classifyStream(dict: string): string;
/** Audit the produced PDF's bytes from a Buffer (pure, zero-dep). */
export declare function auditPdfBytes(buf: Buffer | Uint8Array): ByteAudit;
/** Human-readable size audit (pure). */
export declare function formatBytesReport(
  reports: Array<{
    input: string | null;
    ok: boolean;
    error?: string;
    totalBytes?: number;
    pages?: number | null;
    mode?: string | null;
    audit?: ByteAudit;
  }>,
  opts?: { kbLine?: (n: number) => string }
): string;
/** One section measured for the page it would be printed on, without printing. */
export interface SectionMeasurement {
  id: string;
  title: string | null;
  /** Measured DOM height at the print column width (px). */
  heightPx: number;
  /** Real content width, scrollWidth included (px). */
  widthPx: number;
  /** Combined shrink the printer would start from. */
  scaleUsed: number;
  /** Shrink the width bound alone implies (1 when the content fits). */
  widthScaleUsed: number;
  contentHeightPx: number;
  usableHeightPx: number;
  lastBlockKind: 'heading' | 'text' | 'figure' | 'table' | null;
  brokenImages: SourceAssetRef[];
  /** Rendered path for preview, or null when no screenshot was taken. */
  shot: string | null;
  /** Page-layout inspector snapshot when `collectInspector: true`. */
  inspector?: Record<string, unknown> | null;
}

/** Measure every section without printing anything. */
export declare function measureSections(
  browser: import('playwright').Browser,
  templateHtml: string,
  sections: Array<{ html: string; id: string; title?: string | null; prelude?: boolean }>,
  geo: ReturnType<typeof resolveGeometry>,
  options?: ConvertOptions & { shotDir?: string; collectInspector?: boolean }
): Promise<SectionMeasurement[]>;

/**
 * In-page block measurement shared by the printer and the preview: height,
 * real content width, last block kind, failed images. Serialized into
 * page.evaluate, so it takes one serializable argument.
 */
export declare function measureBlockInPage(rootSelector?: string): {
  h: number;
  w: number;
  lastBlockKind: 'heading' | 'text' | 'figure' | 'table' | null;
  brokenImages: SourceAssetRef[];
};

/** Default port for `colophon preview`. */
export declare const PREVIEW_DEFAULT_PORT: number;
/** Sheet size in CSS px (96/inch) for a resolved geometry. */
export declare function sheetSizePx(geo: ReturnType<typeof resolveGeometry>): { w: number; h: number };
/** Content type for a served preview file (by extension, never sniffed). */
export declare function contentTypeFor(file: string): string;
/** The preview page (vanilla JS, no external scripts). Pure. */
export declare function previewPage(opts?: { title?: string }): string;

/** The JSON report the preview page renders. */
export interface PreviewReport {
  input: string;
  layout: 'section' | 'flow';
  strategy: SectionDetection['strategy'];
  confidence: number;
  background: string;
  contentMaxWidth: number;
  geometry: ReturnType<typeof resolveGeometry>;
  sheet: { w: number; h: number };
  quality: QualitySummary;
  qualityLine: string;
  pages: Array<PageQuality & { title: string | null; heightPx: number; shot: string | null }>;
  findings: LintFinding[];
  summary: { errors: number; warnings: number; notes: number; ok: boolean };
  inspector: InspectorReport;
  generatedAt: string;
}

/** Measure one document for preview (same path as convert, up to printing). */
export declare function buildPreviewReport(
  options: ConvertOptions & { input: string; shotDir?: string; teaser?: number }
): Promise<PreviewReport>;

/** Start the local preview server; `close()` stops it and its browser. */
export declare function createPreviewServer(
  options: ConvertOptions & { input: string; port?: number; shotDir?: string; tracePath?: string }
): Promise<{
  url: string;
  port: number;
  refresh(why?: string): Promise<void>;
  close(): Promise<void>;
  report(): PreviewReport | null;
  trace(): LayoutTrace | null;
  traceError(): string | null;
}>;

/** Box in sheet-page CSS pixels (96/inch). */
export interface InspectorBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface InspectorBoxes {
  units: 'px';
  dpi: 96;
  page: InspectorBox;
  margin: { top: number; right: number; bottom: number; left: number };
  marginBoxes: { top: InspectorBox; right: InspectorBox; bottom: InspectorBox; left: InspectorBox };
  content: InspectorBox;
}

export interface InspectorElement {
  page: number;
  sectionId: string | null;
  selector: string;
  descriptor: string | null;
  tag: string;
  id: string | null;
  role: string | null;
  className: string;
  depth: number;
  text: string;
  pdfTag: string | null;
  semantic: boolean;
  order: number | null;
  layoutBox: InspectorBox;
  sheetBox: InspectorBox;
  flags: {
    overflowX: boolean;
    overflowY: boolean;
    amountX: number;
    amountY: number;
    clipX: boolean;
    clipY: boolean;
    sheetClipX: boolean;
    sheetClipY: boolean;
    fixed: boolean;
    brokenImage: boolean;
  };
  image: { src: string | null; alt: string | null; hasAlt?: boolean; broken?: boolean } | null;
}

export interface InspectorBreakDecision {
  type: string;
  page: number;
  atY?: number;
  scale?: number;
  count?: number;
  reason: string;
}

export interface InspectorPage {
  index: number;
  page: number;
  sectionId: string | null;
  title: string | null;
  shot: string | null;
  layout: 'section' | 'flow';
  fillRatio: number | null;
  scaleApplied: number;
  scaledFor: string | null;
  contentHeightPx: number | null;
  usableHeightPx: number | null;
  blankTailPx: number | null;
  underfilled: boolean | null;
  strandedHeading: boolean;
  lastBlockKind: string | null;
  keptTogether: boolean | null;
  boxes: InspectorBoxes;
  breaks: InspectorBreakDecision[];
  elements: InspectorElement[];
  overlays: {
    overflow: Array<Record<string, unknown>>;
    clipping: Array<Record<string, unknown>>;
  };
  snapshot: { total: number; truncated: boolean; rootWidth: number | null; rootHeight: number | null } | null;
}

export interface InspectorReadingOrderEntry {
  order: number;
  page: number;
  sectionId: string | null;
  selector: string;
  sourceTag: string;
  pdfTag: string;
  level: number | null;
  text: string;
  depth: number;
  sheetBox: InspectorBox;
}

export interface LinkedFindingNode {
  selector: string | null;
  tag: string | null;
  page: number | null;
  sectionId: string | null;
  sheetBox: InspectorBox | null;
  text: string | null;
  pdfTag: string | null;
}

export interface InspectorFinding extends LintFinding {
  node?: LinkedFindingNode | null;
  nodes?: LinkedFindingNode[];
}

export interface InspectorReport {
  schema: 'colophon-layout-inspector';
  version: '1.0';
  input: string | null;
  layout: 'section' | 'flow';
  units: 'px';
  sheet: { w: number; h: number };
  geometry: ReturnType<typeof resolveGeometry> | Record<string, unknown>;
  boxes: {
    page: InspectorBox;
    margin: { top: number; right: number; bottom: number; left: number };
    marginBoxes: { top: InspectorBox; right: InspectorBox; bottom: InspectorBox; left: InspectorBox };
    content: InspectorBox;
  };
  pages: InspectorPage[];
  readingOrder: InspectorReadingOrderEntry[];
  sourceToPage: Array<{
    selector: string;
    page: number;
    sectionId: string | null;
    title: string | null;
    tag: string;
    pdfTag: string | null;
    order: number | null;
    sheetBox: InspectorBox;
  }>;
  findings: InspectorFinding[];
  summary: {
    pages: number;
    elements: number;
    readingOrder: number;
    overflow: number;
    clipping: number;
    findings: number;
    errors: number;
    warnings: number;
    notes: number;
  };
  quality?: QualitySummary;
  qualityLine?: string;
}

export interface LayoutTrace extends Omit<InspectorReport, 'schema'> {
  schema: 'colophon-layout-trace';
  product: { name: string; package: string; version: string };
}

export declare const INSPECTOR_SCHEMA: 'colophon-layout-inspector';
export declare const INSPECTOR_TRACE_SCHEMA: 'colophon-layout-trace';
export declare const INSPECTOR_VERSION: '1.0';
export declare const INSPECTOR_MAX_ELEMENTS: number;
export declare function buildPageBoxes(geo: Record<string, unknown>): InspectorBoxes;
export declare function predictedPdfTag(tag: string, role?: string | null): string | null;
export declare function headingLevel(tag: string): number | null;
export declare function collectInspectorInPage(spec?: { rootSelector?: string; maxElements?: number }): Record<string, unknown>;
export declare function linkFindings(findings: LintFinding[], pages: InspectorPage[]): InspectorFinding[];
export declare function buildInspectorReport(input: Record<string, unknown>): InspectorReport;
export declare function buildLayoutTrace(source: Record<string, any> | InspectorReport): LayoutTrace;
export declare function formatLayoutTrace(source: Record<string, any> | InspectorReport | LayoutTrace): string;
export declare function traceFileName(input: string): string;
export declare function writeLayoutTrace(source: Record<string, any> | InspectorReport, outPath: string): { path: string; trace: LayoutTrace };

/** In-page source audit, serialized into page.evaluate by the pipeline. */
export declare function auditSourceInPage(): {
  printCss: SourceAudit['printCss'];
  fixedElements: string[];
  viewportClamps: string[];
  brokenImages: SourceAssetRef[];
  imageCount: number;
};

/** Default listen port for `colophon serve`. */
export declare const SERVE_DEFAULT_PORT: number;
/** Largest accepted JSON body for a serve job (bytes). */
export declare const MAX_BODY_BYTES: number;
/** Jobs a single tenant may hold at once. */
export declare const MAX_JOBS_PER_TENANT: number;
/** Most concurrent SSE event streams one tenant may hold open. */
export declare const MAX_EVENT_STREAMS_PER_TENANT: number;
/** Design options a serve client may set; server policy is never client-set. */
export declare const ALLOWED_JOB_OPTIONS: string[];
/** Validator path keys clients may not set (server-configured; rejected with 400). */
export declare const CLIENT_FORBIDDEN_JOB_OPTIONS: readonly string[];

/** Parse `COLOPHON_KEYS` (`key:tenant,key2:tenant2`) into a key → tenant map (legacy `TYMPAN_KEYS` also read). */
export declare function parseApiKeys(spec: string): Map<string, string>;
/** Authorize a request by its headers (timing-safe; pure). */
export declare function authorize(
  headers: Record<string, string | string[] | undefined>,
  keys: Map<string, string>,
  hashedKeys?: Map<string, string>
): { ok: true; tenant: string } | { ok: false; reason: string };
/**
 * Validate a job request body. A `path`/`file` submission is refused by name,
 * and server-owned options (`offline`, `allowNet`) are dropped, not honored.
 */
export declare function validateJobRequest(
  body: unknown
): { ok: true; input: { kind: 'html' | 'url'; value: string }; options: Record<string, unknown> } | { ok: false; status: number; error: string };
/** The public view of a job: no tenant, no filesystem paths. */
export declare function publicJob(job: object, baseUrl?: string): object;
/** A bounded FIFO queue with a worker pool (pending + running is the bound). */
export declare function createJobQueue(opts: {
  concurrency?: number;
  run: (job: { id: string; status: string; [k: string]: unknown }) => Promise<unknown>;
  maxQueued?: number;
}): {
  enqueue(job: object): boolean;
  idle(): Promise<void>;
  stats(): { queued: number; active: number };
};

export interface ServeJob {
  id: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
  report?: {
    pages: number | null;
    sizeBytes: number | null;
    qualityLine: string | null;
    quality: QualitySummary | null;
    verification?: { ok: boolean } | null;
    profile?: string | null;
    standards?: {
      tagged: { applied: true; lang: string | null } | null;
      pdfa: { applied: true; part: string | null; conformance: string | null; profile: string | null } | null;
      pdfa4: {
        applied: true;
        claim: string | null;
        part: string | null;
        rev: string | null;
        conformance: string | null;
        profile: string | null;
        flavour: string | null;
      } | null;
      tagged2: { applied: true; lang: string | null } | null;
      print: Record<string, unknown> | null;
      einvoice: Record<string, unknown> | null;
    } | null;
    standardsValidation?: Record<string, unknown> | null;
    claims?: Array<Record<string, unknown>>;
    verdict?: Record<string, unknown> | null;
    pdfa4?: Record<string, unknown> | null;
    tagged2?: Record<string, unknown> | null;
    artifacts?: {
      pdf: { sha256: string; bytes: number; pages: number };
      receipt: { sha256: string; bytes: number };
      proof: { sha256: string; bytes: number };
    } | null;
  };
  pdfUrl?: string;
  receiptUrl?: string;
  proofUrl?: string;
}

/** Start the conversion API server. */
export declare function createServeServer(options?: {
  port?: number;
  host?: string;
  keys?: Map<string, string>;
  concurrency?: number;
  ttlMs?: number;
  maxJobsPerTenant?: number;
  maxBodyBytes?: number;
  maxEventStreamsPerTenant?: number;
  offline?: boolean;
  stateDir?: string;
  workdir?: string;
  convertImpl?: typeof convert;
  targetFill?: number;
  validatorPath?: string;
  facturxValidatorPath?: string;
  pdfxValidatorPath?: string;
  validatorTimeoutMs?: number;
}): Promise<{
  url: string;
  port: number;
  jobs: Map<string, ServeJob>;
  stats(): { queued: number; active: number; jobs: number; tenants: number };
  queue(): ReturnType<typeof createJobQueue>;
  meter(tenant?: string): Record<string, unknown>;
  close(): Promise<void>;
}>;
/** Retention and concurrency policy a deploy is promising. */
export declare function servePolicy(options?: object): {
  concurrency: number;
  ttlMs: number;
  maxJobsPerTenant: number;
  maxBodyBytes: number;
  maxEventStreamsPerTenant: number;
  offline: boolean;
  stateDir: string | null;
};
/** Resolved geometry for a job's options. */
export declare function jobGeometry(options?: ConvertOptions): ReturnType<typeof resolveGeometry>;

/** True when the argument is a glob pattern rather than a literal path. */
export declare function isGlobPattern(value: string): boolean;
/** True when the argument is a URL (never a path, never a pattern). */
export declare function isUrlInput(value: string): boolean;
/** Match a glob pattern (`*`, `?`, `[...]`, `**`) against one path. */
export declare function matchGlob(pattern: string, candidate: string): boolean;
/** Expand one pattern to sorted absolute file paths (`[]` when nothing matches). */
export declare function expandGlob(pattern: string, cwd?: string): string[];
/** Expand a CLI input list: URLs verbatim, paths resolved, globs in place. */
export declare function expandInputs(
  args: string[],
  options?: { cwd?: string }
): { inputs: string[]; unmatched: string[] };

/** Flag/value parser behind the CLI (pure). */
export declare function parseArgv(
  argv: string[],
  spec?: { valued?: string[]; repeatable?: string[]; boolean?: string[] }
): {
  positionals: string[];
  errors: string[];
  has(name: string): boolean;
  value(name: string): string | undefined;
  list(name: string): string[];
};

export interface FingerprintComparison {
  ok: boolean;
  reason: string | null;
  cells: number;
  differing: number;
  diffRatio: number;
  meanDelta: number;
  maxDelta: number;
  /** Per-cell flags (1 = different); present only when requested. */
  mask?: Array<0 | 1> | null;
}

/**
 * Compare two RGB fingerprints (flat arrays, 3 bytes per cell). Pure.
 * `ok` means the share of differing cells is within `tolerance` (default 2%).
 */
export declare function compareFingerprints(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  options?: { tolerance?: number; cellThreshold?: number; channels?: number; mask?: boolean }
): FingerprintComparison;

/** Row bands (shares of page height) that contain differing cells. Pure. */
export declare function diffBands(
  mask: Array<0 | 1> | null,
  gridWidth: number
): Array<{ top: number; bottom: number }>;
export declare const DIFF_SCALE: number;
export declare const DIFF_GAP: number;

/** Fingerprint grid for a page, preserving its aspect. */
export declare function fingerprintSize(w: number, h: number, width?: number): { w: number; h: number };
/** Stable per-input baseline directory name. */
export declare function goldenSlug(input: string): string;
/** Baseline file name for a 1-based page number. */
export declare function goldenPageName(n: number): string;
export declare const DEFAULT_TOLERANCE: number;
export declare const CELL_THRESHOLD: number;
export declare const FINGERPRINT_WIDTH: number;

export interface GoldenPageResult {
  page: number;
  ok: boolean;
  status: 'created' | 'updated' | 'match' | 'diff' | 'missing' | 'geometry-changed';
  file: string;
  grid: string;
  diffRatio?: number;
  differing?: number;
  cells?: number;
  meanDelta?: number;
  maxDelta?: number;
  baseline?: string;
  error?: string;
  /** Side-by-side review PNG written for this differing page (`--diff`). */
  diffFile?: string | null;
  /** Where on the sheet the change is, as shares of the page height. */
  diffBands?: Array<{ top: number; bottom: number }> | null;
}

export interface GoldenReport {
  ok: boolean;
  updated: boolean;
  /** True when the run was asked to write side-by-side review images. */
  diff: boolean;
  tolerance: number;
  goldenDir: string;
  entries: Array<{ input: string; ok: boolean; error: string | null; stale: string[]; pages: GoldenPageResult[] }>;
}

/** Pixel-golden regression: convert, fingerprint every page, compare with baselines. */
export declare function goldenTest(
  inputs: string[],
  options?: ConvertOptions & {
    goldenDir?: string;
    update?: boolean;
    tolerance?: number;
    keepDir?: string;
    fingerprintWidth?: number;
    /** Write a side-by-side PNG (baseline | current | differing cells). */
    diff?: boolean;
    /** Where those go (default `<goldenDir>/diff/<input>`). */
    diffDir?: string;
  }
): Promise<GoldenReport>;

/** Human-readable golden report (pure). */
export declare function formatGoldenReport(report: GoldenReport): string;

/* ------------------------------------------------------- brand & profiles */

export declare const PRODUCT: 'colophon';
export declare const PRODUCT_NAME: 'Colophon';
export declare const PACKAGE_NAME: string;
export declare const VERSION: string;
export declare const PRODUCER: string;
export declare const RECEIPT_SCHEMA_VERSION: string;
export declare function env(name: string): string | undefined;

export type ProfileName =
  | 'web'
  | 'document'
  | 'accessible'
  | 'archive'
  | 'archive4'
  | 'archive4e'
  | 'accessible2'
  | 'print'
  | 'einvoice';
export declare const PROFILES: Record<ProfileName, Partial<ConvertOptions>>;
export declare const PROFILE_NAMES: ProfileName[];
export declare function profileDefaults(name: ProfileName): Partial<ConvertOptions>;
export declare function applyProfile<T extends ConvertOptions>(name: ProfileName | '' | undefined, options?: T): T;

export type PresetName = 'deck' | 'report' | 'book' | 'invoice' | 'contract';
export declare const PRESETS: Record<PresetName, Partial<ConvertOptions> & { footerFromTitle?: boolean }>;
export declare const PRESET_NAMES: PresetName[];
export declare function presetDefaults(name: PresetName): Partial<ConvertOptions>;
export declare function applyPreset<T extends ConvertOptions>(name: PresetName | '' | undefined, options?: T): T;

/* --------------------------------------------------- page-budget fitting */

export declare const FIT_FLOOR: number;
export declare const FIT_LADDER: readonly number[];
export declare const FIT_STRATEGIES: readonly FitStrategy[];
export declare const DEFAULT_FIT_SLOT: string;
export declare const MAX_FIT_ATTEMPTS: number;
export declare function prepareFit(
  fit: ConvertOptions['fit'] | null | undefined,
  maxPages?: number | null
): { alternateTemplate: string | null; slot: string; template: string | null };
export declare function buildCandidates(spec: {
  initialLayout: 'section' | 'flow';
  hasAlternate?: boolean;
}): Array<{ strategy: FitStrategy; scale: number; layout: 'flow'; template: 'primary' | 'alternate' }>;
export declare function pickBestAttempt(attempts: Array<{ pages: number; fits?: boolean }>): number;
export declare function overflowReasons(spec: {
  layout: 'section' | 'flow';
  sections: Array<{ id?: string | null; title?: string | null }>;
  maxPages: number;
  floorReached?: boolean;
  analysis?: { pages?: unknown[] } | null;
  mapped?: Array<number | null> | null;
  tocPages?: number;
}): FitOverflowReason[];
export declare function buildFitRecord(spec: {
  budget: number;
  initialLayout: 'section' | 'flow';
  attempts: FitAttempt[];
  chosen?: FitAttempt | null;
  skipped?: Array<{ strategy: string; reason: string }>;
  overflow?: FitOverflowReason[];
}): FitPlan;

/* ------------------------------------------------------------ receipts */

export interface ReceiptCheck {
  id: string;
  ok: boolean | null;
  detail: string;
}

export interface ReceiptWarning {
  code: string;
  count?: number;
  message: string;
}

export interface RenderReceipt {
  schemaVersion: string;
  receiptId: string;
  product: { name: string; product: 'colophon'; package: string; version: string };
  engine: { name: 'playwright-chromium'; playwright: string | null; chromium: string };
  status: 'passed' | 'failed' | 'unverified';
  profile: ProfileName;
  layout: 'section' | 'flow' | null;
  pageHeader?: string | null;
  pageHeaderSkipFirst?: boolean;
  pageFooter?: string | null;
  input: { label: string | null; contentHash: string | null };
  output: { file: string; sha256: string; bytes: number; pages: number };
  standards: {
    tagged: { applied: true; lang: string | null } | null;
    pdfa: { applied: true; part: string | null; conformance: string | null; profile: string | null } | null;
    pdfa4?: Record<string, unknown> | null;
    tagged2?: Record<string, unknown> | null;
    print?: Record<string, unknown> | null;
    einvoice?: Record<string, unknown> | null;
  };
  standardsValidation?: StandardsValidation | null;
  preflight?: PrintPreflight | null;
  quality: {
    pages: number;
    targetFill: number;
    meanFill: number;
    minFill: number;
    underfilledPages: number;
    strandedHeadings: number;
    splitKeepTogether: number;
    shrunkPages: number;
  } | null;
  pageBudget: { max: number; pages: number; ok: boolean } | null;
  /** Bundle provenance when the receipt came from bundle()/replay(); null otherwise. */
  bundle: ReceiptBundleInfo | null;
  checks: ReceiptCheck[];
  warnings: ReceiptWarning[];
  verification: ConvertResult['verification'] | null;
  deterministic: { epoch: string; contentHash: string | null };
  renderedAt: string;
}

export interface ReceiptVerificationCheck {
  id: string;
  ok: boolean;
  detail: string;
}

export interface ReceiptVerification {
  ok: boolean;
  receiptId: string | null;
  expectedReceiptId: string | null;
  pdfSha256: string | null;
  status: 'passed' | 'failed' | 'unverified' | null;
  checks: ReceiptVerificationCheck[];
  errors: string[];
}

export declare const PROOF_PAGE_SIZE: [number, number];
export declare function sha256Hex(value: string | Uint8Array): string;
export declare function buildReceipt(result: ConvertResult, meta?: { input?: string; renderedAt?: string }): RenderReceipt;
export declare function writeReceipt(
  result: ConvertResult,
  meta: { input?: string; renderedAt?: string } | undefined,
  outPath: string
): { path: string; receipt: RenderReceipt };
export declare function verifyReceipt(
  receipt: unknown,
  pdfBytes: Uint8Array | string
): ReceiptVerification;
export declare function buildProofSheetPdf(receipt: RenderReceipt): Promise<Uint8Array>;
export declare function writeProofSheet(
  result: ConvertResult,
  meta: { input?: string; renderedAt?: string } | undefined,
  outPath: string,
  receipt?: RenderReceipt | null
): Promise<{ path: string; receipt: RenderReceipt; bytes: number }>;
export declare function applyPageBudget<T extends { ok: boolean }>(
  verification: T,
  maxPages: number | null | undefined
): T & { pageBudget?: { max: number; pages: number; ok: boolean } };

/* ------------------------------------------------------------- bundles */

export interface ReceiptBundleInfo {
  format: string | null;
  formatVersion: number | null;
  bundleHash: string | null;
  sourceHtmlSha256: string | null;
  expectedPdfSha256: string | null;
  engineMatch: boolean;
  ok: boolean;
  matches: { pdf: boolean; bytes: boolean; pages: boolean; receipt: boolean } | null;
}

export interface BundleExpectation {
  pdfSha256: string;
  pdfBytes: number;
  pages: number;
  receiptId: string;
  contentHash?: string;
}

export interface BundleActual {
  pdfSha256: string;
  pdfBytes: number;
  pages: number;
  receiptId: string;
  contentHash: string | null;
}

export interface BundleInfo {
  format: string;
  formatVersion: number;
  bundleHash: string;
  sourceHtmlSha256: string;
  sourceLabel: string;
  expected: BundleExpectation;
  actual: BundleActual;
  matches: { pdf: boolean; bytes: boolean; pages: boolean; receipt: boolean };
  engineMatch: boolean;
  engineProblems?: string[];
  browserMismatch?: boolean;
  ok: boolean;
  path: string;
}

export interface BundleResult extends ConvertResult {
  bundle: BundleInfo;
}

export interface BundleOptions extends ConvertOptions {
  /** Bundle path (default `<input>.colophon.json`). */
  bundleOut?: string;
}

export interface ReplayOptions {
  /** Replay PDF output path (default: bundle.json -> bundle.pdf). */
  out?: string;
  /** Override email variant path when the bundle used email: true. */
  emailOut?: string;
  /** Render even when runtime pins differ; result is marked bundle.ok:false. */
  allowEngineMismatch?: boolean;
}

export declare const BUNDLE_FORMAT: 'colophon-bundle';
export declare const BUNDLE_FORMAT_VERSION: 1;
export declare const BUNDLE_EXTENSION: '.colophon.json';
export declare const MAX_BUNDLE_BYTES: number;
export declare const MAX_SOURCE_HTML_BYTES: number;
export declare function stableStringify(value: unknown): string;
export declare function computeBundleHash(bundle: object): string;
export declare function defaultBundlePath(input: string, cwd?: string): string;
export declare function defaultReplayPath(bundlePath: string): string;
export declare function validateBundle(bundle: unknown): { ok: boolean; errors: string[] };
export declare function loadBundle(bundlePath: string): Record<string, unknown>;
export declare function assertEngineCompatible(
  bundle: Record<string, any>,
  options?: { allowEngineMismatch?: boolean }
): { compatible: boolean; problems: string[]; current: { colophon: string; playwright: string | null } };
export declare function bundle(input: string, options?: BundleOptions): Promise<BundleResult>;
export declare function replay(bundlePath: string, options?: ReplayOptions): Promise<BundleResult>;

export default convert;

/* ------------------------------------------------ additional public exports */

export declare function resolveOutputs(
  inputPath: string,
  options?: { out?: string; emailOut?: string }
): { master: string; email: string };

export declare const PAGE_GEOMETRY: {
  a4: { W: number; H: number };
  letter: { W: number; H: number };
};
export declare const DEFAULT_MARGINS: { top: number; bottom: number; left: number; right: number };
export declare function cssColorToRgb(css: string): { r: number; g: number; b: number } | null;

export declare function detectSectionsInPage(selector?: string | null): SectionDetection;
export declare function capturePreludeInPage(): { html: string; title: string | null; [key: string]: unknown } | null;
export declare function withPrelude(
  sections: SectionDetection['sections'],
  prelude: { html: string; title?: string | null; id?: string } | null
): SectionDetection['sections'];
export declare function describeDetection(detection: SectionDetection): string;
export declare function cleanBodyHtmlInPage(): string;
export declare function collectVisibleRunsInPage(opts?: { excludeNav?: boolean; excludeFixed?: boolean; rootCount?: number | null }): string[];
export declare function compactText(s: string): string;
export declare function describeAssets(assets: { missing: { type: string; url: string; local: boolean }[]; fonts: string[]; undescribed?: number } | null): string[];
export declare function applyResourceCheck<T extends { ok: boolean } | null>(
  verification: T,
  resources: { missing: { type: string; url: string; local: boolean }[]; fonts: string[]; undescribed?: number; printHidden?: string[] } | null,
  allowMissing?: boolean,
  needsDescriptions?: boolean
): T;

export declare const CONTRAST_NORMAL: number;
export declare const CONTRAST_LARGE: number;
export declare function auditAccessibilityInPage(): A11yAudit;
export declare function a11yFindings(
  a11y: Partial<A11yAudit> | null | undefined
): Array<{ rule: string; severity: string; message: string }>;

export declare const PDF_UA_VERSION: '1';
export declare const PDF_A_PART: '2';
export declare const PDF_A_CONFORMANCE: 'B';
export declare function loadSrgbProfile(): Buffer;
export declare function buildTaggedXmp(opts?: Record<string, unknown>): string;
export declare function applyStandardsTail(
  doc: import('pdf-lib').PDFDocument,
  opts?: Record<string, unknown>
): { pdf2: Record<string, unknown> } | null;
export declare function inspectTagged(bytes: Buffer | Uint8Array | string): {
  structTreeRoot: boolean;
  markInfo: boolean;
  lang: string | null;
  displayDocTitle: boolean;
  uaId: string | null;
  xmpProducer: string | null;
  outputIntent: boolean;
  pdfaid: string | null;
  pdfaConformance: string | null;
  tagged: boolean;
  version: string | null;
  pdf2Header: boolean;
  pdfaRev: string | null;
  uaRev: string | null;
  pdf2Namespace: boolean;
  embeddedFileCount: number;
  afRelationshipCount: number;
  associatedFileCount: number;
  structureDestinationCount: number;
  noteCount: number;
  formulaCount: number;
};

export declare const PDF2_VERSION: '2.0';
export declare const PDF2_HEADER: string;
export declare const PDF2_NAMESPACE: string;
export declare const PDF_A4_PART: '4';
export declare const PDF_A4_REV: '2020';
export declare const PDF_A4F_CONFORMANCE: 'F';
export declare const PDF_A4E_CONFORMANCE: 'E';
export declare const PDF_UA2_VERSION: '2';
export declare const PDF_UA2_REV: '2024';
export declare const AF_RELATIONSHIPS: readonly string[];
export declare const ENGINEERING_MODEL_FORMATS: Readonly<
  Record<'.u3d' | '.prc', { extension: string; subtype: 'U3D' | 'PRC'; mimeType: string }>
>;
export declare const MAX_ENGINEERING_MODELS: number;
export declare const MAX_ENGINEERING_MODEL_BYTES: number;
export declare function collectPdf2SourceInPage(): {
  math: Array<Record<string, unknown>>;
  notes: Array<Record<string, unknown>>;
  models: Array<{
    index: number;
    id: string | null;
    describe: string;
    src: string;
    description: string | null;
    name: string | null;
    data: string | null;
  }>;
};
export declare function inlineEngineeringModelsInPage(
  models: Array<{ name: string; data: string }>
): number;
export declare function normalizeMathMlText(math: Record<string, unknown>): string | null;
export declare function normalizeAttachments(list: AttachmentInput[] | null | undefined): Array<Required<AttachmentInput>>;
export declare function engineeringModelFormat(name: string): {
  extension: string;
  subtype: 'U3D' | 'PRC';
  mimeType: string;
} | null;
export declare function normalizeEngineeringModels(
  list: EngineeringModelInput[] | null | undefined
): NormalizedEngineeringModel[];
export declare function resolveEngineeringModels(
  list: Array<EngineeringModelInput & { path?: string }> | null | undefined,
  io?: {
    baseDir?: string | null;
    maxBytes?: number;
    stat?: (p: string) => { isFile?: () => boolean; size: number };
    read?: (p: string) => Buffer | Uint8Array;
    realpath?: (p: string) => string;
  }
): NormalizedEngineeringModel[];
export declare function normalizePdf2Options(options?: ConvertOptions): {
  pdfa4: boolean;
  pdfa4Conformance: '4' | '4e' | '4f' | null;
  tagged2: boolean;
  attachments: Array<Required<AttachmentInput>>;
};
export declare function readPdfVersion(bytes: Buffer | Uint8Array): string | null;
export declare function setPdf2Header(bytes: Buffer | Uint8Array): Buffer;
export declare function applyPdf2Tail(doc: import('pdf-lib').PDFDocument, opts?: Record<string, unknown>): Record<string, unknown>;
export declare function inspectEngineeringContent(doc: import('pdf-lib').PDFDocument): {
  streams: Array<string | null>;
  annotations: string[];
  issues: string[];
};
export declare function applyPdf2Destinations(doc: import('pdf-lib').PDFDocument): {
  destinations: number;
  structureDestinations: number;
  missing: number;
};
export declare function checkPdf2Structure(
  doc: import('pdf-lib').PDFDocument,
  opts?: Record<string, unknown>,
  extra?: Record<string, unknown>
): { ok: boolean; findings: StandardsPreflightFinding[]; structure: Record<string, unknown> };

export declare const VALIDATOR_NAME: string;
export declare const DEFAULT_VALIDATOR_TIMEOUT_MS: number;
export declare function resolveValidatorCommand(options?: { validatorPath?: string }): string;
export declare function claimsForPdf2(pdf2: {
  pdfa4?: boolean;
  pdfa4Conformance?: '4' | '4e' | '4f' | null;
  tagged2?: boolean;
}): Array<{ claim: string; flavour: string }>;
export declare function parseVersionOutput(text: string): string | null;
export declare function parseVeraPdfXml(xml: string): Record<string, unknown>;
export declare function validateWithVeraPdf(
  file: string,
  claims: Array<{ claim: string; flavour: string }>,
  options?: { validatorPath?: string; validatorTimeoutMs?: number }
): {
  gate: 'fail-closed';
  ok: boolean;
  validator: { name: string; version: string | null; rawVersion: string | null };
  claims: StandardsClaimResult[];
  findings: StandardsFinding[];
  error: string | null;
};

export declare const STAMP_OPACITY: number;
export declare function placementFor(params: {
  center: { x: number; y: number };
  textWidth: number;
  size: number;
}): { x: number; y: number; size: number; rotateDegrees: number };
export declare function fontSizeFor(
  page: { width: number; height: number },
  unitWidth: number
): number;

export declare function launchOptions(options?: { executablePath?: string }): {
  executablePath: string;
  headless: true;
  args: string[];
};

export declare function downscaleImagesInPage(params: {
  maxW: number;
  quality: number;
}): { resized: number; skipped: number; failed: number; total: number };
export declare function mergeFooter(
  sections: SectionDetection['sections'],
  footerHtml: string | null
): SectionDetection['sections'];

export declare const DEFAULT_CONTENT_THRESHOLD: number;
export declare function verifyOutputs(
  result: { master: string; email?: string | null; detection: SectionDetection },
  options?: {
    probe?: string | RegExp;
    expectedPages?: number;
    sourceText?: string;
    contentCheck?: boolean;
    contentThreshold?: number;
  }
): Promise<{ ok: boolean; sectionCount: number; content?: ContentCompleteness; outputs: OutputVerification[] }>;
export declare function extractPages(file: string): Promise<string[]>;
export declare function probeRegex(probe: string | RegExp): RegExp;
export declare function matchProbe(text: string, probe: string | RegExp): boolean;
export declare function compareContentText(
  sourceText: string,
  pdfTexts: string[] | string,
  options?: { threshold?: number; maxMissing?: number }
): ContentCompleteness;

export declare function isPrivateTarget(host: string): boolean;
export declare function armRequestPolicy(
  page: import('playwright').Page,
  opts?: {
    offline?: boolean;
    allowNet?: string[];
    mainUrl?: string | null;
    onProgress?: (event: string, data: unknown) => void;
    resolver?: (host: string, opts?: unknown) => Promise<Array<{ address: string }>>;
  }
): { arm(): Promise<void>; unarm(): Promise<void>; blocked(): number };

export declare function measurePageBackgroundAndWidth(fallbackWidth: number): {
  background: string;
  contentWidth: number;
};
export declare function clampLoadWidth(w: number): number;
export declare function buildCleanTemplate(opts: { maxWidthPx: number; background?: string }): string;

export declare const STATE_VERSION: number;
export declare function hashKey(key: string): string;
export declare function keyFingerprint(hash: string): string;
export interface ServeState {
  dir: string;
  keysFile(): string;
  loadKeys(): Array<{ hash: string; tenant: string; createdAt: string }>;
  addKey(hash: string, tenant: string): boolean;
  revokeKey(hash: string): boolean;
  jobFile(id: string): string;
  loadJobs(): Array<Record<string, unknown>>;
  saveJob(job: Record<string, unknown>): void;
  dropJob(id: string): void;
  payloadPath(id: string, kind: string): string;
  payloadExists(id: string, kind: string): boolean;
  meterFile(): string;
  loadMeter(): { version: number; tenants: Record<string, Record<string, number>> };
  saveMeter(meter: { version: number; tenants: Record<string, Record<string, number>> }): void;
}
export declare function openServeState(dir: string): ServeState;
export declare function emptyMeterRow(): {
  submitted: number;
  succeeded: number;
  failed: number;
  pages: number;
  bytes: number;
  convertMs: number;
};
export declare function meterJobUpdate<T extends Record<string, number>>(
  row: T,
  job: { status?: string; startedAt?: string; finishedAt?: string },
  report: { pages?: number | null; sizeBytes?: number | null } | null | undefined
): T;

export declare function summarizeDoctor(
  checks: Array<{ required: boolean; ok: boolean; [key: string]: unknown }>
): { ok: boolean; failed: number };


export declare const ACID_SCHEMA: 'colophon-paged-media-acid';
export declare const ACID_CORPUS_VERSION: string;
export declare const ACID_CATEGORIES: Record<string, string>;
export declare const ACID_CATEGORY_NAMES: string[];
export declare const ACID_ZIP_BOMB_PLACEHOLDER: string;
export type AcidEngine = 'section' | 'flow';
export type AcidProfile =
  | 'web'
  | 'document'
  | 'accessible'
  | 'archive'
  | 'archive4'
  | 'accessible2'
  | 'print'
  | 'einvoice';
export interface AcidCheck {
  type:
    | 'text'
    | 'pattern'
    | 'minPages'
    | 'maxPages'
    | 'minBytes'
    | 'landscape'
    | 'imagesMin'
    | 'blockedMin'
    | 'blockedReasons'
    | 'tocStable'
    | 'standard';
  value?: string | number | boolean;
  flags?: string;
  pattern?: string;
  known?: string;
  description?: string;
}
export interface AcidCase {
  id: string;
  category: string;
  title: string;
  description: string;
  hazards: string[];
  engines: AcidEngine[];
  profile: AcidProfile;
  options: ConvertOptions & Record<string, unknown>;
  html: string;
  checks: AcidCheck[];
  planned?: boolean;
  plannedReason?: string;
}
export interface AcidCorpusManifest {
  schema: typeof ACID_SCHEMA;
  version: string;
  hash: string;
  cases: Array<Omit<AcidCase, 'html'> & { file: string }>;
}
export interface AcidCheckResult {
  type: string;
  value?: unknown;
  description?: string;
  known?: string;
  ok: boolean;
  detail: string;
}
export interface AcidCheckEvaluation {
  ok: boolean;
  checks: AcidCheckResult[];
  failed: AcidCheckResult[];
  failedKnown: number;
  failedUnexpected: number;
  knownGapOnly: boolean;
}
export interface AcidObservation {
  text?: string;
  pages?: number | null;
  bytes?: number;
  landscape?: boolean | null;
  images?: number;
  blocked?: number;
  blockedDetails?: Array<{ url?: string; reason?: string }>;
  toc?: Record<string, unknown> | null;
  standards?: Record<string, { applied?: boolean } | null | undefined>;
}
export interface AcidEnvironment {
  colophon: string;
  node: string;
  platform: string;
  os: string;
  playwright: { pinned: string | null; installed: string | null; exact: boolean };
  chromium: { available: boolean; version: string | null; executable: string | null; error: string | null };
  validator: {
    name: string;
    command: string | null;
    available: boolean;
    version: string | null;
    rawVersion: string | null;
    error: string | null;
  };
  facturxValidator?: {
    name: string;
    command: string | null;
    available: boolean;
    version: string | null;
    rawVersion: string | null;
    error: string | null;
  };
}
export interface AcidRun {
  runId: string;
  id: string;
  category: string;
  title: string;
  hazards: string[];
  engine: AcidEngine;
  profile: AcidProfile;
  planned: boolean;
  status: 'pass' | 'fail' | 'skip';
  reason: string | null;
  knownGap: boolean;
  checks: AcidCheckResult[];
  pages: number | null;
  bytes: number | null;
  durationMs: number;
}
export interface AcidScorecard {
  engine: AcidEngine;
  profile: AcidProfile;
  status: 'pass' | 'fail' | 'skip' | 'known-gaps';
  total: number;
  pass: number;
  fail: number;
  skip: number;
  knownGapFailures: number;
  unexpectedFailures: number;
  cases: Array<{ runId: string; id: string; status: 'pass' | 'fail' | 'skip'; knownGap: boolean; reason: string | null }>;
}
export interface AcidReport {
  schema: typeof ACID_SCORECARD_SCHEMA;
  schemaVersion: string;
  corpus: { schema: string; version: string; hash: string | null; cases: number | null };
  environment: AcidEnvironment;
  environmentPin: string;
  status: 'pass' | 'fail' | 'skip' | 'known-gaps';
  fatal: string | null;
  summary: {
    cases: number;
    pass: number;
    fail: number;
    skip: number;
    knownGapFailures: number;
    unexpectedFailures: number;
    status: string;
    byCategory: Record<
      string,
      { cases: number; pass: number; fail: number; skip: number; knownGapFailures: number; unexpectedFailures: number }
    >;
  };
  scorecards: AcidScorecard[];
  runs: AcidRun[];
}
export declare const ACID_SCORECARD_SCHEMA: 'colophon-acid-scorecard';
export declare const ACID_SCORECARD_VERSION: string;
export declare const ACID_ENGINES: AcidEngine[];
export declare const ACID_PROFILES: AcidProfile[];
export declare const ACID_PLANNED_PROFILES: AcidProfile[];
export declare const ACID_VALIDATOR_PROFILES: AcidProfile[];
export declare function buildAcidCorpus(): AcidCase[];
export declare function acidCorpusHash(cases: AcidCase[]): string;
export declare function materializeAcidHtml(caseDef: AcidCase): string;
export declare function acidCorpusManifest(cases?: AcidCase[]): AcidCorpusManifest;
export declare function writeAcidCorpus(dir: string): {
  dir: string;
  files: string[];
  count: number;
  version: string;
  hash: string;
  manifest: AcidCorpusManifest;
};
export declare function probeAcidValidator(options?: {
  validatorPath?: string;
  validatorTimeoutMs?: number;
}): AcidEnvironment['validator'];
export declare function probeAcidFacturxValidator(options?: {
  facturxValidatorPath?: string;
  validatorTimeoutMs?: number;
}): NonNullable<AcidEnvironment['facturxValidator']>;
export declare function collectAcidEnvironment(options?: {
  browser?: import('playwright').Browser;
  validatorPath?: string;
  facturxValidatorPath?: string;
  executablePath?: string;
}): Promise<AcidEnvironment>;
export declare function acidEnvironmentPin(environment?: Partial<AcidEnvironment> | Record<string, unknown>): string;
export declare function evaluateAcidChecks(checks?: AcidCheck[], observation?: AcidObservation): AcidCheckEvaluation;
export declare function buildAcidScorecard(input?: {
  runs?: AcidRun[];
  environment?: AcidEnvironment | Record<string, unknown>;
  corpus?: { schema?: string; version?: string; hash?: string | null; cases?: number | null };
  fatal?: string | null;
}): AcidReport;
export declare function formatAcidScorecard(report: AcidReport): string;
export declare function formatAcidReport(report: AcidReport): string;
export declare function writeAcidScorecard(
  report: AcidReport,
  opts?: { dir?: string; markdown?: string }
): { json: string | null; markdown: string | null; files: string[] };
export declare function acidExitCode(report: AcidReport | null | undefined, opts?: { strict?: boolean }): number;
export declare function runAcid(options?: {
  caseIds?: string[] | string;
  categories?: string[] | string;
  engines?: AcidEngine[] | string;
  profiles?: AcidProfile[] | string;
  limit?: number;
  validatorPath?: string;
  facturxValidatorPath?: string;
  pdfxValidatorPath?: string;
  keepDir?: string;
  executablePath?: string;
  browser?: import('playwright').Browser;
  onProgress?: (progress: {
    index: number;
    total: number;
    runId: string;
    caseId: string;
    engine: AcidEngine;
    profile: AcidProfile;
    status: 'pass' | 'fail' | 'skip';
    reason: string | null;
    knownGap: boolean;
    pages: number | null;
    bytes: number | null;
    durationMs: number;
  }) => void;
}): Promise<AcidReport>;


/* ------------------------------------------------ print (PDF/X) profile */

export declare const PDFX_STANDARDS: readonly string[];
export declare const PRINT_DEFAULT_PDFX: 'X-4';
export declare const PRINT_DEFAULT_BLEED_IN: number;
export declare const PRINT_MAX_BLEED_IN: number;
export declare const PRINT_MARK_MARGIN_PT: number;
export declare const PRINT_MAX_SPOT_COLORS: number;
export declare const PRINT_OUTPUT_INTENT: 'GTS_PDFX';
export declare const PRINT_XMP_NS: string;
export declare const SPOT_RGB_TOLERANCE: number;
export declare function normalizePdfxVersion(value: string): 'X-4' | 'X-6';
export declare function pdfxLabel(version: string): string;
export declare function validateIccProfileBytes(bytes: Buffer | Uint8Array): {
  channels: number;
  colorSpace: string;
};
export declare function parseSpotColor(entry: string | SpotColorInput): SpotColorSpec;
export declare function normalizeSpotColors(
  list: Array<string | SpotColorInput> | string | null | undefined
): SpotColorSpec[];
export declare function normalizePrintOptions(options?: ConvertOptions & Record<string, unknown>): {
  print: boolean;
  pdfx: 'X-4' | 'X-6' | null;
  standard: string | null;
  bleed: number;
  bleedPt: number;
  cropMarks: boolean;
  iccProfile: {
    base64: string;
    bytes: Buffer;
    name: string;
    description: string;
    channels: number;
    colorSpace: string;
  } | null;
  spotColors: SpotColorSpec[];
  impose: {
    mode: 'grid' | 'booklet';
    columns: number;
    rows: number;
    gutter: number;
    gutterPt: number;
    slotsPerSheet: number;
  } | null;
};
export declare function normalizeImposeOption(
  value: unknown
):
  | { mode: 'grid'; columns: number; rows: number }
  | { mode: 'booklet'; columns: 2; rows: 1 }
  | null;
export declare function planImposition(spec: {
  pageCount: number;
  pageWidth: number;
  pageHeight: number;
  impose: {
    mode: string;
    columns?: number;
    rows?: number;
    gutter?: number;
    gutterPt?: number;
    slotsPerSheet?: number;
  };
}): ImpositionPlan;
export declare function validateImpositionPlan(plan: unknown): string[];
export declare function buildPrintXmp(opts?: Record<string, unknown>): string;
export declare function rewriteSpotColors(
  buf: Buffer | Uint8Array,
  spotColors: SpotColorSpec[]
): { bytes: Buffer; rgbOperators: number; replacements: number; hits: number[] };
export declare function applyPrintTail(
  doc: import('pdf-lib').PDFDocument,
  spec: ReturnType<typeof normalizePrintOptions>,
  meta?: Record<string, unknown>
): Omit<PrintTailInfo, 'preflight'>;
export declare function checkPrintStructure(
  doc: import('pdf-lib').PDFDocument,
  spec: ReturnType<typeof normalizePrintOptions>,
  extra?: Record<string, unknown>
): PrintPreflight;

/* ----------------------------------------------- e-invoice (Factur-X) */

export declare const FACTURX_FILENAME: 'factur-x.xml';
export declare const FACTURX_VERSION: '1.0';
export declare const FACTURX_NAMESPACE: string;
export declare const FACTURX_PREFIX: 'fx';
export declare const FACTURX_MAX_XML_BYTES: number;
export declare const FACTURX_CONFORMANCE_LEVELS: readonly FacturxConformanceLevel[];
export declare const EINVOICE_PDFA_PART: '3';
export declare const EINVOICE_PDFA_CONFORMANCE: 'B';
export declare function isCrossIndustryInvoiceXml(xml: string): boolean;
export declare function inferFacturxConformance(
  xml: string
): { level: FacturxConformanceLevel; guideline: string } | null;
export declare function normalizeEinvoiceOptions(options?: ConvertOptions & Record<string, unknown>): {
  einvoice: boolean;
  xml: string | null;
  xmlBytes: number;
  fileName: string | null;
  version: string | null;
  conformance: FacturxConformanceLevel | null;
  guideline: string | null;
  afRelationship: string;
  mimeType: string;
  pdfaPart: string;
  pdfaConformance: string;
};
export declare function buildEinvoiceXmp(opts?: Record<string, unknown>): string;
export declare function applyEinvoiceTail(
  doc: import('pdf-lib').PDFDocument,
  spec: ReturnType<typeof normalizeEinvoiceOptions>,
  meta?: Record<string, unknown>
): Omit<EinvoiceTailInfo, 'preflight'>;
export declare function checkEinvoiceStructure(
  doc: import('pdf-lib').PDFDocument,
  spec: ReturnType<typeof normalizeEinvoiceOptions>,
  extra?: Record<string, unknown>
): PrintPreflight;

/* ------------------------------------- Factur-X invoice authoring (CII) */

export declare const FACTURX_MINIMUM_GUIDELINE: 'urn:factur-x.eu:1p0:minimum';
export declare const FACTURX_EN16931_GUIDELINE: 'urn:cen.eu:en16931:2017';
export declare const INVOICE_AUTHORING_LEVELS: readonly InvoiceAuthoringLevel[];
export declare const MAX_INVOICE_SOURCE_BYTES: number;
export declare function parseInvoiceJson(text: string): InvoiceInput;
export declare function parseInvoiceHtml(html: string): InvoiceInput;
export declare function parseInvoiceSource(
  text: string,
  options?: { format?: 'json' | 'html' | 'htm' }
): InvoiceInput;
export declare function normalizeInvoiceData(
  input: InvoiceInput | InvoiceData | string,
  options?: { conformance?: InvoiceAuthoringLevel | string; format?: 'json' | 'html' | 'htm' }
): InvoiceData;
export declare function loadInvoiceData(
  filePath: string,
  options?: { conformance?: InvoiceAuthoringLevel | string }
): InvoiceData;
export declare function buildCrossIndustryInvoiceXml(
  input: InvoiceInput | InvoiceData | string,
  options?: { conformance?: InvoiceAuthoringLevel | string; format?: 'json' | 'html' | 'htm' }
): string;

/* ------------------------------------- validator adapters (print/einvoice) */

export declare const FACTURX_VALIDATOR_NAME: string;
export declare const PDFX_VALIDATOR_NAME: string;
export declare function resolveFacturxCommand(options?: {
  facturxValidatorPath?: string;
  mustangPath?: string;
}): string;
export declare function resolvePdfxCommand(options?: {
  pdfxValidatorPath?: string;
}): string | null;
export declare function parseMustangXml(xml: string): Record<string, unknown>;
export declare function probeValidator(options?: {
  validatorPath?: string;
  validatorTimeoutMs?: number;
}): {
  name: string;
  command: string;
  available: boolean;
  version: string | null;
  rawVersion: string | null;
  error: string | null;
};
export declare function probeFacturxValidator(options?: {
  facturxValidatorPath?: string;
  validatorTimeoutMs?: number;
}): {
  name: string;
  command: string;
  available: boolean;
  version: string | null;
  rawVersion: string | null;
  error: string | null;
};
export declare function validateWithFacturx(
  file: string,
  options?: { facturxValidatorPath?: string; validatorTimeoutMs?: number }
): FacturxValidationResult;
export declare function validateWithPdfx(
  file: string,
  standard: string,
  options?: { pdfxValidatorPath?: string; validatorTimeoutMs?: number }
): PdfxValidationResult;


/* ------------------------------------------- variable-data batch conversion */

export declare const RECORDS_SCHEMA: 'colophon-variable-batch';
export declare const RECORDS_SCHEMA_VERSION: string;
export declare const MAX_VARIABLE_RECORDS: number;

export interface RecordsOptions extends ConvertOptions {
  /** Output directory per record (default `<template>-records` beside the template). */
  outDir?: string;
  /** Directory to write `<pdf>.receipt.json` for each record. */
  receiptDir?: string;
  /** Write a proof sheet beside each record PDF. */
  proof?: boolean;
}

export interface RecordEntry {
  index: number;
  label: string;
  ok: boolean;
  pdf: string | null;
  receiptPath: string | null;
  proofPath: string | null;
  receipt: RenderReceipt | null;
  pages: number | null;
  bytes: number | null;
  layout: 'section' | 'flow' | null;
  contentHash: string | null;
  verificationOk: boolean | null;
  fitPlan: FitPlan | null;
  error: string | null;
}

export interface RecordsSummary {
  schema: 'colophon-variable-batch';
  schemaVersion: string;
  ok: boolean;
  template: string;
  data: string;
  outDir: string;
  count: number;
  passed: number;
  failed: number;
  maxRecords: number;
  records: RecordEntry[];
}

export declare function templatePlaceholders(template: string): string[];
export declare function substituteTemplate(
  template: string,
  record: Record<string, unknown>,
  index?: number
): string;
export declare function parseCsvRecords(text: string): Array<Record<string, string>>;
export declare function parseJsonRecords(text: string): Array<Record<string, string>>;
export declare function loadDataRecords(dataPath: string): Array<Record<string, string>>;
export declare function defaultRecordsOutDir(templatePath: string): string;
export declare function convertRecords(
  templatePath: string,
  dataPath: string,
  options?: RecordsOptions
): Promise<RecordsSummary>;
