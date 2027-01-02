/**
 * prepare.js — make a screen document printable before anything is captured.
 * Both functions are serialized into page.evaluate and must stay self-contained.
 */

/**
 * Stop timers so the text that gets checked is the text that gets printed. A
 * widget that rewrites itself every few seconds otherwise changes in between.
 */
export function stopTimersInPage() {
  const last = window.setTimeout(() => {}, 0);
  for (let id = last; id > 0; id--) {
    window.clearTimeout(id);
    window.clearInterval(id);
  }
  window.requestAnimationFrame = () => 0;
  // Jump animations to their end state. Caught halfway, a filter or transform
  // makes Chromium draw text as pixels that cannot be selected or searched.
  const still = document.createElement('style');
  still.textContent =
    '*,*::before,*::after{animation-delay:0s!important;animation-duration:0s!important;transition:none!important}';
  document.head.appendChild(still);
}

/**
 * Unfold what only a screen can scroll. A scroll box on paper is cut off at
 * its visible height; a horizontal strip is cut off at the page edge.
 * @returns {number} how many boxes were unfolded
 */
export function unfoldScrollBoxesInPage() {
  let n = 0;
  const cutsText = (el) => {
    const bottom = el.getBoundingClientRect().bottom;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!t.nodeValue.trim() || !t.parentElement.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      range.selectNodeContents(t);
      if (range.getBoundingClientRect().bottom > bottom + 4) return true;
    }
    return false;
  };
  // An app shell pins html and body to the window and scrolls inside.
  for (const el of [document.documentElement, document.body]) {
    if (/^(hidden|clip|auto|scroll)$/.test(getComputedStyle(el).overflowY)) {
      el.style.setProperty('overflow', 'visible', 'important');
      el.style.setProperty('height', 'auto', 'important');
      el.style.setProperty('max-height', 'none', 'important');
    }
  }
  for (const el of Array.from(document.body.querySelectorAll('*'))) {
    const cs = getComputedStyle(el);
    const y = /^(auto|scroll)$/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 2;
    const x = /^(auto|scroll)$/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 2;
    // A box that crops whole lines of text is just as lossy on paper. Closed
    // accordions and one-line tickers are shorter than this and stay closed.
    const crop =
      !y &&
      /^(hidden|clip)$/.test(cs.overflowY) &&
      el.clientHeight >= 64 &&
      el.scrollHeight > el.clientHeight + 16 &&
      !/^(fixed|absolute)$/.test(cs.position) &&
      (cs.webkitLineClamp === 'none' || !cs.webkitLineClamp) &&
      cutsText(el);
    if (crop) {
      el.style.setProperty('overflow', 'visible', 'important');
      el.style.setProperty('height', 'auto', 'important');
      el.style.setProperty('max-height', 'none', 'important');
      n++;
      continue;
    }
    if (!x && !y) continue;
    if (x && /flex/.test(cs.display)) el.style.setProperty('flex-wrap', 'wrap', 'important');
    el.style.setProperty('overflow', 'visible', 'important');
    if (y) {
      el.style.setProperty('height', 'auto', 'important');
      el.style.setProperty('max-height', 'none', 'important');
    }
    n++;
  }
  return n;
}

/**
 * Remove things that only make sense on a screen: floating jump buttons and
 * empty progress bars (a fixed box is stamped on every sheet), and empty
 * spacers after the last line, which print as a blank final page.
 * @returns {{hidden: number, floating: number, spacers: number}}
 */
