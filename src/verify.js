/**
 * verify.js — self-verification of converted outputs.
 *
 * Checks, per output file:
 *   - page count === detected section count (one section per page)
 *   - optional text probe (options.probe: string|RegExp) against the LAST
 *     page's extracted text
 * Spill pages are enforced earlier (runPassFull throws), so a green
 * verification plus that guard covers the proven acceptance checks.
 */
import fs from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// pdfjs-dist v4 ships ESM builds (.mjs). Load lazily so CLI paths that never
// verify don't pay the import cost, and point GlobalWorkerOptions.workerSrc at
// the file:// URL so Node on Windows resolves the fake-worker module cleanly.
let pdfjsPromise = null;
export async function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const require = createRequire(import.meta.url);
      const log = console.log;
      const warn = console.warn;
      console.log = () => {};
      console.warn = () => {};
      try {
        const mod = await import('pdfjs-dist/legacy/build/pdf.mjs');
        const workerPath = require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs');
        if (mod.GlobalWorkerOptions) {
          mod.GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href;
        }
        return mod;
      } finally {
        console.log = log;
        console.warn = warn;
      }
    })();
  }
  return pdfjsPromise;
}

/**
 * Extract the text of every page (1-based order). Whitespace is collapsed:
 * pdfjs splits words into separate text items and Chromium letter-spacing
 * widens the gaps, so multi-word matching must stay whitespace-flexible
 * (probeRegex handles the pattern side).
 * @param {string} file
 * @returns {Promise<string[]>} one string per page
 */
export async function extractPages(file) {
  const data = new Uint8Array(fs.readFileSync(file));
  const lib = await loadPdfjs();
  const doc = await lib.getDocument({
    data,
    useSystemFonts: true,
    disableFontFace: true,
    isEvalSupported: false,
    verbosity: 0,
  }).promise;
  try {
    const texts = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      texts.push(tc.items.map((t) => t.str).join(' ').replace(/\s+/g, ' '));
    }
    return texts;
  } finally {
    await doc.destroy();
  }
}

async function lastPageText(file) {
  const texts = await extractPages(file);
  return texts[texts.length - 1] || '';
}

/**
 * Build the probe matcher. Probes are content contracts, not layout
 * assertions, so they are case-insensitive and whitespace-flexible:
 * every space in the pattern matches any whitespace run in the extracted
 * text (observed: pdfjs item joins put 1-3 spaces between words of the
 * same sentence). A string probe is matched literally (metacharacters
 * escaped) — it is text to find, not a pattern to compile; pass a RegExp
 * explicitly when regex semantics are wanted (its literal spaces are
 * flexed the same way, everything else is yours).
 * @param {string|RegExp} probe
 * @returns {RegExp}
 */
