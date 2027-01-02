/**
 * pipeline.js — the core conversion engine.
 *
 * Proven sequence (hard-won on a 24-section investment deck):
 *   1. Load the source HTML at its own content width; wait for fonts +
 *      every image; measure its page background and content width.
 *   2. Detect sections (detect.js), capture the pre-first-section prelude
 *      (hero/cover) and build the clean-document template (template.js).
 *   3. Print each section from a fresh clean document onto exactly one page
 *      with shrink-to-fit scale (the closed loop that beat late webfonts).
 *   4. Merge pages centered onto the final geometry via pdf-lib (vector
 *      rescale — text stays selectable), painting each final page with the
 *      source's own background first so margins match the document.
 *   5. Verify: page count === section count, zero spill pages, optional
 *      text probe on the last page.
 *
 * Determinism (v0.5): every output carries fixed timestamps, a
 * content-derived /ID and a `colophon:<hash>` keyword over the source bytes
 * plus output-affecting options — identical input produces byte-identical
 * output under the pinned engine.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { PDFDocument, PDFName, PDFHexString } from 'pdf-lib';
import { launchOptions } from './browser.js';
import {
  buildCleanTemplate,
  measurePageBackgroundAndWidth,
  clampLoadWidth,
  clampContentWidth,
  CONTENT_W,
  PORTRAIT_CONTENT_W,
  DEFAULT_CONTENT_MAX_WIDTH,
  clampViewportSizedBlocksInPage,
  captureSnapshotInPage,
} from './template.js';
import {
  detectSectionsInPage,
  capturePreludeInPage,
  withPrelude,
  cleanBodyHtmlInPage,
} from './detect.js';
import { collectVisibleRunsInPage, applyResourceCheck } from './completeness.js';
import { listUnreadText } from './artifacts.js';
import { unfoldScrollBoxesInPage, freezeLiveStateInPage, stopTimersInPage, tidyForPaperInPage, describeGraphicsInPage, materializeGeneratedTextInPage, findMissingResourcesInPage } from './prepare.js';
import {
  verifyOutputs,
  applyPageBudget,
  compareContentText,
  DEFAULT_CONTENT_THRESHOLD,
} from './verify.js';
import { judgePage, summarizeQuality } from './metrics.js';
import { auditSourceInPage, lintDocument } from './lint.js';
import { auditAccessibilityInPage } from './a11y.js';
import { measureBlockInPage } from './measure.js';
import { collectInspectorInPage, INSPECTOR_MAX_ELEMENTS, buildInspectorReport } from './inspector.js';
import { chooseLayout } from './auto.js';
import { downscaleImagesInPage, mergeFooter } from './email.js';
import { createFilteringProxy, openGatedPage } from './security.js';
import { finalizePdf, applyDeterministicMetadata, dedupeIdenticalStreams, writeOutline } from './finalize.js';import { minifyPdf } from './minify.js';import { stampPdf } from './stamp.js';
import { splitPdf } from './split.js';
import { buildFlowDocument, printFlow, analyzeFlowPdf, verifyFlow, mapSectionsToPages, flowOutlineEntries, resolvePageHeader, resolvePageFooter } from './flow.js';
import { PDF_A_PART, PDF_A_CONFORMANCE } from './tagged.js';
import { inlineLocalAssets } from './assets.js';
import { estimateTocPages, buildTocHtml } from './toc.js';
import { applyPreset, PRESET_NAMES } from './presets.js';
import { applyProfile } from './profiles.js';
import {
  PDF_A4_PART,
  PDF_A4_REV,
  PDF_A4F_CONFORMANCE,
  PDF_A4E_CONFORMANCE,
  collectPdf2SourceInPage,
  inlineEngineeringModelsInPage,
  resolveEngineeringModels,
  normalizePdf2Options,
} from './pdf2.js';
import { normalizePrintOptions, normalizeImposeOption, PRINT_DEFAULT_GUTTER_IN } from './print.js';
import { normalizeEinvoiceOptions } from './einvoice.js';
import { buildCrossIndustryInvoiceXml } from './invoice.js';
import { validateWithVeraPdf, validateWithFacturx, validateWithPdfx, claimsForPdf2 } from './validator.js';
import {
  FIT_FLOOR,
  prepareFit,
  buildCandidates,
  pickBestAttempt,
  overflowReasons,
  buildFitRecord,
} from './fit.js';

/** Final page geometry in pt (PDF points, 72/inch) — landscape values. */
export const PAGE_GEOMETRY = {
  a4: { W: 841.89, H: 595.28 },
  letter: { W: 792, H: 612 },
};

/** Default page margins in inches (matches the proven deck layout). */
/** Smallest automatic shrink before a document flows instead (see convert). */
const READABLE_SCALE = 0.75;
const READABLE_SCALE_DECK = 0.6;

export const DEFAULT_MARGINS = { top: 0.4, bottom: 0.4, left: 0.5, right: 0.5 };


/** Temp workspace for per-section PDFs (caller cleans up). */
export function makeWorkdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-'));
}

/**
 * Load the source HTML and extract, in one visit: the clean-document
 * template (carrying the source's own background), detected sections
 * (HTML + ids), the pre-first-section prelude (hero/cover) and the footer
 * band (a trailing centered block merged into the last section).
 */
/**
 * Promote `loading="lazy"` images to eager and scroll the page top-to-bottom
 * (capped at 60 steps) so IntersectionObserver scroll reveals and lazy loaders
 * settle before extraction and printing.
 */
async function preparePageForCaptureInPage() {
  for (const img of Array.from(document.images)) {
    if (img.loading === 'lazy' || img.getAttribute('loading') === 'lazy') {
      img.loading = 'eager';
      img.setAttribute('loading', 'eager');
    }
  }
  const totalH = Math.max(
    document.documentElement ? document.documentElement.scrollHeight : 0,
    document.body ? document.body.scrollHeight : 0
  );
  const vh = window.innerHeight || 1000;
  const step = Math.max(400, Math.floor(vh * 0.8));
  if (totalH > vh) {
    const maxSteps = 60;
    let steps = 0;
    for (let y = step; y < totalH && steps < maxSteps; y += step, steps++) {
      window.scrollTo(0, y);
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 20)));
    }
    window.scrollTo(0, totalH);
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 20)));
    window.scrollTo(0, 0);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 20))));
  }
  return true;
}

/** How long a page may take to load and settle before it is abandoned (ms). */
export const DEFAULT_PAGE_TIMEOUT_MS = 120000;

/**
 * A script that never yields leaves `page.evaluate` waiting forever, and in
 * `colophon serve` that holds a worker for good. Closing the page does not end
 * the wait, so the tab's renderer is crashed; the browser and any other
 * conversion using it carry on. The debugging session is opened up front
 * because a busy page can no longer accept one.
 */
async function crashAfter(page, ms = DEFAULT_PAGE_TIMEOUT_MS) {
  let fired = false;
  let timer = null;
  if (ms > 0) {
    const session = await page.context().newCDPSession(page);
    timer = setTimeout(() => {
      fired = true;
      session.send('Page.crash').catch(() => {});
    }, ms);
  }
  return {
    clear: () => clearTimeout(timer),
    explain: (error) =>
      fired
        ? new Error(`the page did not settle within ${ms / 1000}s; a script in it may be looping (raise --page-timeout if it is only slow)`)
        : error,
  };
}