export function tidyForPaperInPage(keepPrintHidden = false) {
  const MEDIA = 'img,svg,canvas,video,table,iframe,input,textarea,picture,object';
  const bare = (el) => !el.matches(MEDIA) && !el.querySelector(MEDIA) && !(el.textContent || '').trim();
  // "Do not print this" is safe to honour even though the rest of the print
  // CSS is ignored. A file that also reveals print-only content is left alone,
  // because hiding its screen version would lose it altogether.
  const hides = [];
  let reveals = false;
  const walk = (rules, inPrint) => {
    for (const rule of Array.from(rules || [])) {
      const media = rule.media ? rule.media.mediaText : '';
      const print = inPrint || /(^|,)\s*(only\s+)?print\b/i.test(media);
      if (rule.cssRules && !rule.selectorText) walk(rule.cssRules, print);
      else if (print && rule.selectorText) {
        let found;
        try {
          found = document.querySelectorAll(rule.selectorText);
        } catch {
          continue;
        }
        const { display, visibility } = rule.style;
        if (display === 'none' || visibility === 'hidden') hides.push(...found);
        else if (display || visibility === 'visible') {
          reveals ||= Array.from(found).some((el) => !el.checkVisibility({ visibilityProperty: true }));
        }
      }
    }
  };
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      walk(sheet.cssRules, /print/i.test(sheet.media.mediaText));
    } catch {
      /* cross-origin sheet: its rules cannot be read */
    }
  }
  let hidden = 0;
  // Words the reader could see on screen that are about to be left out. The run
  // says so: a print rule that hides a total is easy to forget about.
  const printHidden = [];
  if (!reveals && !keepPrintHidden) {
    for (const el of hides) {
      if (el === document.body || el === document.documentElement) continue;
      if (!el.closest('nav,button,[role="navigation"],[role="toolbar"]') && el.checkVisibility({ visibilityProperty: true })) {
        const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
        if (text && printHidden.length < 20) printHidden.push(text.length > 80 ? `${text.slice(0, 77)}...` : text);
      }
      el.style.setProperty('display', 'none', 'important');
      hidden++;
    }
  }

  let floating = 0;
  for (const el of Array.from(document.body.querySelectorAll('*'))) {
    if (getComputedStyle(el).position !== 'fixed') continue;
    const text = (el.textContent || '').trim();
    const control = el.matches('a[href^="#"],button');
    const jump = control && /^(top|back to top|↑|⬆|⇧|▲|☰|menu|×|✕)?(\s*↑)?$/i.test(text);
    if (jump || bare(el) && el.getBoundingClientRect().height < 24) {
      el.style.setProperty('display', 'none', 'important');
      floating++;
    }
  }
  let spacers = 0;
  const painted = (el) =>
    [el, ...el.querySelectorAll('*')].some((n) => {
      const cs = getComputedStyle(n);
      const border = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
      const pseudo = ['::before', '::after'].some((p) => !/^(none|normal|""|'')$/.test(getComputedStyle(n, p).content));
      return cs.backgroundImage !== 'none' || !/rgba\(.*,\s*0\)|transparent/.test(cs.backgroundColor) || border > 0 || pseudo;
    });
  let scope = document.body;
  while (scope) {
    const kids = Array.from(scope.children).filter(
      (c) => !/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|LINK|META)$/.test(c.tagName) && getComputedStyle(c).display !== 'none' &&
        !/^(fixed|absolute)$/.test(getComputedStyle(c).position)
    );
    const last = kids[kids.length - 1];
    if (!last) break;
    if (bare(last) && !painted(last) && last.getBoundingClientRect().height > 0) {
      last.style.setProperty('display', 'none', 'important');
      spacers++;
      continue;
    }
    scope = last;
  }
  return { hidden, floating, spacers, printHidden };
}

/**
 * Chromium takes a figure's PDF description from an SVG `<title>`, not from
 * `aria-label`, so copy one across. An `<img>` with no `alt` at all cannot be
 * described by anyone but its author.
 * @returns {{undescribed: number}}
 */
export function describeGraphicsInPage() {
  for (const svg of document.querySelectorAll('svg')) {
    if (svg.querySelector(':scope > title')) continue;
    const by = (svg.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => document.getElementById(id)?.textContent || '');
    const label = (svg.getAttribute('aria-label') || by.join(' ')).trim();
    if (!label) continue;
    const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    title.textContent = label;
    svg.prepend(title);
  }
  // Chromium tags `<figure>` as a second, undescribed graphic around the
  // image it wraps. It is a grouping element, so say so.
  for (const figure of document.querySelectorAll('figure:not([role]):not([aria-label])')) {
    figure.setAttribute('role', 'group');
  }
  const undescribed = Array.from(document.querySelectorAll('img:not([alt])')).filter(
    (img) => img.checkVisibility() && !/^(none|presentation)$/.test(img.getAttribute('role') || '') && !img.closest('[aria-hidden="true"]')
  );
  return { undescribed: undescribed.length };
}

/**
 * Turn CSS-generated words into real elements. Chromium leaves `::before` and
 * `::after` text untagged, so in an accessible PDF a "Warning:" written in CSS
 * would be filed as decoration and never read aloud. Faint or floating
 * pseudo-elements are decoration and stay as they are. Counters cannot be
 * resolved from script and are left to the unread-text report.
 * @returns {number} how many were made real
 */