export function probeRegex(probe) {
  if (probe instanceof RegExp) {
    // Flex literal spaces, but not ones followed by a quantifier — a space
    // before `{2}`/`*`/`+`/`?` is the quantified atom itself (flexing there
    // produces `\\s+{2}`, "nothing to repeat").
    const src = probe.source.replace(/ (?![*+?{])/g, '\\s+');
    const flags = probe.flags.includes('i') ? probe.flags : probe.flags + 'i';
    return new RegExp(src, flags);
  }
  const escaped = String(probe).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
  return new RegExp(escaped, 'i');
}

/** Default minimum share of source letters and digits required in the PDF. */
export const DEFAULT_CONTENT_THRESHOLD = 0.99;

const RTL_RE = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

function compactAlphaNum(s) {
  return String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
}

/**
 * Match a content probe against extracted PDF text, supporting NFKC
 * normalization and right-to-left scripts whose extracted glyphs arrive
 * space-separated and in visual (reversed) order.
 * @param {string} text extracted PDF text
 * @param {string|RegExp} probe
 * @returns {boolean}
 */
export function matchProbe(text, probe) {
  const raw = String(text || '');
  if (probeRegex(probe).test(raw)) return true;
  const normText = raw.normalize('NFKC');
  if (probe instanceof RegExp) {
    return probeRegex(probe).test(normText);
  }
  const normProbe = String(probe).normalize('NFKC');
  if (probeRegex(normProbe).test(normText)) return true;
  if (!RTL_RE.test(normProbe)) return false;

  const compactText = compactAlphaNum(normText);
  const compactRev = Array.from(compactText).reverse().join('');
  const compactProbe = compactAlphaNum(normProbe);
  if (compactProbe && (compactText.includes(compactProbe) || compactRev.includes(compactProbe))) {
    return true;
  }

  // Mixed LTR+RTL phrases: check contiguous RTL runs (forward or reversed) and
  // LTR runs (forward) independently.
  const tokens = normProbe.split(/\s+/).filter(Boolean);
  if (!tokens.length) return false;
  let rtlRun = [];
  let ltrRun = [];
  const flushRtl = () => {
    if (!rtlRun.length) return true;
    const joined = compactAlphaNum(rtlRun.join(''));
    rtlRun = [];
    return compactText.includes(joined) || compactRev.includes(joined);
  };
  const flushLtr = () => {
    if (!ltrRun.length) return true;
    const phrase = ltrRun.join(' ');
    ltrRun = [];
    return probeRegex(phrase).test(normText);
  };
  for (const tok of tokens) {
    if (RTL_RE.test(tok)) {
      if (!flushLtr()) return false;
      rtlRun.push(tok);
    } else {
      if (!flushRtl()) return false;
      ltrRun.push(tok);
    }
  }
  return flushRtl() && flushLtr();
}

/**
 * Compare letters and digits from the rendered source DOM against text
 * extracted from the produced PDF. Uses a character multiset so scripts that
 * pdfjs splits letter-by-letter (e.g. Arabic) still score accurately.
 * @param {string} sourceText
 * @param {string[]|string} pdfTexts
 * @param {{ threshold?: number, maxMissing?: number }} [options]
 * @returns {{ ok: boolean, ratio: number, threshold: number, sourceChars: number, matchedChars: number, missingChars: number, missingWords: string[] }}
 */
export function compareContentText(sourceText, pdfTexts, options = {}) {
  const threshold = options.threshold == null ? DEFAULT_CONTENT_THRESHOLD : Number(options.threshold);
  const maxMissing = options.maxMissing == null ? 20 : Number(options.maxMissing);
  const srcNorm = String(sourceText || '').normalize('NFKC');
  const srcLower = srcNorm.toLowerCase();
  const pdfRaw = Array.isArray(pdfTexts) ? pdfTexts.join(' ') : String(pdfTexts || '');
  const pdfLower = pdfRaw.normalize('NFKC').toLowerCase();

  const srcChars = srcLower.match(/[\p{L}\p{N}]/gu) || [];
  const pdfChars = pdfLower.match(/[\p{L}\p{N}]/gu) || [];
  const have = new Map();
  for (const ch of pdfChars) have.set(ch, (have.get(ch) || 0) + 1);
  let matchedChars = 0;
  for (const ch of srcChars) {
    const count = have.get(ch) || 0;
    if (count > 0) {
      matchedChars++;
      have.set(ch, count - 1);
    }
  }
  const sourceChars = srcChars.length;
  const missingChars = sourceChars - matchedChars;
  const ratio = sourceChars === 0 ? 1 : Number((matchedChars / sourceChars).toFixed(4));
  const ok = sourceChars === 0 ? true : ratio >= threshold;

  const missingWords = [];
  if (missingChars > 0 && maxMissing > 0) {
    const pdfTokens = new Map();
    for (const tok of pdfLower.match(/[\p{L}\p{N}]+/gu) || []) {
      pdfTokens.set(tok, (pdfTokens.get(tok) || 0) + 1);
    }
    const pdfCompact = pdfLower.replace(/[^\p{L}\p{N}]+/gu, '');
    const pdfCompactRev = Array.from(pdfCompact).reverse().join('');
    const seenMissing = new Set();
    for (const tok of srcNorm.match(/[\p{L}\p{N}]+/gu) || []) {
      const low = tok.toLowerCase();
      const left = pdfTokens.get(low) || 0;
      if (left > 0) {
        pdfTokens.set(low, left - 1);
        continue;
      }
      if (RTL_RE.test(low) && (pdfCompact.includes(low) || pdfCompactRev.includes(low))) {
        continue;
      }
      if (!seenMissing.has(low)) {
        seenMissing.add(low);
        missingWords.push(tok);
        if (missingWords.length >= maxMissing) break;
      }
    }
  }

  return { ok, ratio, threshold, sourceChars, matchedChars, missingChars, missingWords };
}

/**
 * Verify converted outputs.
 * @param {object} result { master, email?, detection }
 * @param {object} [options] { probe?: string|RegExp, sourceText?: string, contentCheck?: boolean, contentThreshold?: number }
 * @returns {Promise<object>} { ok, sectionCount, content?, outputs[] }
 */
export async function verifyOutputs(result, options = {}) {
  // Teaser runs produce fewer pages than detected sections; callers pass the
  // converted count explicitly via options.expectedPages.
  const expected = options.expectedPages ?? result.detection.sections.length;
  const checkContent = options.sourceText != null && options.contentCheck !== false;
  const outputs = [];
  let content = null;
  for (const file of [result.master, result.email].filter(Boolean)) {
    const pages = (await PDFDocument.load(fs.readFileSync(file))).getPageCount();
    const pageTexts = await extractPages(file);
    const text = pageTexts[pageTexts.length - 1] || '';
    const probeOk = options.probe == null ? null : matchProbe(text, options.probe);
    const fileContent = checkContent
      ? compareContentText(options.sourceText, pageTexts, { threshold: options.contentThreshold })
      : null;
    if (file === result.master || !content) content = fileContent;
    outputs.push({
      file,
      pages,
      expected,
      pagesOk: pages === expected,
      probeOk,
      ...(fileContent ? { contentOk: fileContent.ok } : {}),
      sizeBytes: fs.statSync(file).size,
    });
  }
  return {
    ok: outputs.every((o) => o.pagesOk && o.probeOk !== false && o.contentOk !== false),
    sectionCount: expected,
    ...(content ? { content } : {}),
    outputs,
  };
}

/**
 * Enforce a page budget on an already-built verification result. The budget
 * is a document contract ("this statement must fit two sheets"), not a layout
 * hint: an over-budget render fails verification instead of being silently
 * shortened or scaled. `maxPages` is validated in convert(), so this helper
 * stays pure and total.
 *
 * @param {object} verification verifyOutputs() or verifyFlow() result
 * @param {number|undefined|null} maxPages positive integer, or null/undefined
 * @returns {object} the same result, with `pageBudget` and adjusted `ok`
 */
export function applyPageBudget(verification, maxPages) {
  if (maxPages == null || !verification) return verification;
  const max = Number(maxPages);
  let pages;
  if (verification.mode === 'flow') {
    pages = Number(verification.pages) || 0;
  } else {
    pages = Math.max(0, ...(verification.outputs || []).map((o) => Number(o.pages) || 0));
  }
  const pageBudget = { max, pages, ok: pages <= max };
  return {
    ...verification,
    ok: verification.ok === true && pageBudget.ok,
    pageBudget,
  };
}