export async function loadAndExtract(browser, inputPath, selector, opts = {}) {
  const loadW = opts.loadW || clampLoadWidth(CONTENT_W);
  const url = /^https?:\/\//i.test(inputPath) ? inputPath : pathToFileURL(inputPath).href;
  const gated = await openGatedPage(
    browser,
    // Reduced motion: carousels and typewriters that honour it hold still.
    { viewport: { width: loadW, height: 1200 }, reducedMotion: 'reduce' },
    {
      offline: opts.offline,
      allowNet: opts.allowNet,
      mainUrl: url,
      capture: opts.capture,
      replay: opts.replay,
      onProgress: opts.onProgress,
      _proxy: opts._proxy,
    }
  );
  const { page, gate } = gated;
  const deadline = await crashAfter(page, opts.pageTimeout);
  try {
  const failedUrls = [];
  page.on('requestfailed', (r) => failedUrls.push(r.url()));
  page.on('response', (r) => {
    if (r.status() >= 400) failedUrls.push(r.url());
  });
  const response = await page.goto(url, { waitUntil: 'networkidle', timeout: 120000 });
  // A redirect to a blocked address ends on the proxy's 403 page, which would
  // otherwise be printed as if it were the document.
  if (response && response.headers()['x-colophon-blocked']) {
    throw new Error(`blocked: ${url} led to a private or disallowed address`);
  }
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.evaluate(preparePageForCaptureInPage);
  await page
    .waitForFunction(
      // `complete` is true for settled images whether they loaded OR failed
      // (blocked file:// or offline requests must not hang the wait).
      // Catch timeout so a single stalled external image never deadlocks.
      () => Array.from(document.images).every((i) => i.complete || !i.currentSrc),
      null,
      { timeout: 30000 }
    )
    .catch(() => {});
  // Custom readiness: wait for a selector the document author controls
  // (charts drawn by JS, lazily mounted sections). After fonts + images;
  // throws a clear error on timeout so CI fails loudly.
  if (opts.waitFor) {
    await page.waitForSelector(opts.waitFor, { timeout: opts.waitTimeout ?? 10000 });
  }
  // Local sibling images the request gate refused get a second chance here:
  // Node reads the file and hands the page a data URI. Nothing is unblocked,
  // and an asset that does not exist stays broken (and stays reported). The
  // read is confined to the source document's own directory and is disabled
  // for untrusted inputs (URLs, replay, serve).
  const inlinedAssets = opts.localAssetRoot
    ? await inlineLocalAssets(page, { baseDir: opts.localAssetRoot, failedUrls })
    : { inlined: 0, urls: [], bytes: 0, skipped: [] };
  if (inlinedAssets.inlined) {
    // Layout heights can grow once the images actually paint (a sized img is
    // not a zero-height one), so let the page settle again before measuring.
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.waitForFunction(
      () => Array.from(document.images).every((i) => i.complete),
      null,
      { timeout: 60000 }
    );
  }
  await page.evaluate(stopTimersInPage);
  await page.evaluate(unfoldScrollBoxesInPage);
  const tidied = await page.evaluate(tidyForPaperInPage, !!opts.showHidden);
  if (opts.realText) await page.evaluate(materializeGeneratedTextInPage);
  const frozen = await page.evaluate(freezeLiveStateInPage);
  const graphics = await page.evaluate(describeGraphicsInPage);
  const resources = await page.evaluate(findMissingResourcesInPage, failedUrls);
  resources.undescribed = graphics.undescribed;
  resources.printHidden = tidied.printHidden;
  const measured = await page.evaluate(measurePageBackgroundAndWidth, DEFAULT_CONTENT_MAX_WIDTH);
  const background = opts.background || measured.background;
  // What the document ASKS for (its own container max-width), and what it gets:
  // capped at the printable column so printing never has to scale the page.
  const requestedWidth = opts.contentMaxWidth ?? measured.contentWidth;
  const contentMaxWidth = opts.columnW
    ? clampContentWidth(requestedWidth, opts.columnW)
    : clampLoadWidth(requestedWidth);
  // Playwright evaluate takes exactly ONE serializable arg — bundle them.
  const templateHtml = await page.evaluate(buildCleanTemplate, { maxWidthPx: contentMaxWidth, background });
  // The source's own language, harvested while the original document is in
  // hand: flow-mode tagging prints it onto the print document's <html>, so
  // the tagged writer's /Lang is the document's — never the printing
  // machine's locale fallback (applyTaggedTail deletes that). The clean
  // template is not guaranteed to carry the attribute across.
  const sourceLang = await page.evaluate(() => document.documentElement.lang || null);
  let detection = await page.evaluate(detectSectionsInPage, { selector: selector || null, showHidden: !!opts.showHidden });
  const prelude = await page.evaluate(capturePreludeInPage);
  const docTitle = await page.evaluate(() => (document.title || '').trim() || null);
  // Read-only audit of the source, gathered on the visit we already make: the
  // document's own print CSS, fixed/viewport-sized blocks and images that
  // failed to load. `colophon lint` explains these; nothing here changes output.
  const audit = await page.evaluate(auditSourceInPage);
  // The accessibility audit (SPEC §4 Phase 2's lint half) costs a second
  // body walk with per-element computed styles, so it runs only when lint
  // asks for it: `colophon lint --a11y`. Nothing here changes output either.
  const a11y = opts.auditA11y ? await page.evaluate(auditAccessibilityInPage) : null;
  const pdf2Source = opts.collectPdf2 ? await page.evaluate(collectPdf2SourceInPage) : null;
  if (pdf2Source && opts.collectEngineeringModels) {
    try {
      pdf2Source.models = resolveEngineeringModels(pdf2Source.models || [], {
        baseDir: opts.localAssetRoot,
      });
      if (opts.capture && pdf2Source.models.length) {
        await page.evaluate(
          inlineEngineeringModelsInPage,
          pdf2Source.models.map((m) => ({ name: m.name, data: m.bytes.toString('base64') }))
        );
      }
    } catch (err) {
      throw err;
    }
  } else if (pdf2Source) {
    pdf2Source.models = [];
  }
  const footerHtml = await page.evaluate(() => {
    // Trailing band that becomes part of the last page. Ordered: deck-style
    // centered block, semantic <footer>, landing-style trailing .footer div
    // (body-level — the real brief that exposed this used exactly that).
    // The <footer> selectors are DIRECT-CHILD scoped on purpose: a footer
    // nested INSIDE the last section is content, not a band to pull out, and
    // a bare querySelector('footer') grabbed it anyway — mergeFooter then
    // appended a copy of the band into the same section's html, printing the
    // footer text twice (found 2026-11-02 on a Harbor-Gardens-style brief;
    // one copy on the last sheet and one stranded before it in --flow).
    const band =
      document.querySelector('main > div.text-center') ||
      document.querySelector('main > footer') ||
      document.querySelector('body > footer') ||
      document.querySelector('body > .footer');
    return band ? band.outerHTML : null;
  });
  // Heuristic semantic-children picks one container's <section>/<article>
  // kids and can silently drop sibling blocks, headers, asides, or content
  // after </main>. Fall back to whole-document whenever the fragments miss
  // any visible non-nav text run. Explicit selectors,
  // .page-section, and data-page/data-slide keep their contract.
  if (detection.strategy === 'semantic-children') {
    const assembled = withPrelude(mergeFooter(detection.sections, footerHtml), prelude);
    const bodyRuns = await page.evaluate(collectVisibleRunsInPage, { excludeNav: true });
    const assembledText = await page.evaluate(
      (fragments) =>
        fragments
          .map((html) => {
            const box = document.createElement('template');
            box.innerHTML = html;
            return box.content.textContent;
          })
          .join(' '),
      assembled.map((s) => s.html)
    );
    const coverage = compareContentText(bodyRuns, [assembledText]);
    if (!coverage.ok) {
      const cleanedHtml = await page.evaluate(cleanBodyHtmlInPage);
      const fallbackMeta = await page.evaluate(() => {
        const h = document.body.querySelector('h1, h2, h3, h4, h5, h6');
        const rawTitle = (h && h.textContent) || document.title || '';
        const title = rawTitle ? rawTitle.replace(/\s+/g, ' ').trim().slice(0, 80) || null : null;
        const lead = (document.body.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60) || null;
        return { title, lead };
      });
      detection = {
        strategy: 'whole-document',
        confidence: 0.2,
        fallbackFrom: 'semantic-children',
        coverageBeforeFallback: coverage.ratio,
        sections: [
          {
            html: cleanedHtml,
            id: 'document',
            title: fallbackMeta.title,
            lead: fallbackMeta.lead,
          },
        ],
      };
    }
  }
  // Expected visible source text for the HTML-vs-PDF completeness check.
  // Exclude <nav>/[role="navigation"] only when a non-whole-document strategy
  // intentionally skipped nav chrome (e.g. sticky-nav in brief-dark.html);
  // fixed-position chrome (slide counters) likewise for decks. --selector and
  // --teaser runs only expect what they asked to print.
  const sourceText = await page.evaluate(collectVisibleRunsInPage, {
    excludeNav: detection.strategy !== 'whole-document',
    excludeFixed: detection.strategy === 'page-section-class' || detection.strategy === 'data-attribute',
    rootCount:
      opts.teaser || detection.strategy === 'selector' ? opts.teaser || Number.MAX_SAFE_INTEGER : null,
  });
  // Capture bundles snapshot the final DOM (scripts stripped, local images
  // already inlined, original base URL pinned). Done before close, after every
  // wait/measurement/audit that could mutate or read the page.
  if (opts.capture && !opts.capture.snapshotHtml) {
    const snap = await page.evaluate(captureSnapshotInPage);
    if (snap && typeof snap.html === 'string') {
      opts.capture.snapshotHtml = snap.html;
      opts.capture.baseUrl = snap.baseUrl || null;
    }
  }
  const sourceBodyHeightPx = await page.evaluate(() =>
    Math.max(
      document.body ? document.body.scrollHeight : 0,
      document.documentElement ? document.documentElement.scrollHeight : 0
    )
  );
  return {
    templateHtml,
    detection,
    prelude,
    footerHtml,
    background,
    contentMaxWidth,
    contentWidthRequested: Math.round(requestedWidth),
    docTitle,
    audit,
    a11y,
    pdf2Source,
    inlinedAssets,
    sourceLang,
    sourceText,
    sourceBodyHeightPx,
    resources,
    frozen,
    blocked: gate.blocked(),
  };
  } catch (e) {
    throw deadline.explain(e);
  } finally {
    deadline.clear();
    await gated.close();
  }
}

/**
 * Fonts settle deterministically: a stylesheet `@import` applies after the
 * load event and its font binaries only START loading the next frame, so a
 * single document.fonts.ready can resolve while nothing has been enqueued
 * yet (observed as byte-differing PDFs from the same input under machine
 * load). Proceed only after two consecutive rounds with nothing loading.
 */
async function fontsSettled(page) {
  await page.evaluate(async () => {
    for (let clear = 0, round = 0; clear < 2 && round < 10; round++) {
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
      await document.fonts.ready;
      const loading = Array.from(document.fonts).some((f) => f.status === 'loading');
      clear = loading ? 0 : clear + 1;
    }
    return true;
  });
}

/**
 * Print one section's HTML from a fresh clean document onto ONE page,
 * shrinking just enough when the section is taller than the page.
 * Returns the section's CSS height in px (pre-scale).
 */
export async function printSection(browser, templateHtml, sectionHtml, outPath, geo, opts = {}) {
  const docHtml = templateHtml.replace('<main></main>', () => '<main>' + sectionHtml + '</main>');
  const gated = await openGatedPage(
    browser,
    { viewport: { width: geo.contentW, height: 1000 } },
    {
      offline: opts.offline,
      allowNet: opts.allowNet,
      capture: opts.capture,
      replay: opts.replay,
      onProgress: opts.onProgress,
      _proxy: opts._proxy,
    }
  );
  const { page } = gated;
  try {
    await page.setContent(docHtml, { waitUntil: 'load' });
    await page.evaluate(() => {
      for (const img of Array.from(document.images)) {
        if (img.loading === 'lazy' || img.getAttribute('loading') === 'lazy') {
          img.loading = 'eager';
          img.setAttribute('loading', 'eager');
        }
      }
    });
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete || !i.currentSrc), null, { timeout: 30000 }).catch(() => {});
    // Viewport-sized blocks (screen `min-height:100vh` covers) must be made
    // absolute BEFORE both the measurement and the print: Chromium re-resolves
    // vh against the print layout viewport (paper/scale), so every shrink
    // step raises the height it tries to fit and the loop can never win.
    const usableH = geo.H_IN - geo.margins.top - geo.margins.bottom;
    await page.evaluate(unfoldScrollBoxesInPage);
    const vhClamped = await page.evaluate(clampViewportSizedBlocksInPage, { targetPx: Math.round(usableH * 96) });
    const { h, w, lastBlockKind, brokenImages } = await page.evaluate(measureBlockInPage, 'main');
    let inspector = null;
    if (opts.collectInspector) {
      inspector = await page.evaluate(collectInspectorInPage, {
        rootSelector: 'main',
        maxElements: INSPECTOR_MAX_ELEMENTS,
      });
      inspector.vhClamped = vhClamped.clamped;
    }
    const usableW = geo.W_IN - geo.margins.left - geo.margins.right;
    // Open-loop measurement cannot be fully trusted: late font swaps make the
    // real print layout taller than measured, and Chromium's print rounding
    // spills sub-pixel remainders onto a second page when the scale lands
    // exactly on the boundary (both observed on tall text documents,
    // 2026-09-29). So the loop is closed: print, count the pages actually
    // produced, and shrink 10% per retry until the section holds its page.
    // The initial scale must also fit the WIDTH: the section is one page,
    // not a clipped strip (portrait columns wider than the text area were
    // silently right-clipped before v0.5).
    const hIn = h / 96;
    const wIn = w / 96;
    const heightBound = hIn > usableH;
    // Tracked separately from the combined scale: it is the width bound that
    // silently shrinks every page of a document laid out wider than its own
    // printed column, and it is reported as one document-wide finding, not as
    // one "page shrank" per sheet.
    const widthScaleUsed = Math.min(1, usableW / wIn);
    let scale = Math.min(1, usableH / hIn, usableW / wIn) * (heightBound ? 0.985 : 1);
    const pdfOpts = {
      path: outPath,
      printBackground: true,
      preferCSSPageSize: false,
      width: geo.W_IN + 'in',
      height: geo.H_IN + 'in',
      margin: {
        top: geo.margins.top + 'in',
        bottom: geo.margins.bottom + 'in',
        left: geo.margins.left + 'in',
        right: geo.margins.right + 'in',
      },
      displayHeaderFooter: false,
    };
    let scaleUsed = scale;
    for (let attempt = 0; attempt < 6; attempt++) {
      if (scale < 0.1) {
        throw new Error(
          `section is too tall for one sheet (needs scale ${scale.toFixed(3)}, below Chromium's 0.1 minimum) — pass --flow to paginate multi-page documents`
        );
      }
      scaleUsed = scale;
      await page.pdf({ ...pdfOpts, scale });
      const doc = await PDFDocument.load(fs.readFileSync(outPath));
      if (doc.getPageCount() === 1) break;
      scale *= 0.9;
    }
    // The judged page record: the measured DOM height carried through the
    // shrink actually applied, against the usable text area (inches to CSS px
    // at 96/inch, the unit spill.test.mjs reasons in). An estimate by
    // construction — the print lays out at the page width, not the load
    // viewport — but the right shape for flagging a sparse sheet, and immune
    // to the thing that makes coverage metrics useless: a painted background.
    return {
      heightPx: Math.round(h),
      widthPx: Math.round(w),
      scaleUsed,
      widthScaleUsed,
      contentHeightPx: Math.round(h * scaleUsed),
      usableHeightPx: Math.round(usableH * 96),
      vhClamped: vhClamped.clamped,
      lastBlockKind,
      brokenImages,
      ...(inspector ? { inspector } : {}),
    };
  } finally {
    await gated.close();
  }
}

/**
 * Measure every section for the page it would be printed on, WITHOUT printing.
 *
 * The same layout the printer uses — the clean template at the page's own
 * content width, fonts and images settled — so `colophon preview` can show where
 * the cut will fall and how full each sheet will be before a single byte of
 * PDF exists. The shrink here is the printer's INITIAL estimate; the printer
 * still closes the loop by printing and counting pages, which a preview cannot
 * know. Anything that prints must go through `printSection`.
 *
 * @returns {Promise<Array<object>>} per-section measurements, judged page
 *   records and a screenshot path for each
 */