export function materializeGeneratedTextInPage() {
  const made = [];
  for (const el of Array.from(document.body.querySelectorAll('*'))) {
    if (el.namespaceURI !== 'http://www.w3.org/1999/xhtml' || el.matches('input,img,br,hr,textarea,select,iframe,canvas,video')) continue;
    if (el.closest('[aria-hidden="true"]')) continue;
    for (const side of ['before', 'after']) {
      const style = getComputedStyle(el, `::${side}`);
      const literal = /^"((?:[^"\\]|\\.)*)"(\s*\/.*)?$/.exec(style.content);
      if (!literal || !/[\p{L}\p{N}]/u.test(literal[1])) continue;
      if (style.display === 'none' || Number(style.opacity) < 0.5 || /^(absolute|fixed)$/.test(style.position)) continue;
      const span = document.createElement('span');
      span.textContent = literal[1].replace(/\\(.)/g, '$1');
      for (const property of Array.from(style)) {
        if (property !== 'content') span.style.setProperty(property, style.getPropertyValue(property));
      }
      made.push({ el, side, span });
    }
  }
  // Insert after every style has been read, so one change cannot alter the next.
  for (const { el, side, span } of made) {
    el.setAttribute(`data-colophon-no-${side}`, '');
    if (side === 'before') el.prepend(span);
    else el.append(span);
  }
  if (made.length) {
    const off = document.createElement('style');
    off.textContent = '[data-colophon-no-before]::before,[data-colophon-no-after]::after{content:none!important}';
    document.head.appendChild(off);
  }
  return made.length;
}

/**
 * Keep what lives only in memory: canvas bitmaps and form values are lost
 * when a section is serialized to HTML.
 * @returns {{canvases: number, tainted: number}}
 */
export function freezeLiveStateInPage() {
  let canvases = 0;
  let tainted = 0;
  for (const c of Array.from(document.querySelectorAll('canvas'))) {
    const r = c.getBoundingClientRect();
    if (!c.width || !c.height || !r.width || !r.height) continue;
    let data;
    try {
      data = c.toDataURL('image/png');
    } catch {
      tainted++;
      continue;
    }
    const img = document.createElement('img');
    for (const a of Array.from(c.attributes)) {
      if (a.name !== 'width' && a.name !== 'height') img.setAttribute(a.name, a.value);
    }
    img.setAttribute('src', data);
    img.setAttribute('alt', c.getAttribute('aria-label') || '');
    img.style.width = r.width + 'px';
    img.style.height = r.height + 'px';
    c.replaceWith(img);
    canvases++;
  }
  for (const el of Array.from(document.querySelectorAll('input, textarea, option'))) {
    if (el.tagName === 'TEXTAREA') el.textContent = el.value;
    else if (el.tagName === 'OPTION') el.toggleAttribute('selected', el.selected);
    else if (el.type === 'checkbox' || el.type === 'radio') el.toggleAttribute('checked', el.checked);
    else if (el.type !== 'password' && el.type !== 'file' && el.type !== 'hidden') el.setAttribute('value', el.value);
  }
  return { canvases, tainted };
}

/**
 * Resources the page asked for and did not get. A missing local stylesheet or
 * image means the PDF is not the document; a missing web font means it is set
 * in a substitute.
 * @param {string[]} [failedUrls] requests the browser reported as failed
 * @returns {Promise<{missing: {type: string, url: string, local: boolean}[], fonts: string[]}>}
 */
export async function findMissingResourcesInPage(failedUrls = []) {
  const failed = new Set(failedUrls);
  const local = (url) => {
    try {
      const u = new URL(url, document.baseURI);
      // A web page pointing at file:// is refused on purpose, not lost.
      return location.protocol === 'file:' ? u.protocol === 'file:' : u.origin === location.origin;
    } catch {
      return false;
    }
  };
  const short = (url) => {
    const s = String(url);
    if (s.startsWith('data:')) return s.slice(0, 40) + '...';
    const here = location.href.slice(0, location.href.lastIndexOf('/') + 1);
    return s.startsWith(here) ? s.slice(here.length) : s;
  };
  const missing = [];
  for (const link of Array.from(document.querySelectorAll('link[rel~="stylesheet"][href]'))) {
    if (link.disabled || /^\s*print\s*$/i.test(link.media || '')) continue;
    const ok = !!link.sheet && !failed.has(link.href);
    if (!ok) missing.push({ type: 'stylesheet', url: short(link.href), local: local(link.href) });
  }
  for (const img of Array.from(document.images)) {
    const url = img.currentSrc || img.getAttribute('src');
    if (!url || !img.complete || img.naturalWidth > 0) continue;
    const decodes = await img.decode().then(() => true, () => false);
    if (!decodes) missing.push({ type: 'image', url: short(url), local: local(url) });
  }
  const fonts = [];
  if (document.fonts) {
    for (const f of Array.from(document.fonts)) if (f.status === 'error') fonts.push(f.family.replace(/["']/g, ''));
  }
  return { missing, fonts: [...new Set(fonts)] };
}
