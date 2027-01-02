/**
 * completeness.js — "is everything the reader could see in the PDF?"
 *
 * Source side (`collectVisibleRunsInPage`, serialized into page.evaluate):
 * one entry per text node that is actually painted on screen. Text a reader
 * cannot see (closed <details>, <option> lists, canvas fallbacks, screen-
 * reader-only helpers, SVG titles) is not expected in the PDF.
 *
 * PDF side (`compareContentText`): every run must be claimed by its own stretch
 * of extracted text. A share-of-characters threshold alone lets one line (an
 * invoice total, say) vanish from a long document unnoticed, so the default
 * tolerance is zero.
 */

/** Share of source letters and digits that must be found. 1 = all of them. */
export const DEFAULT_CONTENT_THRESHOLD = 1;

/** Scripts whose extracted glyph order or clustering is not the source order. */
const REORDERED_RE = /[\u0590-\u08FF\u0900-\u0DFF\u0E00-\u0FFF\u1000-\u109F\u1780-\u17FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

/**
 * Fold missing resources into a verification result. A missing local
 * stylesheet or image fails it: the PDF is not the document.
 * @param {object|null} verification
 * @param {{missing: {type: string, url: string, local: boolean}[], fonts: string[]}|null} resources
 * @param {boolean} [allowMissing] report without failing
 * @param {boolean} [needsDescriptions] an accessible PDF is being claimed, so
 *   an image with no `alt` fails too
 */
export function applyResourceCheck(verification, resources, allowMissing = false, needsDescriptions = false) {
  const undescribed = needsDescriptions ? resources?.undescribed || 0 : 0;
  if (!verification || !resources) return verification;
  // Reported, not failed: hiding things from print is usually what the author meant.
  if (resources.printHidden?.length) verification = { ...verification, printHidden: resources.printHidden };
  if (!resources.missing.length && !resources.fonts.length && !undescribed) return verification;
  const blocking = resources.missing.filter((m) => m.local);
  const assets = { ok: (allowMissing || !blocking.length) && !undescribed, missing: resources.missing, fonts: resources.fonts, undescribed };
  return { ...verification, ok: verification.ok === true && assets.ok, assets };
}

/** One line per missing thing, for CLI and receipt messages. */
export function describeAssets(assets) {
  if (!assets) return [];
  const out = assets.missing.map((m) => `missing ${m.type}: ${m.url}`);
  if (assets.fonts.length) out.push(`font(s) not loaded, a substitute was used: ${assets.fonts.join(', ')}`);
  if (assets.undescribed) {
    out.push(`${assets.undescribed} image(s) have no alt attribute, so the PDF is not accessible (use alt="" for decoration)`);
  }
  return out;
}

/** Letters and digits only, case- and compatibility-folded (ß === SS). */
/** Runs at least this long (compact form) are matched before shorter ones. */
const LONG_RUN = 24;

export function compactText(s) {
  return String(s || '')
    .normalize('NFKC')
    .toUpperCase()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * DOM-side: the visible text runs of the document, in document order.
 * DOM-only; must stay self-contained (it is serialized).
 * @param {{excludeNav?: boolean, excludeFixed?: boolean, rootCount?: number|null}} [opts]
 *   rootCount: only walk the prelude plus the first N detected sections
 *   (recorded by detectSectionsInPage), for --selector and --teaser runs.
 * @returns {string[]}
 */
export function collectVisibleRunsInPage(opts = {}) {
  const SKIP = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'CANVAS', 'VIDEO', 'AUDIO',
    'IFRAME', 'OBJECT', 'SELECT', 'BUTTON',
  ]);
  const SVG_META = new Set(['title', 'desc', 'metadata', 'defs']);
  const ICON_FONT = /material (icons|symbols)|font ?awesome|icomoon|bootstrap-icons|ionicons|glyphicons|remixicon/i;

  const clipped = (el) => {
    for (let a = el; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      const hidesOverflow = cs.overflowX !== 'visible' || cs.overflowY !== 'visible';
      if (hidesOverflow && (a.clientWidth <= 2 || a.clientHeight <= 2) && cs.display !== 'inline') return true;
      if (cs.clip && /^rect\(\s*[01](px)?[, ]+[01](px)?[, ]+[01](px)?[, ]+[01](px)?\s*\)$/.test(cs.clip)) return true;
      if (cs.clipPath && /^inset\(\s*(50|100)%/.test(cs.clipPath)) return true;
      // Deliberate truncation is what the author sees too.
      if (cs.textOverflow === 'ellipsis' && a.scrollWidth > a.clientWidth + 1) return true;
      if (cs.webkitLineClamp && cs.webkitLineClamp !== 'none' && a.scrollHeight > a.clientHeight + 1) return true;
    }
    return false;
  };

  const painted = (node, el) => {
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkVisibilityCSS: true })) {
      // display:contents elements report invisible while their text paints.
      if (getComputedStyle(el).display !== 'contents') return false;
    }
    const cs = getComputedStyle(el);
    if (cs.visibility !== 'visible') return false;
    if (parseFloat(cs.fontSize) < 1) return false;
    if (ICON_FONT.test(cs.fontFamily)) return false;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
    if (!rects.length) return false;
    // Parked off the top or left edge (screen-reader and skip-link patterns).
    if (rects.every((r) => r.right + window.scrollX <= 0 || r.bottom + window.scrollY <= 0)) return false;
    return !clipped(el);
  };

  let roots = [document.body];
  if (opts.rootCount != null && Array.isArray(window.__colophonSections)) {
    const pre = window.__colophonPrelude || [];
    roots = pre.concat(window.__colophonSections).slice(0, opts.rootCount);
  }

  const out = [];
  const walk = (node) => {
    if (node.nodeType === 3) {
      const val = node.nodeValue;
      if (val && /[\p{L}\p{N}]/u.test(val) && node.parentElement && painted(node, node.parentElement)) {
        out.push(val.replace(/\s+/g, ' ').trim());
      }
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.tagName.toUpperCase();
    if (SKIP.has(tag)) return;
    if (node.namespaceURI === 'http://www.w3.org/2000/svg' && SVG_META.has(node.tagName)) return;
    if (opts.excludeNav && (tag === 'NAV' || node.getAttribute('role') === 'navigation')) return;
    if (opts.excludeFixed && getComputedStyle(node).position === 'fixed') return;
    for (let c = node.firstChild; c; c = c.nextSibling) walk(c);
  };
  for (const root of roots) if (root) walk(root);
  return out;
}