export async function measureSections(browser, templateHtml, sections, geo, opts = {}) {
  const usableH = geo.H_IN - geo.margins.top - geo.margins.bottom;
  const usableW = geo.W_IN - geo.margins.left - geo.margins.right;
  const out = [];
  for (let i = 0; i < sections.length; i++) {
    const docHtml = templateHtml.replace('<main></main>', () => '<main>' + sections[i].html + '</main>');
    const gated = await openGatedPage(
      browser,
      { viewport: { width: geo.contentW, height: 1000 } },
      {
        offline: opts.offline,
        allowNet: opts.allowNet,
        capture: opts.capture,
        replay: opts.replay,
        onProgress: opts.onProgress,
        _proxy: opts._proxy,
      }
    );
    const { page } = gated;
    try {
      await page.setContent(docHtml, { waitUntil: 'load' });
      await fontsSettled(page);
      await page
        .waitForFunction(() => Array.from(document.images).every((i) => i.complete), null, { timeout: 30000 })
        .catch(() => {});
      // Same dimensional fix as printSection: preview numbers and the layout
      // auto chooser must describe the SAME blocks the print pass will lay
      // out; a vh cover measured live here would disagree with its sheet.
      const vhClamped = await page.evaluate(clampViewportSizedBlocksInPage, {
        targetPx: Math.round(usableH * 96),
      });
      const m = await page.evaluate(measureBlockInPage, 'main');
      let inspector = null;
      if (opts.collectInspector) {
        inspector = await page.evaluate(collectInspectorInPage, {
          rootSelector: 'main',
          maxElements: INSPECTOR_MAX_ELEMENTS,
        });
        inspector.sectionId = sections[i].id;
        inspector.title = sections[i].title ?? null;
        inspector.vhClamped = vhClamped.clamped;
      }
      const hIn = m.h / 96;
      const wIn = m.w / 96;
      const heightBound = hIn > usableH;
      const scaleUsed = Math.min(1, usableH / hIn, usableW / wIn) * (heightBound ? 0.985 : 1);
      let shot = null;
      if (opts.shotDir && m.h > 0 && m.h <= 8000) {
        const file = path.join(opts.shotDir, `sheet-${i}.jpg`);
        try {
          await page.locator('main').screenshot({ path: file, type: 'jpeg', quality: 78 });
          shot = file;
        } catch {
          shot = null; // a preview without its picture is still a preview
        }
      }
      out.push({
        id: sections[i].id,
        title: sections[i].title ?? null,
        heightPx: Math.round(m.h),
        widthPx: Math.round(m.w),
        scaleUsed,
        widthScaleUsed: Math.min(1, usableW / wIn),
        contentHeightPx: Math.round(m.h * scaleUsed),
        usableHeightPx: Math.round(usableH * 96),
        lastBlockKind: m.lastBlockKind,
        brokenImages: m.brokenImages,
        vhClamped: vhClamped.clamped,
        shot,
        ...(inspector ? { inspector } : {}),
      });
      if (opts.onProgress) opts.onProgress('measured', { index: i + 1, total: sections.length, id: sections[i].id });
    } finally {
      await gated.close();
    }
  }
  return out;
}

/**
 * Print every section to its own one-page PDF; returns per-section info.
 */
export async function runPass(browser, templateHtml, sections, geo, workdir, onProgress, opts = {}) {
  const files = [];
  const perSection = [];
  for (let i = 0; i < sections.length; i++) {
    const f = path.join(workdir, `pg-${i}.pdf`);
    const measure = await printSection(browser, templateHtml, sections[i].html, f, geo, opts);
    const doc = await PDFDocument.load(fs.readFileSync(f));
    const pages = doc.getPageCount();
    if (measure.inspector) {
      measure.inspector.sectionId = sections[i].id;
      measure.inspector.title = sections[i].title ?? null;
    }
    perSection.push({ id: sections[i].id, title: sections[i].title ?? null, pages, ...measure });
    files.push(f);
    if (onProgress) onProgress('section', { index: i + 1, total: sections.length, id: sections[i].id, pages });
  }
  return { files, perSection };
}

// (writeOutline moved to finalize.js so flow mode can write it on a loaded
// document — one implementation, both producers)

/**
 * Parse a CSS color to {r,g,b} in 0..1 for PDF painting. Supports #rgb,
 * #rrggbb, rgb()/rgba() (numeric or percent channels) and a small keyword
 * table. Fully transparent or unparsable -> null (caller keeps white).
 * @param {string} css
 * @returns {{r:number,g:number,b:number}|null}
 */
export function cssColorToRgb(css) {
  if (!css) return null;
  const s = String(css).trim().toLowerCase();
  const clamp3 = ({ r, g, b }) => ({
    r: Math.min(1, Math.max(0, r)),
    g: Math.min(1, Math.max(0, g)),
    b: Math.min(1, Math.max(0, b)),
  });
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(s);
  if (hex) {
    const h = hex[1];
    const f = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    return clamp3({
      r: parseInt(f.slice(0, 2), 16) / 255,
      g: parseInt(f.slice(2, 4), 16) / 255,
      b: parseInt(f.slice(4, 6), 16) / 255,
    });
  }
  const fn = /^rgba?\(([^)]+)\)$/.exec(s);
  if (fn) {
    const parts = fn[1].split(/[,\s/]+/).filter(Boolean);
    if (parts.length >= 3) {
      const ch = (v) => (v.endsWith('%') ? parseFloat(v) / 100 : parseFloat(v) / 255);
      const rgbv = { r: ch(parts[0]), g: ch(parts[1]), b: ch(parts[2]) };
      if ([rgbv.r, rgbv.g, rgbv.b].every(Number.isFinite)) {
        if (parts[3] !== undefined && parseFloat(parts[3]) === 0) return null;
        return clamp3(rgbv);
      }
    }
  }
  const NAMED = {
    white: '#ffffff', black: '#000000', silver: '#c0c0c0', gray: '#808080',
    grey: '#808080', navy: '#000080', blue: '#0000ff', teal: '#008080',
    aqua: '#00ffff', green: '#008000', lime: '#00ff00', olive: '#808000',
    yellow: '#ffff00', orange: '#ffa500', red: '#ff0000', maroon: '#800000',
    fuchsia: '#ff00ff', purple: '#800080', ivory: '#fffff0', beige: '#f5f5dc',
    snow: '#fffafa', ghostwhite: '#f8f8ff',
  };
  if (NAMED[s]) return cssColorToRgb(NAMED[s]);
  return null;
}

/**
 * Content stream that paints the full page rect with one color. Rounded to
 * 3 decimal places so identical input always serializes identically.
 */
function buildBackgroundStream(w, h, c) {
  const ch = (v) => Math.round(Math.min(1, Math.max(0, Number(v) || 0)) * 1000) / 1000;
  const ops = `${ch(c.r)} ${ch(c.g)} ${ch(c.b)} rg\n0 0 ${w} ${h} re\nf\n`;
  return Buffer.from(ops, 'latin1');
}

/**
 * Merge one-page PDFs centered onto the final geometry via pdf-lib.
 * Pure vector rescale: text stays selectable, nothing rasterizes.
 * Copying the source page itself (not embedding it as an XObject) is what
 * preserves hyperlinks: embedPage drops link annotations, copyPages keeps
 * them (remapped to the new page object).
 * When `opts.bgColor` is set, each final page's content stream gets the
 * full-page fill PREPENDED, so the document's own background (e.g. a dark
 * theme) covers the whole sheet, margins included.
 * Metadata is deterministic: fixed timestamps, `colophon:<hash>` keyword,
 * content-derived /ID, colophon Producer — save() runs updateMetadata:false
 * or pdf-lib overwrites Producer/ModDate (verified empirically).
 * @param {Array<{file?: string, pdfBytes?: Buffer}>} items per-section PDFs
 * @param {object} [opts] { title, author, subject, creator, outline,
 *   bgColor, contentHash }
 */
export async function mergeCentered(items, outPath, geo, opts = {}) {
  const dst = await PDFDocument.create();
  if (opts.creator) dst.setCreator(opts.creator);
  if (opts.title) dst.setTitle(opts.title);
  if (opts.author) dst.setAuthor(opts.author);
  if (opts.subject) dst.setSubject(opts.subject);
  const bgStream = opts.bgColor ? buildBackgroundStream(geo.W, geo.H, opts.bgColor) : null;
  const pages = [];
  for (const item of items) {
    const bytes = item.pdfBytes ?? fs.readFileSync(item.file);
    const srcDoc = await PDFDocument.load(bytes);
    const [copied] = await dst.copyPages(srcDoc, [0]);
    const p = srcDoc.getPages()[0];
    const s = Math.min(geo.W / p.getWidth(), geo.H / p.getHeight());
    copied.scaleContent(s, s);
    const w = p.getWidth() * s;
    const h = p.getHeight() * s;
    copied.translateContent((geo.W - w) / 2, (geo.H - h) / 2);
    if (bgStream) {
      // PREPEND the full-page fill: it must paint UNDER the section content,
      // not over it. Replace the Contents array wholesale (robust regardless
      // of pdf-lib's PDFArray mutation surface).
      const oldArr = copied.node.Contents();
      const existing = [];
      for (let i = 0; i < oldArr.size(); i++) existing.push(oldArr.get(i));
      const bgRef = dst.context.register(dst.context.stream(bgStream));
      copied.node.set(PDFName.of('Contents'), dst.context.obj([bgRef, ...existing]));
    }
    const np = dst.addPage(copied);
    np.setSize(geo.W, geo.H);
    pages.push(np);
  }
  if (opts.outline && opts.outline.length) {
    writeOutline(dst, pages, opts.outline);
  }
  // Shared with flow mode (finalize.js), which prints outside pdf-lib and
  // finalises the bytes on disk — same Producer, same dates, same /ID rule.
  applyDeterministicMetadata(dst, opts);
  // Content-identical resources arrive duplicated. Measured: Chromium subsets
  // fonts PER SECTION PRINT (28 /FontFile copies on the Kitch deck) and their
  // contents are distinct, so only content-level dedup is trip-safe here —
  // the byte-level collapse the plan measured comes from `--flow` printing
  // the body once instead of once per section.
  const deduped = dedupeIdenticalStreams(dst);
  const outBytes = await dst.save({ useObjectStreams: false, updateMetadata: false });
  fs.writeFileSync(outPath, outBytes);
}

/**
 * Orchestrate one full pass (master or email) end to end.
 * @param {object} geo resolved geometry {W,H,W_IN,H_IN,contentW,margins}
 */
export async function runPassFull(browser, templateHtml, sections, geo, workdir, onProgress, opts = {}) {
  const pass = await runPass(browser, templateHtml, sections, geo, workdir, onProgress, opts);
  const spills = pass.perSection.filter((p) => p.pages !== 1);
  if (spills.length) {
    throw new Error(`SPILL PAGES (section exceeded one page): ${JSON.stringify(spills)}`);
  }
  // Per-pass filename: the master and email passes share the workdir, and a
  // fixed name would let the second pass CLOBBER the first (found 2026-09-29:
  // with email:true the master output was silently the email variant).
  const outPath = path.join(workdir, (opts.passName || 'pass') + '.pdf');
  await mergeCentered(pass.files.map((f) => ({ file: f })), outPath, geo, opts);
  pass.files.forEach((f) => fs.unlinkSync(f));
  if (onProgress) onProgress('pass-done', { sections: sections.length, outPath });
  return { outPath, perSection: pass.perSection };
}

/**
 * Deterministic input digest: sha256 over the source bytes (or the URL, for
 * remote inputs — the fetch happens later, and a changed document behind a
 * stable URL is a different-input problem, not a determinism bug) plus every
 * option that can change output bytes. Recorded as the PDF's keyword.
 */
