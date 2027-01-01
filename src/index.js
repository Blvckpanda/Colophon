/**
 * index.js — public library entry point for Colophon.
 *
 * @example
 *   import { convert } from 'colophon-pdf';
 *   const { master, email, detection, verification } = await convert('deck.html', {
 *     email: true,
 *     probe: /www\.example\.city/,
 *     onProgress: (event, data) => console.log(event, data),
 *   });
 *
 * @example
 *   // Batch: one warm browser for many inputs.
 *   import { convertMany } from 'colophon-pdf';
 *   const { ok, entries } = await convertMany(['a.html', 'b.html'], {
 *     perInput: (input) => ({ out: `dist/${input.replace(/\.html$/, '')}.pdf` }),
 *   });
 */
export { convert,
  convertMany,
  measureSections,
  resolveGeometry,
  resolveOutputs,
  PAGE_GEOMETRY,
  DEFAULT_MARGINS,
  cssColorToRgb,
} from './pipeline.js';
export { detectSectionsInPage, capturePreludeInPage, withPrelude, describeDetection, cleanBodyHtmlInPage } from './detect.js';
export { collectVisibleRunsInPage, applyResourceCheck, describeAssets, compactText } from './completeness.js';
export { auditAccessibilityInPage, a11yFindings, CONTRAST_NORMAL, CONTRAST_LARGE } from './a11y.js';
export { auditPdfBytes, classifyStream, formatBytesReport, BYTE_KINDS } from './bytes.js';
export { minifyPdf, OBJSTM_MAX_OBJECTS, OBJSTM_MAX_BYTES, MINIFY_LEVEL } from './minify.js';
export { inspectTagged, applyStandardsTail, buildTaggedXmp, loadSrgbProfile, PDF_UA_VERSION, PDF_A_PART, PDF_A_CONFORMANCE } from './tagged.js';
export {
  PDF2_VERSION,
  PDF2_HEADER,
  PDF2_NAMESPACE,
  PDF_A4_PART,
  PDF_A4_REV,
  PDF_A4F_CONFORMANCE,
  PDF_A4E_CONFORMANCE,
  PDF_UA2_VERSION,
  PDF_UA2_REV,
  AF_RELATIONSHIPS,
  ENGINEERING_MODEL_FORMATS,
  MAX_ENGINEERING_MODELS,
  MAX_ENGINEERING_MODEL_BYTES,
  collectPdf2SourceInPage,
  inlineEngineeringModelsInPage,
  normalizeMathMlText,
  normalizeAttachments,
  normalizeEngineeringModels,
  resolveEngineeringModels,
  normalizePdf2Options,
  readPdfVersion,
  setPdf2Header,
  applyPdf2Tail,
  applyPdf2Destinations,
  inspectEngineeringContent,
  checkPdf2Structure,
} from './pdf2.js';
export {
  PDFX_STANDARDS,
  PRINT_DEFAULT_PDFX,
  PRINT_DEFAULT_BLEED_IN,
  PRINT_MAX_BLEED_IN,
  PRINT_MARK_MARGIN_PT,
  PRINT_MAX_SPOT_COLORS,
  PRINT_OUTPUT_INTENT,
  PRINT_XMP_NS,
  SPOT_RGB_TOLERANCE,
  normalizePdfxVersion,
  pdfxLabel,
  validateIccProfileBytes,
  parseSpotColor,
  normalizeSpotColors,
  normalizePrintOptions,
  buildPrintXmp,
  rewriteSpotColors,
  applyPrintTail,
  checkPrintStructure,
  normalizeImposeOption,
  planImposition,
  validateImpositionPlan,
} from './print.js';
export {
  FACTURX_FILENAME,
  FACTURX_VERSION,
  FACTURX_NAMESPACE,
  FACTURX_PREFIX,
  FACTURX_MAX_XML_BYTES,
  FACTURX_CONFORMANCE_LEVELS,
  EINVOICE_PDFA_PART,
  EINVOICE_PDFA_CONFORMANCE,
  isCrossIndustryInvoiceXml,
  inferFacturxConformance,
  normalizeEinvoiceOptions,
  buildEinvoiceXmp,
  applyEinvoiceTail,
  checkEinvoiceStructure,
} from './einvoice.js';
export {
  FACTURX_MINIMUM_GUIDELINE,
  FACTURX_EN16931_GUIDELINE,
  INVOICE_AUTHORING_LEVELS,
  MAX_INVOICE_SOURCE_BYTES,
  parseInvoiceJson,
  parseInvoiceHtml,
  parseInvoiceSource,
  normalizeInvoiceData,
  loadInvoiceData,
  buildCrossIndustryInvoiceXml,
} from './invoice.js';
export {
  VALIDATOR_NAME,
  FACTURX_VALIDATOR_NAME,
  PDFX_VALIDATOR_NAME,
  DEFAULT_VALIDATOR_TIMEOUT_MS,
  resolveValidatorCommand,
  resolveFacturxCommand,
  resolvePdfxCommand,
  claimsForPdf2,
  parseVersionOutput,
  parseVeraPdfXml,
  parseMustangXml,
  probeValidator,
  probeFacturxValidator,
  validateWithVeraPdf,
  validateWithFacturx,
  validateWithPdfx,
} from './validator.js';
export { stampPdf, placementFor, fontSizeFor, STAMP_OPACITY } from './stamp.js';
export { splitPdf } from './split.js';
export { findChromium, pinnedChromiumPath, launchOptions } from './browser.js';
export { downscaleImagesInPage, mergeFooter } from './email.js';
export { verifyOutputs, applyPageBudget, extractPages, probeRegex, matchProbe, compareContentText, DEFAULT_CONTENT_THRESHOLD } from './verify.js';
export { PRODUCT, PRODUCT_NAME, PACKAGE_NAME, VERSION, PRODUCER, RECEIPT_SCHEMA_VERSION, env } from './brand.js';
export { PRESETS, PRESET_NAMES, presetDefaults, applyPreset } from './presets.js';
export { PROFILES, PROFILE_NAMES, profileDefaults, applyProfile } from './profiles.js';
export {
  FIT_FLOOR,
  FIT_LADDER,
  FIT_STRATEGIES,
  DEFAULT_FIT_SLOT,
  MAX_FIT_ATTEMPTS,
  prepareFit,
  buildCandidates,
  pickBestAttempt,
  overflowReasons,
  buildFitRecord,
} from './fit.js';
export {
  buildReceipt,
  writeReceipt,
  verifyReceipt,
  buildProofSheetPdf,
  writeProofSheet,
  sha256Hex,
  PROOF_PAGE_SIZE,
} from './receipt.js';
export {
  RECORDS_SCHEMA,
  RECORDS_SCHEMA_VERSION,
  MAX_VARIABLE_RECORDS,
  templatePlaceholders,
  substituteTemplate,
  parseCsvRecords,
  parseJsonRecords,
  loadDataRecords,
  defaultRecordsOutDir,
  convertRecords,
} from './records.js';
export {
  BUNDLE_FORMAT,
  BUNDLE_FORMAT_VERSION,
  BUNDLE_EXTENSION,
  MAX_BUNDLE_BYTES,
  MAX_SOURCE_HTML_BYTES,
  stableStringify,
  computeBundleHash,
  defaultBundlePath,
  defaultReplayPath,
  validateBundle,
  loadBundle,
  assertEngineCompatible,
  bundle,
  replay,
} from './bundle.js';
export {
  TARGET_FILL,
  fillRatio,
  blankTailPx,
  judgePage,
  summarizeQuality,
  formatQualityLine,
} from './metrics.js';
export {
  SEVERITY_RANK,
  SCALE_WARN,
  SCALE_SPREAD,
  lintDocument,
  summarizeLint,
  failureReport,
  lintExitCode,
  formatLintReport,
  auditSourceInPage,
} from './lint.js';
export { isPrivateTarget, armRequestPolicy } from './security.js';
export { measurePageBackgroundAndWidth, buildCleanTemplate, clampLoadWidth } from './template.js';
export { measureBlockInPage } from './measure.js';
export {
  INSPECTOR_SCHEMA,
  INSPECTOR_TRACE_SCHEMA,
  INSPECTOR_VERSION,
  INSPECTOR_MAX_ELEMENTS,
  buildPageBoxes,
  predictedPdfTag,
  headingLevel,
  collectInspectorInPage,
  linkFindings,
  buildInspectorReport,
  buildLayoutTrace,
  formatLayoutTrace,
  traceFileName,
  writeLayoutTrace,
} from './inspector.js';
export {
  PREVIEW_DEFAULT_PORT,
  sheetSizePx,
  buildPreviewReport,
  previewPage,
  contentTypeFor,
  createPreviewServer,
} from './preview.js';
export {
  SERVE_DEFAULT_PORT,
  MAX_BODY_BYTES,
  MAX_JOBS_PER_TENANT,
  MAX_EVENT_STREAMS_PER_TENANT,
  ALLOWED_JOB_OPTIONS,
  CLIENT_FORBIDDEN_JOB_OPTIONS,
  parseApiKeys,
  authorize,
  validateJobRequest,
  publicJob,
  createJobQueue,
  createServeServer,
  servePolicy,
  jobGeometry,
} from './serve.js';
export {
  STATE_VERSION,
  openServeState,
  hashKey,
  keyFingerprint,
  emptyMeterRow,
  meterJobUpdate,
} from './serve-state.js';
export { enginePin, doctorChecks, summarizeDoctor, runDoctor, formatDoctorReport } from './doctor.js';
export {
  ACID_SCHEMA,
  ACID_CORPUS_VERSION,
  ACID_CATEGORIES,
  ACID_CATEGORY_NAMES,
  ACID_ZIP_BOMB_PLACEHOLDER,
  buildAcidCorpus,
  acidCorpusHash,
  materializeAcidHtml,
  acidCorpusManifest,
  writeAcidCorpus,
} from './acid-corpus.js';
export {
  ACID_SCORECARD_SCHEMA,
  ACID_SCORECARD_VERSION,
  ACID_ENGINES,
  ACID_PROFILES,
  ACID_PLANNED_PROFILES,
  ACID_VALIDATOR_PROFILES,
  probeAcidValidator,
  probeAcidFacturxValidator,
  collectAcidEnvironment,
  acidEnvironmentPin,
  evaluateAcidChecks,
  buildAcidScorecard,
  formatAcidScorecard,
  formatAcidReport,
  writeAcidScorecard,
  acidExitCode,
  runAcid,
} from './acid.js';
export { buildJsonReport, buildBatchJsonReport } from './report.js';
export { isGlobPattern, isUrlInput, matchGlob, expandGlob, expandInputs } from './glob.js';
export { parseArgv } from './argv.js';
export {
  goldenTest,
  formatGoldenReport,
  compareFingerprints,
  fingerprintSize,
  goldenSlug,
  goldenPageName,
  diffBands,
  FINGERPRINT_WIDTH,
  DIFF_SCALE,
  DIFF_GAP,
  CELL_THRESHOLD,
  DEFAULT_TOLERANCE,
} from './golden.js';

/** Re-exported orchestrator as the default export for convenience. */
export { convert as default } from './pipeline.js';