/**
 * Match source text against the PDF's extracted text.
 * @param {string[]|string} source visible runs, or a string (split into words)
 * @param {string[]|string} pdfTexts extracted text, one entry per page
 * @param {{threshold?: number, maxMissing?: number}} [options]
 */
/** The part of `run` around what was lost (indexes are into its compact form). */
function excerpt(run, from, to) {
  if (run.length <= 80) return run;
  let start = 0;
  let end = run.length;
  if (from >= 0) {
    let seen = 0;
    let first = -1;
    for (let i = 0; i < run.length; i++) {
      seen += compactText(run[i]).length;
      if (first === -1 && seen > from) first = i;
      if (seen > to) {
        end = i + 1;
        break;
      }
    }
    start = Math.max(0, first - 20);
  }
  end = Math.min(run.length, Math.max(end + 20, start + 60), start + 90);
  return (start ? '...' : '') + run.slice(start, end) + (end < run.length ? '...' : '');
}

function occurrences(hay, needle) {
  let n = 0;
  for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + needle.length)) n++;
  return n;
}

export function compareContentText(source, pdfTexts, options = {}) {
  const threshold = options.threshold == null ? DEFAULT_CONTENT_THRESHOLD : Number(options.threshold);
  const maxMissing = options.maxMissing == null ? 20 : Number(options.maxMissing);
  const runs = Array.isArray(source) ? source : String(source || '').split(/\s+/);
  const hay = compactText(Array.isArray(pdfTexts) ? pdfTexts.join(' ') : pdfTexts);
  const used = new Uint8Array(hay.length);

  const free = (at, len) => {
    for (let i = at; i < at + len; i++) if (used[i]) return false;
    return true;
  };
  const find = (needle, from) => {
    for (let at = hay.indexOf(needle, from); at !== -1; at = hay.indexOf(needle, at + 1)) {
      if (free(at, needle.length)) return at;
    }
    return -1;
  };
  const claim = (at, len) => used.fill(1, at, at + len);

  let sourceChars = 0;
  let matchedChars = 0;
  const missing = [];
  // Long runs claim first: they are close to unique, and a short run such as
  // "Rivers State" must not take a piece out of the paragraph that contains it.
  const long = [];
  const short = [];
  for (const run of runs) {
    const needle = compactText(run);
    if (!needle) continue;
    sourceChars += needle.length;
    (needle.length >= LONG_RUN ? long : short).push({ run, needle });
  }

  const sourceJoined = [...long, ...short].map((r) => r.needle).join('\u0000');
  for (const tier of [long, short]) {
    // Whole runs first, preferring the next occurrence in reading order.
    let cursor = 0;
    const leftover = [];
    for (const { run, needle } of tier) {
      let at = find(needle, cursor);
      if (at === -1 && cursor) at = find(needle, 0);
      if (at === -1) leftover.push({ run, needle });
      else {
        claim(at, needle.length);
        matchedChars += needle.length;
        cursor = at + needle.length;
      }
    }
    // Then runs split by a page break or running header, in pieces, against
    // only the text nothing else claimed.
    matchedChars += matchPieces(leftover);
  }

  function matchPieces(leftover) {
    let found = 0;
    let pool = null;
    for (const { run, needle } of leftover) {
      let lost = 0;
      let firstLost = -1;
      let lastLost = -1;
      if (REORDERED_RE.test(needle)) {
        if (!pool) {
          pool = new Map();
          for (let i = 0; i < hay.length; i++) if (!used[i]) pool.set(hay[i], (pool.get(hay[i]) || 0) + 1);
        }
        for (let i = 0; i < needle.length; i++) {
          const n = pool.get(needle[i]) || 0;
          if (n > 0) pool.set(needle[i], n - 1);
          else lost++;
        }
      } else {
        let pos = 0;
        while (pos < needle.length) {
          const min = Math.min(4, needle.length - pos);
          let lo = min;
          let hi = needle.length - pos;
          let best = -1;
          let bestLen = 0;
          while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            const at = find(needle.slice(pos, pos + mid), 0);
            if (at === -1) hi = mid - 1;
            else {
              best = at;
              bestLen = mid;
              lo = mid + 1;
            }
          }
          if (best === -1) {
            if (firstLost === -1) firstLost = pos;
            lastLost = pos;
            lost++;
            pos++;
          } else {
            claim(best, bestLen);
            pos += bestLen;
          }
        }
      }
      found += needle.length - lost;
      // If the PDF holds a string at least as often as the source does, nothing
      // of it was dropped: an earlier run only claimed the wrong occurrence.
      if (lost && occurrences(hay, needle) >= occurrences(sourceJoined, needle)) {
        found += lost;
        lost = 0;
      }
      if (lost) missing.push(excerpt(run, firstLost, lastLost));
    }
    return found;
  }

  const missingChars = sourceChars - matchedChars;
  const ratio = sourceChars === 0 ? 1 : Math.floor((matchedChars / sourceChars) * 10000) / 10000;
  const ok = sourceChars === 0 || matchedChars >= sourceChars * threshold;
  return {
    ok,
    ratio,
    threshold,
    sourceChars,
    matchedChars,
    missingChars,
    missingWords: [...new Set(missing)].slice(0, Math.max(0, maxMissing)),
  };
}