export function hashInput(inputPath, options) {
  const h = crypto.createHash('sha256');
  if (/^https?:\/\//i.test(inputPath)) {
    h.update('url\0' + inputPath);
  } else {
    h.update(fs.readFileSync(inputPath));
  }
  h.update('options\0');
  h.update(JSON.stringify([
    options.selector ?? null,
    options.format ?? null,
    options.orientation ?? null,
    options.margins ?? null,
    options.contentWidth ?? null,
    options.contentMaxWidth ?? null,
    options.background ?? null,
    options.teaser ?? null,
    options.email ?? false,
    options.outline ?? false,
    options.title ?? null,
    options.author ?? null,
    options.subject ?? null,
    options.waitFor ?? null,
    options.waitTimeout ?? null,
  ]));
  // Flow is opt-in, and its options are hashed ONLY when it is on: adding a
  // key to the array above would change the digest (and therefore every byte)
  // of section-mode output for existing users, which this release must not do.
  // NOTE: this if lives OUTSIDE the block comment on purpose. It was once
  // glued to the last comment line, and then --flow, --page-numbers and
  // fill presets never reached the digest: two competing configurations
  // could report the same input hash. This line must execute.
  if (options.flow) h.update('flow\0' + (options.pageNumbers ? 'page-numbers' : ''));
  if (
    options.flow &&
    (options.pageHeader != null ||
      options.pageHeaderSkipFirst ||
      options.skipFirstPageHeader ||
      options.pageHeaderSkipFirstPage ||
      options.skipFirstPage)
  ) {
    h.update(
      'page-header\0' +
        JSON.stringify({
          text: options.pageHeader ?? null,
          skipFirst: !!(options.pageHeaderSkipFirst || options.skipFirstPageHeader || options.pageHeaderSkipFirstPage || options.skipFirstPage),
        })
    );
  }

  // W2/W3 options change bytes too, but they are all opt-in: hashing them
  // only when set keeps the digest (and therefore every byte) of a default
  // section-mode run EXACTLY where v0.7 left it.
  if (options.layout === 'auto' || options.toc || options.pageFooter || options.footerFromTitle || (options.fill && options.fill !== 'balanced')) {
    h.update(
      'extra\0' +
        JSON.stringify({
          layout: options.layout || null,
          toc: !!options.toc,
          pageFooter: options.pageFooter || null,
          footerFromTitle: !!options.footerFromTitle,
          fill: options.fill || null,
        })
    );
  }
  // Standards and finishing passes change the output bytes too. They are all
  // opt-in, so default section-mode digests stay stable unless one is asked
  // for; a tagged run and an untagged run can never share an input hash.
  if (options.tagged || options.pdfa || options.minify || options.watermark) {
    h.update(
      'finish\0' +
        JSON.stringify({
          tagged: !!options.tagged,
          pdfa: !!options.pdfa,
          minify: !!options.minify,
          watermark: options.watermark || null,
        })
    );
  }
  // PDF 2.0 pack: claims and embedded attachments change the output bytes.
  // Opt-in so every existing 1.7-mode digest stays where it was.
  if (options.pdfa4 || options.tagged2 || (Array.isArray(options.attachments) && options.attachments.length)) {
    const attachments = Array.isArray(options.attachments) ? options.attachments : [];
    h.update(
      'pdf2\0' +
        JSON.stringify({
          pdfa4: !!options.pdfa4,
          pdfa4Conformance: options.pdfa4Conformance ?? null,
          tagged2: !!options.tagged2,
          attachments: attachments.map((a) => ({
            name: a.name ?? null,
            data: a.data ?? null,
            encoding: a.encoding ?? null,
            mimeType: a.mimeType ?? null,
            description: a.description ?? null,
            afRelationship: a.afRelationship ?? null,
          })),
        })
    );
  }
  // Page-budget fitting changes output bytes (scale, layout, template), so the
  // budget and fit options join the digest when present. Opt-in: a default
  // section-mode run with no budget keeps the digest it had before.
  if (options.maxPages != null || options.fit != null) {
    const fit = options.fit || {};
    h.update(
      'fit\0' +
        JSON.stringify({
          maxPages: options.maxPages ?? null,
          slot: fit.slot ?? null,
          alternateTemplate: fit.alternateTemplate ?? null,
        })
    );
  }
  // Print and e-invoice profiles change the output tail, page boxes, content
  // streams and embedded XML. Opt-in so every existing digest stays stable.
  if (
    options.print ||
    options.pdfx != null ||
    options.bleed != null ||
    options.cropMarks != null ||
    options.iccProfile != null ||
    options.iccProfileName != null ||
    options.impose != null ||
    options.gutter != null ||
    (Array.isArray(options.spotColors) && options.spotColors.length) ||
    options.einvoice ||
    options.einvoiceXml != null ||
    options.invoiceData != null ||
    options.einvoiceFileName != null ||
    options.einvoiceConformance != null ||
    options.einvoiceVersion != null
  ) {
    const spots = Array.isArray(options.spotColors) ? options.spotColors : options.spotColors != null ? [options.spotColors] : [];
    let imposeHash = null;
    let gutterHash = null;
    if (options.impose != null || options.gutter != null) {
      try {
        const normalized = normalizeImposeOption(options.impose);
        if (normalized) {
          imposeHash = normalized;
          let g = options.gutter == null ? PRINT_DEFAULT_GUTTER_IN : options.gutter;
          if (typeof g === 'string') g = g.trim() ? Number(g) : g;
          gutterHash = typeof g === 'number' && Number.isFinite(g) ? Math.round(g * 10000) / 10000 : g;
        } else {
          gutterHash = options.gutter ?? null;
        }
      } catch {
        imposeHash = options.impose ?? null;
        gutterHash = options.gutter ?? null;
      }
    }
    const printPayload = {
      print: !!options.print,
      pdfx: options.pdfx ?? null,
      bleed: options.bleed ?? null,
      cropMarks: options.cropMarks ?? null,
      iccProfile: options.iccProfile ?? null,
      iccProfileName: options.iccProfileName ?? null,
      spotColors: spots,
      einvoice: !!options.einvoice,
      einvoiceXml: (() => {
        if (options.einvoiceXml != null) return options.einvoiceXml;
        if (options.invoiceData == null) return null;
        try {
          return buildCrossIndustryInvoiceXml(options.invoiceData, {
            conformance: options.einvoiceConformance ?? undefined,
          });
        } catch {
          return options.invoiceData;
        }
      })(),
      einvoiceFileName: options.einvoiceFileName ?? null,
      einvoiceConformance: options.einvoiceConformance ?? null,
      einvoiceVersion: options.einvoiceVersion ?? null,
    };
    // Only present when imposition is asked for, so existing print/einvoice
    // digests stay byte-identical for runs that do not impose.
    if (imposeHash != null || gutterHash != null) {
      printPayload.impose = imposeHash;
      printPayload.gutter = gutterHash;
    }
    h.update('print-einvoice\0' + JSON.stringify(printPayload));
  }
  if (options.showHidden) {
    h.update('show-hidden\0' + '1');
  }
  return h.digest('hex').slice(0, 16);
}

/**
 * Resolve final-page geometry + content width from options.
 * Portrait is the default — web documents are written top-down and A4
 * portrait is the sheet they mean; landscape remains available for
 * slide-deck-style documents via `--orientation landscape`.
 * @returns {object} {W,H (pt), W_IN,H_IN (inches), contentW (px), margins}
 */
export function resolveGeometry(options = {}) {
  const format = (options.format || 'a4').toLowerCase();
  const base = PAGE_GEOMETRY[format] || PAGE_GEOMETRY.a4;
  const orientation = (options.orientation || 'portrait').toLowerCase();
  const landscape = orientation === 'landscape';
  const margins = { ...DEFAULT_MARGINS, ...(options.margins || {}) };
  // Inches are DERIVED from the chosen format's points (72/inch), never
  // hard-coded: `--format letter` used to print into an A4-shaped box
  // (8.27x11.69in) and then merge onto a 612x792pt letter page, so the page
  // Chromium laid out was not the page the document landed on. Found by the
  // preview's sheet-size test, 2026-10-16.
  const round2 = (n) => Math.round(n * 100) / 100;
  const W_IN = round2((landscape ? base.W : base.H) / 72);
  const H_IN = round2((landscape ? base.H : base.W) / 72);
  // The printable column: the sheet minus its side margins. This is the width
  // Chromium lays the printed page out in, so it is the ceiling for the
  // layout — see clampContentWidth for the 0.902 story.
  const columnW = Math.round((W_IN - margins.left - margins.right) * 96);
  if (!(columnW > 0) || !(H_IN - margins.top - margins.bottom > 0)) {
    throw new Error(
      `margins leave no printable area: ${margins.left}+${margins.right}in of a ${W_IN}in sheet, ` +
        `${margins.top}+${margins.bottom}in of ${H_IN}in`
    );
  }
  // Layout width for the printed page: detected/requested width, capped at the
  // column. `--content-width` can narrow it; nothing can widen it past paper.
  const contentW = clampContentWidth(options.contentWidth ?? columnW, columnW);
  // Width the SOURCE is rendered at while measuring. Deliberately not the
  // print width: a 1026px deck measured at 698px would trip its own tablet
  // media queries, so detection would describe a page nobody prints.
  const loadW = clampLoadWidth(landscape ? CONTENT_W : PORTRAIT_CONTENT_W);
  return {
    W: landscape ? base.W : base.H,
    H: landscape ? base.H : base.W,
    W_IN,
    H_IN,
    columnW,
    contentW,
    loadW,
    margins,
  };
}

/** Resolve final output paths from options and the input path or URL. */
export function resolveOutputs(inputPath, options = {}) {
  const isUrl = /^https?:\/\//i.test(inputPath);
  let base;
  if (isUrl) {
    // Derive a filename from the URL path's last segment; fall back sensibly.
    let seg = '';
    try {
      seg = decodeURIComponent(new URL(inputPath).pathname.split('/').filter(Boolean).pop() || '');
    } catch { /* keep empty */ }
    base = seg.replace(/\.html?$/i, '') || 'colophon-output';
  } else {
    base = inputPath.replace(/\.html?$/i, '');
  }
  const master = options.out || base + '.pdf';
  const email = options.emailOut || master.replace(/\.pdf$/i, '-email.pdf');
  return { master, email };
}

export async function convert(inputPath, raw = {}) {
  // A preset is a documented bundle of defaults folded UNDER explicit options
  // (src/presets.js). Applied here, not just in the CLI, so the HTTP API can
  // use the same vocabulary; the CLI validates the name for a friendly error.
  // Profile defaults fold over the preset and under explicit flags, so a
  // contract (accessible/archive/document) can be combined with document
  // furniture (book/contract/invoice) without either silently winning.
  let options = raw.preset ? applyPreset(raw.preset, raw) : raw;
  options = applyProfile(options.profile, options);
  // Flow-only running header: validate options and normalize the skip-first
  // aliases before any render work. {title} resolves at print time once the
  // source document's title is known; {page}/{pages} stay print-engine counters.
  {
    const headerSkipFirst = options.pageHeaderSkipFirst ?? options.skipFirstPageHeader ?? options.pageHeaderSkipFirstPage ?? options.skipFirstPage ?? false;
    if (options.pageHeader != null) {
      if (typeof options.pageHeader !== 'string') {
        throw new Error('pageHeader must be a string');
      }
      if (!options.pageHeader.trim()) {
        throw new Error('pageHeader must be a non-empty string');
      }
      if (typeof headerSkipFirst !== 'boolean') {
        throw new Error('pageHeaderSkipFirst must be a boolean');
      }
      if (options.flow !== true) {
        throw new Error('pageHeader applies to --flow only: running headers are printed in the top margin of the single flow print. Pass --flow (or --layout flow).');
      }
      options = { ...options, pageHeaderSkipFirst: headerSkipFirst };
    } else if (headerSkipFirst) {
      throw new Error('pageHeaderSkipFirst requires pageHeader');
    }
  }
  // Flow-only running footer: validate before any render work. {title}
  // resolves at print time once the source document's title is known;
  // {page}/{pages} stay print-engine counters in the bottom margin.
  if (options.pageFooter != null) {
    if (typeof options.pageFooter !== 'string') {
      throw new Error('pageFooter must be a string');
    }
    if (!options.pageFooter.trim()) {
      throw new Error('pageFooter must be a non-empty string');
    }
    if (options.flow !== true) {
      throw new Error('pageFooter applies to --flow only: running footers are printed in the bottom margin of the single flow print. Pass --flow (or --layout flow).');
    }
  }
  // Structured invoice data authors the CII XML before the einvoice contract
  // is validated, so the generated XML goes through the same inference,
  // preflight and receipt path as a caller-supplied --einvoice-xml.
  if (options.invoiceData != null) {
    if (options.einvoiceXml != null) {
      throw new Error('invoiceData cannot combine with einvoiceXml: provide structured invoice data or XML, not both');
    }
    const invoiceXml = buildCrossIndustryInvoiceXml(options.invoiceData, {
      conformance: options.einvoiceConformance ?? undefined,
    });
    options = { ...options, einvoice: true, einvoiceXml: invoiceXml };
  }
  // Print (PDF/X) and e-invoice (Factur-X PDF/A-3b) contracts are validated
  // before any render work: bad options, bad ICC/XML, and conflicting claims
  // must fail as usage errors, not after a browser run.
  const printSpec = normalizePrintOptions(options);
  const einvoiceSpec = normalizeEinvoiceOptions(options);
  if ((printSpec.print || einvoiceSpec.einvoice) && options.flow !== true) {
    const which = printSpec.print ? 'print (PDF/X)' : 'einvoice (Factur-X)';
    throw new Error(
      `${which} applies to --flow only: the standards tail and page boxes land on the finished single print. Pass --flow (or --layout flow).`
    );
  }
  // Validate PDF 2.0 claim/attachment options before any render work.
  const pdf2 = normalizePdf2Options(options);
  if (pdf2.pdfa4 || pdf2.tagged2 || pdf2.attachments.length) {
    options = {
      ...options,
      pdfa4: pdf2.pdfa4,
      pdfa4Conformance: pdf2.pdfa4Conformance,
      tagged2: pdf2.tagged2,
      attachments: pdf2.attachments,
    };
  }
  // A page budget requires a page count to check against; the verification
  // pass is what produces it. Fail before doing any render work rather than
  // pretending a budget was enforced.
  if (options.maxPages != null && options.verify === false) {
    throw new Error('maxPages requires verification: remove verify:false / --no-verify to enforce a page budget');
  }
  if (options.maxPages != null) {
    const n = Number(options.maxPages);
    if (!Number.isInteger(n) || n < 1) throw new Error('maxPages must be a positive integer');
    options = { ...options, maxPages: n };
  }
  // Validate fit options before any render: an alternate template without a
  // slot marker (or a fit object without a budget) is a usage error, not a
  // silent no-op.
  const fitSpec = prepareFit(options.fit, options.maxPages);
  if (raw.preset && !PRESET_NAMES.includes(raw.preset)) {
    throw new Error(`unknown preset "${raw.preset}" (known presets: ${PRESET_NAMES.join(', ')})`);
  }
  if (options.contentThreshold != null) {
    const t = Number(options.contentThreshold);
    if (!Number.isFinite(t) || t < 0 || t > 1) {
      throw new Error('contentThreshold must be a number between 0 and 1');
    }
    options = { ...options, contentThreshold: t };
  }
  const { onProgress } = options;
  const isUrl = /^https?:\/\//i.test(inputPath);  if (!isUrl && !fs.existsSync(inputPath)) {
    throw new Error(`Input not found: ${inputPath}`);
  }
  // Local sibling image inlining is only for a caller-chosen local file. URL
  // inputs, replay (temp snapshot), the HTTP service and explicit internal
  // opt-outs get no filesystem asset reads at all; a local file is confined
  // to its own directory's real path.
  let localAssetRoot = null;
  if (!isUrl && !options._replay && !options._noLocalAssets) {
    try {
      localAssetRoot = path.dirname(fs.realpathSync(inputPath));
    } catch {
      localAssetRoot = path.dirname(path.resolve(inputPath));
    }
  }
  // A watermark is semantics, not plumbing: a blank one cannot be silenced
  // later, so looking at it costs nothing here and everything if we wait
  // until after the browser has printed.
  if (options.watermark != null && String(options.watermark).trim() === '') {
    throw new Error('watermark: text is required (non-empty)');
  }
  // Measured constraint (veraPDF 1.30.3, SPEC §6): the PDF/A-2 model rejects
  // the pdfuaid identification schema — even declared exactly as its own
  // metadata fixer declares it — and rejects its own ExtensionSchema
  // container property, so one XMP packet cannot carry the attested PDF/A
  // identification AND the PDF/UA-1 identifier. One claim per print.
  if (options.pdfa && options.tagged) {
    throw new Error(
      '--pdfa and --tagged cannot combine: one XMP packet cannot carry the attested PDF/A identification and the PDF/UA-1 identifier at the validator build this pipeline is measured against (see SPEC §6); pick one claim'
    );
  }
  // Fail fast on bad output locations BEFORE launching the browser / doing
  // minutes of print work (a careless -o typo should not cost a full run).
  const outputs = resolveOutputs(inputPath, options);
  for (const f of [outputs.master, ...(options.email ? [outputs.email] : [])]) {
    if (!fs.existsSync(path.dirname(f))) {
      throw new Error(`Output directory not found: ${path.dirname(f)}`);
    }
  }
  const geo = resolveGeometry(options);
  const workdir = makeWorkdir();
  try {
    // A caller-supplied browser (batch runs reuse one launch) outlives this
    // call; one we launched ourselves is closed here. Two try levels, two
    // ownership rules: the inner one owns the browser, the outer the workdir.
    const owned = options.browser ? null : await chromium.launch(launchOptions(options));
    const browser = options.browser || owned;
    try {
      // Bundle capture records the actual engine version; bundle replay refuses
      // a different browser build before rendering (engine drift = byte drift).
      if (typeof browser.version === 'function') {
        let actualVersion = null;
        try {
          actualVersion = await browser.version();
        } catch {
          actualVersion = null;
        }
        if (options._capture && actualVersion && !options._capture.browserVersion) {
          options._capture.browserVersion = actualVersion;
        }
        if (options._requireBrowserVersion && actualVersion !== options._requireBrowserVersion) {
          const message =
            `Bundle engine mismatch: captured with Chromium ${options._requireBrowserVersion}, ` +
            `this runtime launches ${actualVersion || 'unknown'}. Replay in the pinned engine or pass allowEngineMismatch.`;
          if (options._allowEngineMismatch) {
            if (options._engineState) options._engineState.browserMismatch = true;
          } else {
            const err = new Error(message);
            err.code = 'ENGINE_MISMATCH';
            throw err;
          }
        }
      }
      if (onProgress) onProgress('start', { inputPath });
      // Count every blocked request centrally and pass the wrapped progress
      // down so security blocks surface in whatever reporting the caller uses.
      // Count URLs, not attempts: the load, measure and print passes each ask
      // for the same asset again.
      const blockedUrls = new Set();
      let blockedCount = 0;
      const blockedDetails = [];
      const progress = (event, data) => {
        if (event === 'blocked' && !blockedUrls.has(data.url)) {
          blockedUrls.add(data.url);
          blockedCount++;
          // Keep the reason and a bounded sample of URLs: a count alone cannot
          // tell "you asked for offline mode" from "your logo never loaded".
          if (blockedDetails.length < 50) blockedDetails.push({ url: data.url, reason: data.reason });
        }
        if (onProgress) onProgress(event, data);
      };
      const proxy = await createFilteringProxy({
        offline: !!options.offline,
        replay: Boolean(options._replay && options._replay.entries),
        allowNet: options.allowNet,
        onBlocked: (info) => progress('blocked', info),
      });
      const secOpts = {
        offline: options.offline,
        allowNet: options.allowNet,
        onProgress: progress,
        capture: options._capture || null,
        replay: options._replay || null,
        _proxy: proxy,
      };
      try {
      const {
        templateHtml,
        detection,
        prelude,
        footerHtml,
        background,
        contentMaxWidth,
        contentWidthRequested,
        docTitle,
        audit,
        a11y,
        inlinedAssets,
        sourceLang,
        sourceText,
        sourceBodyHeightPx,
        resources,
        pdf2Source,
      } = await loadAndExtract(browser, inputPath, options.selector, {
          loadW: geo.loadW,
          columnW: geo.columnW,
          background: options.background,
          // `contentWidth` is the documented layout width; contentMaxWidth is
          // the older name for the same thing. Either narrows the layout, and
          // the column cap still applies.
          contentMaxWidth: options.contentWidth ?? options.contentMaxWidth,
          waitFor: options.waitFor,
          waitTimeout: options.waitTimeout,
          auditA11y: !!options.auditA11y,
          collectPdf2: !!(pdf2.pdfa4 || pdf2.tagged2),
          collectEngineeringModels: pdf2.pdfa4 && pdf2.pdfa4Conformance === '4e',
          teaser: options.teaser || null,
          showHidden: !!options.showHidden,
          pageTimeout: options.pageTimeout,
          realText: !!(options.tagged || options.tagged2),
          localAssetRoot,
          ...secOpts,
        });
      if (onProgress) onProgress('detected', detection);
      // whole-document detection already covers the prelude — don't double it.
      const sections = withPrelude(
        mergeFooter(detection.sections, footerHtml),
        detection.strategy === 'whole-document' ? null : prelude
      );
      const limited = options.teaser ? sections.slice(0, options.teaser) : sections;
      const expectedSourceText = sourceText;
      // ---------------------------------------------------- layout auto
      // Explicit --flow always wins. With --layout auto the chooser measures
      // every section first (the numbers printSection starts from) and picks
      // flow only when the plan's rule says so: more sheet area wasted than
      // the target allows, or a section starting to shrink below the floor.
      // The result states what was picked AND the arithmetic behind it.
      let layoutChoice = null;
      let useFlow = options.flow === true;
      if (!useFlow && options.layout === 'auto') {
        const measured = await measureSections(browser, templateHtml, limited, geo, { ...secOpts, waitFor: options.waitFor, waitTimeout: options.waitTimeout });
        layoutChoice = chooseLayout({
          sections: measured,
          usablePx: Math.round((geo.H_IN - geo.margins.top - geo.margins.bottom) * 96),
          targetFill: options.targetFill ?? 0.7,
        });
        if (onProgress) onProgress('layout-chosen', layoutChoice);
        useFlow = layoutChoice.picked === 'flow';
      }
      if (
        !useFlow &&
        detection.strategy === 'whole-document' &&
        detection.fallbackFrom === 'semantic-children' &&
        options.layout !== 'deck' &&
        !options.email &&
        !options.inspector &&
        sourceBodyHeightPx > Math.round((geo.H_IN - geo.margins.top - geo.margins.bottom) * 96) * 2
      ) {
        useFlow = true;
        layoutChoice = {
          picked: 'flow',
          reason: 'whole-document coverage fallback exceeds two sheets',
        };
      }
      // One section per sheet is a design promise, not a licence to print 4 pt
      // type. Unless --layout deck was asked for, a section that would have to
      // shrink below a readable size makes the document flow instead.
      const usablePx = Math.round((geo.H_IN - geo.margins.top - geo.margins.bottom) * 96);
      if (
        !useFlow &&
        options.layout == null &&
        !options.email &&
        !options.inspector &&
        sourceBodyHeightPx > usablePx
      ) {
        const measured = await measureSections(browser, templateHtml, limited, geo, { ...secOpts, waitFor: options.waitFor, waitTimeout: options.waitTimeout });
        const floor =
          detection.strategy === 'page-section-class' || detection.strategy === 'data-attribute'
            ? READABLE_SCALE_DECK
            : READABLE_SCALE;
        // Only height is a reason to flow. Flow cannot narrow a wide table or a
        // wide block, it can only cut it off, so width keeps shrinking.
        const tall = measured.filter((m) => (m.scaleUsed ?? 1) < (m.widthScaleUsed ?? 1) * 0.98);
        const smallest = Math.min(1, ...tall.map((m) => m.scaleUsed ?? 1));
        if (smallest < floor) {
          useFlow = true;
          layoutChoice = {
            picked: 'flow',
            reason: `one sheet per section would shrink the type to ${Math.round(smallest * 100)}%`,
          };
          if (onProgress) onProgress('layout-chosen', layoutChoice);
        }
      }
      const sectionPlannedPages =
        (options.toc ? estimateTocPages(limited.length) : 0) + limited.length;
      const reflowForBudget =
        !useFlow &&
        options.maxPages != null &&
        sectionPlannedPages > options.maxPages &&
        !options.email;
      if (reflowForBudget) useFlow = true;
      const fitInitialLayout = reflowForBudget || !useFlow ? 'section' : 'flow';
      // The digest must reflect the layout the run actually used, or two
      // runs of the same input with the same auto options could share a /ID
      // while producing a different number of pages.
      const hashedOpts = useFlow && !options.flow ? { ...options, flow: true } : options;
      // Resolved source models change the output bytes too (3D streams and
      // annotations), so fold their names/descriptions/bytes into the digest.
      // Only when models are present, so every existing digest stays stable.
      let effectiveContentHash = options._contentHash || hashInput(inputPath, hashedOpts);
      if (
        !options._contentHash &&
        pdf2Source &&
        Array.isArray(pdf2Source.models) &&
        pdf2Source.models.length
      ) {
        const h = crypto.createHash('sha256');
        h.update(effectiveContentHash);
        for (const model of pdf2Source.models) {
          h.update('\0engineering-model\0');
          h.update(String(model.name || ''));
          h.update('\0');
          h.update(String(model.description || ''));
          h.update('\0');
          h.update(model.bytes);
        }
        effectiveContentHash = h.digest('hex').slice(0, 16);
      }
      const docOpts = {
        title: options.title || docTitle || null,
        author: options.author || null,
        subject: options.subject || null,
        creator: options.creator || null,
        outline: options.outline
          ? limited.map((s, i) => ({
              title: s.title || s.id || `Section ${i + 1}`,
              page: (options.toc ? estimateTocPages(limited.length) : 0) + i,
            }))
          : null,
        bgColor: cssColorToRgb(background),
        // Replay supplies the captured content hash: the snapshot temp path is
        // not the original input, and the PDF /ID + keyword must match exactly.
        contentHash: effectiveContentHash,
        offline: options.offline,
        allowNet: options.allowNet,
        capture: options._capture || null,
        replay: options._replay || null,
        onProgress: progress,
        _proxy: proxy,
      };
      // ---------------------------------------------------------- flow
      // Opt-in: let Chromium paginate the whole body once. Nothing is
      // merged, so the deterministic tail runs on the printed file, and every
      // page record is measured from that file rather than from the DOM (the
      // DOM has no idea where Chromium broke the pages).
      const headerTitle = options.title || docTitle || '';
      const footerTemplate = options.pageFooter != null
        ? options.pageFooter
        : (options.footerFromTitle && docTitle ? docTitle : null);
      const runningFooter = footerTemplate != null
        ? resolvePageFooter(footerTemplate, headerTitle)
        : null;
      const runningHeader = options.pageHeader != null
        ? resolvePageHeader(options.pageHeader, headerTitle)
        : null;
      const pageHeaderSkipFirst = options.pageHeaderSkipFirst === true;
      let flowCandidateSeq = 0;

      /** Print one complete flow candidate and analyze its pages. */
      const printFlowCandidate = async ({ scale, template, tag }) => {
        const seq = ++flowCandidateSeq;
        const key = `${tag}-${seq}-${String(scale).replace('.', '_')}`;
        const docFor = (bodyHtml) =>
          buildFlowDocument(template, bodyHtml, {
            pageNumbers: !!options.pageNumbers,
            pageFooter: footerTemplate,
            pageHeader: options.pageHeader ?? null,
            pageHeaderTitle: headerTitle,
            pageHeaderSkipFirst,
            fill: options.fill,
            lang: sourceLang,
          });
        if (onProgress) onProgress('print-flow', { sections: limited.length, scale });
        const bodyHtml = limited.map((s) => s.html).join('\n');
        const rawPath = path.join(workdir, `flow-${key}.pdf`);
        const dom = await printFlow(browser, docFor(bodyHtml), rawPath, geo, {
          ...secOpts,
          waitFor: options.waitFor,
          waitTimeout: options.waitTimeout,
          scale,
          // PDF/UA-2 needs Chromium's structure tree too; `tagged2` without
          // `tagged` still asks the engine for tagged output (the tail then
          // upgrades it to PDF 2.0).
          tagged: !!(options.tagged || options.tagged2),
        });
        const analysis = await analyzeFlowPdf(rawPath, geo);
        return { scale, template, analysis, dom, rawPath };
      };

      /** TOC convergence (bounded at 3 passes) for one printed candidate. */
      const settleFlowToc = async ({ scale, template, analysis, dom, rawPath, key }) => {
        if (!options.toc) return { analysis, dom, rawPath, tocInfo: null };
        const tocSheets = estimateTocPages(limited.length);
        // In flow mode the TOC is a BLOCK, not a guaranteed sheet — it can
        // share sheet 1 with the first sections. So there is no fixed
        // offset: the mapping runs over every sheet with lead anchors
        // (titles never appear in rows), and printing real sheet numbers
        // is what the convergence loop works toward.
        const docFor = (bodyHtml) =>
          buildFlowDocument(template, bodyHtml, {
            pageNumbers: !!options.pageNumbers,
            pageFooter: footerTemplate,
            pageHeader: options.pageHeader ?? null,
            pageHeaderTitle: headerTitle,
            pageHeaderSkipFirst,
            fill: options.fill,
            lang: sourceLang,
          });
        const sheetFallback = (numbers, i) =>
          numbers[i] ?? (i > 0 ? numbers[i - 1] + 1 : 1);
        let finalAnalysis = analysis;
        let printedDom = dom;
        let rawUsed = rawPath;
        let tocInfo = null;
        let numbers = mapSectionsToPages(analysis, limited, { preferLead: true });
        for (let iter = 0; iter < 3; iter++) {
          const entries = limited.map((s, i) => ({
            title: s.title ?? null,
            id: s.id,
            page: sheetFallback(numbers, i),
          }));
          const bodyHtml = buildTocHtml(entries) + '\n' + limited.map((s) => s.html).join('\n');
          rawUsed = path.join(workdir, `flow-toc-${key}-${iter}.pdf`);
          printedDom = await printFlow(
            browser,
            docFor(bodyHtml),
            rawUsed,
            geo,
            { ...secOpts, waitFor: options.waitFor, waitTimeout: options.waitTimeout, scale, tagged: !!(options.tagged || options.tagged2) }
          );
          finalAnalysis = await analyzeFlowPdf(rawUsed, geo);
          const mapped = mapSectionsToPages(finalAnalysis, limited, { preferLead: true });
          const matched = mapped.every((p, i) => (numbers[i] ?? -1) === p);
          tocInfo = {
            pages: tocSheets,
            entries: entries.length,
            stable: matched,
            iterations: iter + 1,
            numbers: mapped.map((p, i) => p ?? sheetFallback(numbers, i)),
          };
          if (matched) break;
          numbers = mapped.map((p, i) => p ?? numbers[i]);
        }
        return { analysis: finalAnalysis, dom: printedDom, rawPath: rawUsed, tocInfo };
      };

      if (useFlow) {
        if (options.email) {
          throw new Error('--email is section-mode only: flow mode prints one document, not a downscaled variant');
        }
        let analysis = null;
        let dom = null;
        let chosenScale = 1;
        let fillPolicy = null;
        let finalAnalysis = null;
        let printedDom = null;
        let rawUsed = null;
        let tocInfo = null;
        let fitPlan = null;
        if (options.maxPages != null) {
          // Bounded fit plan: baseline → readable shrink ladder → alternate
          // template. The first candidate that meets the budget wins; when
          // none does, the fewest-pages candidate is kept and the per-section
          // overflow reasons say what missed.
          const maxPages = options.maxPages;
          const steps = buildCandidates({ initialLayout: fitInitialLayout, hasAlternate: !!fitSpec.template });
          const attempts = [];
          const rendered = [];
          let chosenIndex = -1;
          for (const step of steps) {
            const template = step.template === 'alternate' ? fitSpec.template : templateHtml;
            const key = `fit-${step.template}-${step.strategy}`;
            const cand = await printFlowCandidate({ scale: step.scale, template, tag: key });
            const settled = await settleFlowToc({ ...cand, key });
            const pages = settled.analysis.pageCount;
            const fits = pages <= maxPages;
            attempts.push({
              strategy: step.strategy,
              scale: step.scale,
              layout: 'flow',
              pages,
              fits,
            });
            rendered.push({ ...cand, ...settled, pages });
            if (onProgress && (step.strategy !== 'none' || !fits)) {
              onProgress('fit-attempt', { strategy: step.strategy, scale: step.scale, pages, budget: maxPages, fits });
            }
            if (fits) {
              chosenIndex = attempts.length - 1;
              break;
            }
          }
          if (chosenIndex === -1) chosenIndex = pickBestAttempt(attempts);
          const chosenAttempt = attempts[chosenIndex];
          const chosenCand = rendered[chosenIndex];
          const overflow = chosenAttempt.fits
            ? []
            : overflowReasons({
                layout: 'flow',
                sections: limited,
                maxPages,
                floorReached: attempts.some((a) => a.scale <= FIT_FLOOR + 1e-9),
                analysis: chosenCand.analysis,
                mapped: mapSectionsToPages(chosenCand.analysis, limited, { preferLead: !!options.toc }),
              });
          fitPlan = buildFitRecord({
            budget: maxPages,
            initialLayout: fitInitialLayout,
            attempts,
            chosen: chosenAttempt,
            skipped: [],
            overflow,
          });
          if (onProgress) {
            onProgress('fit-chosen', {
              strategy: chosenAttempt.strategy,
              scale: chosenAttempt.scale,
              pages: chosenAttempt.pages,
              fits: chosenAttempt.fits,
            });
          }
          analysis = chosenCand.analysis;
          dom = chosenCand.dom;
          chosenScale = chosenAttempt.scale;
          finalAnalysis = chosenCand.analysis;
          printedDom = chosenCand.dom;
          rawUsed = chosenCand.rawPath;
          tocInfo = chosenCand.tocInfo;
        } else {
          // `--fill tight` (plan section 3.4): a bounded candidate ladder, NOT an
          // open shrink loop. Each candidate is one deterministic scale over the
          // WHOLE body (uniform within the document), the floor is 0.97 by
          // construction, and the winner is reported with its arithmetic.
          const candidates = options.fill === 'tight' ? [1, 0.98, 0.97] : [1];
          const attempts = [];
          for (const candidate of candidates) {
            const printed = await printFlowCandidate({ scale: candidate, template: templateHtml, tag: 'raw' });
            attempts.push({
              scale: candidate,
              pages: printed.analysis.pageCount,
              analysis: printed.analysis,
              dom: printed.dom,
              rawPath: printed.rawPath,
            });
          }
          // Fewest pages wins; ties go to the larger scale (a real near-fit is
          // the only thing that justifies shrinking, and shrinking never buys a
          // tie). Deterministic by construction — the ladder is fixed.
          attempts.sort((a, b) => a.pages - b.pages || b.scale - a.scale);
          analysis = attempts[0].analysis;
          dom = attempts[0].dom;
          chosenScale = attempts[0].scale;
          fillPolicy = candidates.length > 1
            ? { policy: options.fill, scaleApplied: chosenScale, candidates: candidates.map((c) => c), attempts: attempts.map((a) => ({ scale: a.scale, pages: a.pages })) }
            : null;
          if (onProgress) onProgress('flow-chosen', { scale: chosenScale, pages: analysis.pageCount });
          // TOC (plan W3): one entry per section, sheet numbers measured from
          // a pass WITHOUT the TOC, then corrected when the TOC's own sheets
          // shift the numbering. Bounded at 3 convergence passes; the result
          // reports whether it converged. The ladder above already picked the
          // tight candidate, so TOC prints reuse it — determinism is per
          // option set, and the TOC never re-opens the fill decision.
          const settled = await settleFlowToc({ scale: chosenScale, template: templateHtml, analysis, dom, rawPath: attempts[0].rawPath, key: 'raw' });
          finalAnalysis = settled.analysis;
          printedDom = settled.dom;
          rawUsed = settled.rawPath;
          tocInfo = settled.tocInfo;
          if (onProgress && finalAnalysis !== analysis && options.toc) {
            onProgress('toc-settled', { pages: finalAnalysis.pageCount, stable: tocInfo && tocInfo.stable });
          }
        }
        const medianText = finalAnalysis.medianTextHeight || 0;
        const pages = finalAnalysis.pages.map((p) =>
          judgePage({
            index: p.index,
            sectionId: null,
            contentHeightPx: p.contentHeightPx,
            usableHeightPx: p.usableHeightPx,
            // The scale is 1 because it flowed — except in opt-in `--fill
            // tight`, where the bounded winning candidate is carried, never
            // assumed.
            scaleApplied: chosenScale,
            widthScale: 1,
            lastBlockKind: medianText && p.lastTextHeight >= medianText * 1.25 ? 'heading' : 'text',
            // Chromium never reports which page a DOM block landed on, so a
            // split keep-together block cannot be detected from the PDF. Null
            // is "unmeasured"; it must never read as "verified clean".
            keptTogether: null,
          }, { layout: 'flow' }) // the mode this branch IS: no section judgement field
        );
        for (const p of pages) p.measuredFrom = 'pdf';
        // The mode this branch set stamps and records just above — said, not
        // inferred (flowOutput's stamp inference remains for callers that
        // genuinely do not know).
        const quality = summarizeQuality(pages, { targetFill: options.targetFill, layout: 'flow' });
        // Outline (plan section 3.5): flow mode now SUPPORTS auto bookmarks —
        // each section's heading is located in the PDF's own text layer and
        // the outline gets a real destination, one page for prose documents.
        let outlineEntries = null;
        if (options.outline) {
          // Same anchors as the TOC mapping (leads win when the TOC is
          // printed) — the outline must point where the reader really lands.
          const mapped = mapSectionsToPages(finalAnalysis, limited, { preferLead: !!options.toc });
          const titles = limited.map((s, i) => s.title || s.id || `Section ${i + 1}`);
          outlineEntries = flowOutlineEntries(titles, mapped);
        }
        const finalPath = path.join(workdir, 'flow-final.pdf');
        const finalized = await finalizePdf(rawUsed, finalPath, {
          ...docOpts,
          outline: outlineEntries,
          tagged: options.tagged === true,
          pdfa: options.pdfa === true,
          pdfa4: pdf2.pdfa4,
          pdfa4Conformance: pdf2.pdfa4Conformance,
          tagged2: pdf2.tagged2,
          attachments: pdf2.attachments,
          sourceFeatures: pdf2Source,
          lang: printedDom.lang || dom.lang || null,
          printSpec,
          einvoiceSpec,
        });
        const printFinal = finalized.print || null;
        const einvoiceFinal = finalized.einvoice || null;
        const preflightFinal =
          printFinal && printFinal.preflight
            ? printFinal.preflight
            : einvoiceFinal && einvoiceFinal.preflight
              ? einvoiceFinal.preflight
              : null;
        fs.copyFileSync(finalPath, outputs.master);
        // SPEC §4 Phase 2 size pass: rewrite the file (objstm + xref stream),
        // never the document. Runs before the size is measured, so the
        // verification report carries the bytes a reader actually gets. A
        // refusal (encrypted/incremental) degrades to the unminified file.        // SPEC §4 Phase 2 stamping: semantics first, size pass second — the
        // stamp lands on the file the minify pass will then compact. A stamp
        // failure is a loud failure (unlike a minify refusal): an unstamped
        // file that looks watermarked is worse than an error.
        const stampResult = options.watermark ? await applyStampTo(outputs.master, options.watermark) : null;
        let minifyResult = null;
        if (options.minify) minifyResult = applyMinifyTo(outputs.master);
        // Splitting reads the finished, compact master: parts inherit the
        // stamp's semantics and the minify pass's form.
        const splitResult = options.split ? await applySplitTo(outputs.master) : null;
        const strandedHeadingPages = pages.filter((p) => p.strandedHeading).map((p) => p.index);
        const blocked = {
          ...audit,
          sourceBrokenImages: audit?.brokenImages || [],
          brokenImages: [], // per-page image failures need the DOM; flow measures the PDF
          blockedRequests: blockedDetails,
        };
        let verification = applyPageBudget(verifyFlow(finalAnalysis, {
          probe: options.probe,
          overflowPx: printedDom.overflowPx,
          strandedHeadingPages,
          keepTogetherBlocks: printedDom.keepTogetherBlocks,
          scale: chosenScale,
          fillPolicy,
          sizeBytes: fs.statSync(outputs.master).size,
          sourceText: expectedSourceText,
          contentCheck: options.contentCheck,
          contentThreshold: options.contentThreshold,
        }), options.maxPages);
        verification = applyResourceCheck(verification, resources, options.allowMissingAssets, !!(options.tagged || options.tagged2));
        if (options.tagged || options.tagged2) {
          verification = { ...verification, unreadText: await listUnreadText(fs.readFileSync(outputs.master)) };
        }
        if (printFinal && printFinal.imposition) {
          const imp = printFinal.imposition;
          verification = {
            ...verification,
            sourcePages: verification.pages,
            pages: imp.sheets,
            imposition: {
              mode: imp.mode,
              sourcePages: imp.sourcePages,
              sheets: imp.sheets,
              foldedSheets: imp.foldedSheets,
              blankSlots: imp.blankSlots,
            },
          };
        }
        let standardsValidation = null;
        const standardsClaims = claimsForPdf2(pdf2);
        if (standardsClaims.length) {
          const validator = validateWithVeraPdf(outputs.master, standardsClaims, options);
          const preflight = finalized && finalized.standards ? finalized.standards : null;
          const preflightOk = !preflight || preflight.ok !== false;
          const ok = validator.ok === true && preflightOk;
          const preflightError = preflight
            ? (preflight.findings || []).find((f) => f.severity === 'error')
            : null;
          const error = ok
            ? null
            : validator.error ||
              (preflightError && preflightError.description) ||
              'standards validation failed';
          standardsValidation = {
            gate: 'fail-closed',
            ok,
            validatorOk: validator.ok === true,
            validator: validator.validator,
            claims: validator.claims,
            findings: validator.findings,
            error,
            preflight: {
              ok: preflightOk,
              findings: preflight ? preflight.findings : [],
            },
            structure: preflight ? preflight.structure : null,
          };
          if (!ok) verification = { ...verification, ok: false };
        } else if (printSpec.print) {
          const preflight = preflightFinal || { ok: true, findings: [], structure: null };
          const preflightOk = preflight.ok !== false;
          const external = validateWithPdfx(outputs.master, printSpec.standard, options);
          const ok = preflightOk && external.ok !== false;
          const preflightError = (preflight.findings || []).find((f) => f.severity === 'error');
          const error = ok
            ? null
            : (preflightError && preflightError.description) ||
              external.error ||
              'PDF/X preflight failed';
          const claim = {
            claim: printSpec.standard,
            flavour: printSpec.pdfx,
            ok,
            compliant: external.configured ? external.ok === true : null,
            profileName: printSpec.standard,
            statement: external.configured
              ? external.ok
                ? `${printSpec.standard} external validator passed`
                : external.error || `${printSpec.standard} external validator failed`
              : `${printSpec.standard} built-in preflight ${preflightOk ? 'passed' : 'failed'}`,
            counts: null,
            findings: external.configured ? external.findings : [],
            exitCode: external.configured ? external.exitCode : null,
            error: external.configured
              ? external.error || null
              : preflightOk
                ? null
                : preflightError
                  ? preflightError.description
                  : 'preflight failed',
          };
          standardsValidation = {
            gate: 'fail-closed',
            ok,
            validatorOk: external.configured ? external.ok === true : preflightOk,
            validator: external.configured
              ? external.validator
              : { name: 'PDF/X preflight', version: null, rawVersion: null },
            claims: [claim],
            findings: external.configured ? external.findings : [],
            error,
            preflight: {
              ok: preflightOk,
              findings: preflight.findings || [],
            },
            structure: preflight.structure || null,
            preflightOnly: !external.configured,
          };
          if (!ok) verification = { ...verification, ok: false };
        } else if (einvoiceSpec.einvoice) {
          const preflight = preflightFinal || { ok: true, findings: [], structure: null };
          const preflightOk = preflight.ok !== false;
          const vera = validateWithVeraPdf(outputs.master, [{ claim: 'PDF/A-3b', flavour: '3b' }], options);
          const facturx = validateWithFacturx(outputs.master, options);
          const ok = preflightOk && vera.ok === true && facturx.ok === true;
          const preflightError = (preflight.findings || []).find((f) => f.severity === 'error');
          const errors = [];
          if (!preflightOk) {
            errors.push(
              (preflightError && preflightError.description) || 'e-invoice preflight failed'
            );
          }
          if (!vera.ok) errors.push(vera.error || 'PDF/A-3b validation failed');
          if (!facturx.ok) errors.push(facturx.error || 'Factur-X validation failed');
          standardsValidation = {
            gate: 'fail-closed',
            ok,
            validatorOk: vera.ok === true,
            validator: vera.validator,
            claims: vera.claims,
            findings: vera.findings,
            error: ok ? null : errors.join('; ') || 'standards validation failed',
            preflight: {
              ok: preflightOk,
              findings: preflight.findings || [],
            },
            structure: preflight.structure || null,
            additionalValidators: [facturx],
          };
          if (!ok) verification = { ...verification, ok: false };
        }
        if (onProgress) {
          onProgress('pass-done', {
            sections: limited.length,
            pages: finalAnalysis.pageCount,
            layout: 'flow',
            outPath: outputs.master,
          });
        }
        return {
          master: outputs.master,
          email: null,
          emailStats: null,
          detection,
          contentMaxWidth,
          contentWidthRequested,
          contentHash: docOpts.contentHash,
          profile: options.profile || 'web',
          geometry: geo,
          background,
          blockedRequests: blockedCount,
        layout: 'flow',
          layoutChoice,
          assetInlining: inlinedAssets,
          a11y,
          pageNumbers: !!options.pageNumbers,
          pageFooter: runningFooter || null,
          pageHeader: runningHeader ?? null,
          pageHeaderSkipFirst,
          toc: tocInfo,
          fillPolicy: fillPolicy,
          ...(fitPlan ? { fitPlan } : {}),
          outline: outlineEntries ? { entries: outlineEntries.length, mappedBy: 'text-layer' } : null,
          pages,
          quality,
          audit: blocked,
          flow: {
            overflowPx: printedDom.overflowPx,
            widthPx: printedDom.widthPx,
            pageNumbers: !!options.pageNumbers,
            pageFooter: runningFooter ?? null,
            pageHeader: runningHeader ?? null,
            pageHeaderSkipFirst,
            keepTogetherBlocks: printedDom.keepTogetherBlocks,
          },
          verification,          minify: minifyResult,
          stamp: stampResult,
          split: splitResult,
          tagged: options.tagged === true ? { applied: true, lang: printedDom.lang || null } : null,
          pdfa: options.pdfa === true ? { applied: true, profile: 'sRGB', part: PDF_A_PART, conformance: PDF_A_CONFORMANCE } : null,
          ...(pdf2.pdfa4
            ? {
                pdfa4: {
                  applied: true,
                  claim: pdf2.pdfa4Conformance === '4f'
                    ? 'PDF/A-4f'
                    : pdf2.pdfa4Conformance === '4e'
                      ? 'PDF/A-4e'
                      : 'PDF/A-4',
                  profile: 'sRGB',
                  part: PDF_A4_PART,
                  rev: PDF_A4_REV,
                  conformance: pdf2.pdfa4Conformance === '4f'
                    ? PDF_A4F_CONFORMANCE
                    : pdf2.pdfa4Conformance === '4e'
                      ? PDF_A4E_CONFORMANCE
                      : null,
                  flavour: pdf2.pdfa4Conformance,
                },
              }
            : {}),
          ...(pdf2.tagged2 ? { tagged2: { applied: true, lang: printedDom.lang || null } } : {}),
          ...(printFinal ? { print: printFinal } : {}),
          ...(einvoiceFinal ? { einvoice: einvoiceFinal } : {}),
          ...(preflightFinal
            ? { preflight: { ok: preflightFinal.ok === true, findings: preflightFinal.findings || [] } }
            : {}),
          ...(standardsValidation ? { standardsValidation } : {}),
        };
      }

      // ------------------------------------------------------------ deck
      // Tagged output and the PDF/A tail are flow-only shapes: deck mode
      // prints one PDF per section and merges them, so the merged document
      // has no single structure tree to carry, and the standards tail (XMP,
      // OutputIntent) is built for the finished single print. Fail loudly
      // with the pointer to --flow.
      if (options.tagged || options.pdfa) {
        throw new Error(
          '--tagged and --pdfa apply to --flow only: deck mode merges one print per section, so the merged document cannot carry one structure tree (tagged) or the finished-print tail (pdfa). Pass --flow (or --layout flow).'
        );
      }
      if (options.pdfa4 || options.tagged2) {
        const archiveFlag = options.pdfa4Conformance === '4e' ? '--pdfa4e' : '--pdfa4';
        throw new Error(
          `${archiveFlag} and --tagged2 apply to --flow only: the PDF 2.0 structure and standards tail land on the finished single print. Pass --flow (or --layout flow).`
        );
      }
      if (printSpec.print || einvoiceSpec.einvoice) {
        throw new Error(
          `${printSpec.print ? 'print (PDF/X)' : 'einvoice (Factur-X)'} applies to --flow only: the standards tail and page boxes land on the finished single print. Pass --flow (or --layout flow).`
        );
      }
      if (onProgress) onProgress('print-master', { sections: limited.length });
      // `--toc` in section mode is simple arithmetic: every section prints as
      // exactly one sheet (that is the mode's invariant), so the TOC's sheet
      // count fixes every number before a single print happens. No convergence
      // loop needed; the report says so.
      const tocSheets = options.toc ? estimateTocPages(limited.length) : 0;
      const printedSections = options.toc
        ? [
            {
              id: 'colophon-toc',
              title: 'Contents',
              html: buildTocHtml(
                limited.map((s, i) => ({ title: s.title ?? null, id: s.id, page: tocSheets + i + 1 }))
              ),
            },
            ...limited,
          ]
        : limited;
      let fitPlan = null;
      if (options.maxPages != null) {
        const fits = sectionPlannedPages <= options.maxPages;
        const attempts = [
          { strategy: 'none', scale: 1, layout: 'section', pages: sectionPlannedPages, fits },
        ];
        const skipped = [];
        if (!fits) {
          skipped.push({ strategy: 'reflow', reason: 'email variant requires section layout' });
        }
        const overflow = fits
          ? []
          : overflowReasons({
              layout: 'section',
              sections: limited,
              maxPages: options.maxPages,
              floorReached: false,
              tocPages: tocSheets,
            });
        fitPlan = buildFitRecord({
          budget: options.maxPages,
          initialLayout: 'section',
          attempts,
          chosen: attempts[0],
          skipped,
          overflow,
        });
      }
      const masterPass = await runPassFull(browser, templateHtml, printedSections, geo, workdir, onProgress, {
        ...docOpts,
        collectInspector: options.inspector === true,
        passName: 'master',
      });
      const master = masterPass.outPath;
      let email = null;
      let emailImgStats = null;
      if (options.email) {
        if (onProgress) onProgress('print-email', {});
        const gatedEml = await openGatedPage(
          browser,
          { viewport: { width: geo.loadW, height: 1200 } },
          { ...secOpts, mainUrl: pathToFileURL(inputPath).href }
        );
        let imgStats;
        let detectionEml;
        let preludeEml;
        try {
          const page = gatedEml.page;
          await page.goto(pathToFileURL(inputPath).href, { waitUntil: 'networkidle', timeout: 120000 });
          await page.evaluate(() => document.fonts.ready.then(() => true));
          await page.evaluate(preparePageForCaptureInPage);
          await page.evaluate(unfoldScrollBoxesInPage);
          await page.evaluate(freezeLiveStateInPage);
          await page
            .waitForFunction(() => Array.from(document.images).every((i) => i.complete || !i.currentSrc), null, { timeout: 30000 })
            .catch(() => {});
          if (options.waitFor) {
            await page.waitForSelector(options.waitFor, { timeout: options.waitTimeout ?? 10000 });
          }
          imgStats = await page.evaluate(downscaleImagesInPage, {
            maxW: options.emailMaxWidth || 1600,
            quality: options.emailQuality || 0.82,
          });
          await page.waitForTimeout(800);
          detectionEml = await page.evaluate(detectSectionsInPage, options.selector);
          preludeEml = await page.evaluate(capturePreludeInPage);
        } finally {
          await gatedEml.close();
        }
        const sectionsEml = withPrelude(
          mergeFooter(detectionEml.sections, footerHtml),
          detectionEml.strategy === 'whole-document' ? null : preludeEml
        ).slice(0, limited.length);
        // The email variant carries no TOC: it is a downscaled reading copy,
        // and its section list is built from a fresh detection pass.
        email = (await runPassFull(browser, templateHtml, sectionsEml, geo, workdir, onProgress, { ...docOpts, passName: 'email' })).outPath;
        emailImgStats = imgStats;
      }
      fs.copyFileSync(master, outputs.master);
      if (email) fs.copyFileSync(email, outputs.email);      // Stamping runs before the size pass for the same reason as above, and
      // both artifacts carry it: the email variant is this document too.
      const stampResult = options.watermark ? await applyStampTo(outputs.master, options.watermark) : null;
      if (options.watermark && email) {
        await applyStampTo(outputs.email, options.watermark);
      }
      const minifyResult = options.minify ? applyMinifyTo(outputs.master) : null;
      // Same rule as flow mode: parts are copies of the finished master.
      const splitResult = options.split ? await applySplitTo(outputs.master) : null;
      const result = {
        master: outputs.master,
        email: options.email ? outputs.email : null,
        emailStats: emailImgStats,
        detection,
        contentMaxWidth,
        contentWidthRequested,
        contentHash: docOpts.contentHash,
        profile: options.profile || 'web',
        geometry: geo,
        background,
        blockedRequests: blockedCount,
        layout: 'section',
        layoutChoice,
        assetInlining: inlinedAssets,
        a11y,
        pageFooter: options.pageFooter || (options.footerFromTitle && docTitle ? docTitle : null),
        toc: options.toc
          ? {
              pages: tocSheets,
              entries: limited.length,
              stable: true,
              iterations: 0,
              numbers: limited.map((s, i) => tocSheets + i + 1),
            }
          : null,
        // One record per printed page, index-aligned with the final PDF, so a
        // report can say WHICH page is half empty instead of averaging the
        // problem away. Measured in the DOM before the print, never read off
        // the rendered pixels.
        pages: masterPass.perSection.map((p, i) => judgePage({
          index: i + 1,
          sectionId: p.id,
          contentHeightPx: p.contentHeightPx,
          usableHeightPx: p.usableHeightPx,
          scaleApplied: p.scaleUsed,
          widthScale: p.widthScaleUsed,
          lastBlockKind: p.lastBlockKind,
          // Section layout prints a section onto exactly one page, so a
          // break-inside:avoid block cannot split here and nothing is traded
          // away. Flow layout measures this for real.
          keptTogether: true,
        })),        minify: minifyResult,
        stamp: stampResult,
        split: splitResult,
      };
      if (fitPlan) result.fitPlan = fitPlan;
      result.quality = summarizeQuality(result.pages, { targetFill: options.targetFill });
      // Everything the document asked for and did not get, carried with the
      // result so `colophon lint` can name one lost image instead of only
      // reporting a sparse page. `brokenImages` is per printed page (what the
      // PDF is missing); `sourceBrokenImages` is what the author's own page
      // could not load — the fallback when sections dropped the reference
      // entirely.
      result.audit = {
        ...audit,
        sourceBrokenImages: audit?.brokenImages || [],
        brokenImages: masterPass.perSection.flatMap((p, i) =>
          (p.brokenImages || []).map((b) => ({ ...b, page: i + 1 }))
        ),
        blockedRequests: blockedDetails,
      };
      if (options.verify !== false) {
        result.verification = applyPageBudget(await verifyOutputs(result, {
          ...options,
          sourceText: expectedSourceText,
          expectedPages: options.toc ? limited.length + tocSheets : limited.length,
        }), options.maxPages);
        result.verification = applyResourceCheck(result.verification, resources, options.allowMissingAssets, !!(options.tagged || options.tagged2));
      }
      if (options.inspector) {
        const label = isUrl ? inputPath : path.basename(inputPath);
        const inspectorFindings = lintDocument({
          input: label,
          pages: result.pages,
          quality: result.quality,
          geometry: geo,
          layoutWidthPx: contentMaxWidth,
          requestedLayoutWidthPx: contentWidthRequested,
          audit: result.audit,
          a11y: result.a11y || undefined,
          targetFill: options.targetFill,
          layout: 'section',
        }).findings;
        const snapshots = masterPass.perSection.map((p) => (p.inspector ? {
          ...p.inspector,
          sectionId: p.id,
          title: p.title ?? null,
          vhClamped: p.vhClamped ?? 0,
        } : null));
        result.inspector = buildInspectorReport({
          input: label,
          layout: 'section',
          geometry: geo,
          pages: result.pages,
          snapshots,
          findings: inspectorFindings,
          quality: result.quality,
        });
      }
      return result;
      } finally {
        await proxy.close();
      }
    } finally {
      if (owned) await browser.close();
    }
  } finally {
    fs.rmSync(workdir, { recursive: true, force: true });
  }
}

/**
 * SPEC §4 Phase 2: rewrite a produced master in place via minifyPdf — same
 * document, deflated plumbing (object streams + one xref stream). Returns
 * the pass stats; on refusal returns { refused: reason } and leaves the
 * file untouched, because a size pass must never be able to break a
 * conversion that already succeeded.
 * @param {string} file absolute path of the master PDF
 * @returns {object} minify stats, or { refused: string }
 */function applyMinifyTo(file) {
  try {
    const src = fs.readFileSync(file);
    const { pdf, stats } = minifyPdf(src);
    fs.writeFileSync(file, pdf);
    return stats;
  } catch (e) {
    return { refused: (e && e.message) || String(e) };
  }
}

/**
 * SPEC §4 Phase 2: stamp the watermark (Semantics, size-neutral) onto a
 * produced file, in place. Throws on failure — a conversion that LOOKS
 * watermarked but is not must never exist.
 * @param {string} file absolute path of the PDF to stamp
 * @param {string} text the watermark text
 * @returns {Promise<{pages: number, text: string}>} what the report carries
 */async function applyStampTo(file, text) {
  return stampPdf(file, text);
}

/**
 * SPEC §4 Phase 2: split the finished master into per-sheet artifacts.
 * Runs LAST (after stamp, after minify) so a part is exactly what the
 * master carries, in the compact form the minify pass produced. Throws on
 * failure — a split that silently skipped a page would be a report that
 * undercounts what a reader receives.
 * @param {string} file absolute path of the master PDF
 * @returns {Promise<{parts: number, files: string[]}>}
 */
async function applySplitTo(file) {
  return splitPdf(file);
}

/**
 * Convert several inputs through ONE warm Chromium launch.
 *
 * Batch runs pay browser startup once instead of per file. A failure is
 * contained: the remaining inputs still convert, every entry carries its own
 * ok/error. Sequential on purpose — Chromium printing is CPU-bound, so
 * parallel jobs buy little and cost determinism.
 *
 * An entry is `ok` only when the conversion succeeded AND self-verification
 * passed (page count, spill guard, probe), so callers can gate CI on `ok`
 * exactly as they gate on the single-input exit code.
 *
 * @param {string[]} inputs file paths or URLs
 * @param {object} [options] convert() options, plus
 *   perInput?: (input: string, index: number) => object — per-input overrides
 *   (typically `out`, since a batch has no single output path)
 * @returns {Promise<{ok: boolean, entries: Array<{input: string, ok: boolean,
 *   result: object|null, error: string|null}>}>}
 */
export async function convertMany(inputs, options = {}) {
  const list = (Array.isArray(inputs) ? inputs : [inputs]).filter((i) => i != null);
  if (list.length === 0) throw new Error('convertMany: no inputs');
  const { perInput, ...shared } = options;
  const owned = shared.browser ? null : await chromium.launch(launchOptions(shared));
  const browser = shared.browser || owned;
  const entries = [];
  try {
    for (let i = 0; i < list.length; i++) {
      const input = list[i];
      const overrides = perInput ? perInput(input, i) || {} : {};
      // A per-input progress handler (the golden runner) speaks for itself.
      if (shared.onProgress && !overrides.onProgress) {
        shared.onProgress('batch-input', { input, index: i + 1, total: list.length });
      }
      try {
        const result = await convert(input, { ...shared, ...overrides, browser });
        const verified = !result.verification || result.verification.ok !== false;
        entries.push({ input, ok: verified, result, error: verified ? null : 'verification failed' });
      } catch (e) {
        entries.push({ input, ok: false, result: null, error: (e && e.message) || String(e) });
      }
    }
  } finally {
    if (owned) await browser.close();
  }
  return { ok: entries.every((e) => e.ok), entries };
}
