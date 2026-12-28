/**
 * inspector.js — page-layout inspector data and trace export.
 *
 * The inspector turns the measurements the printer and preview already take
 * into an explainable page model: page and margin boxes, break decisions,
 * source-to-page mapping, overflow/clipping overlays, a predicted tag /
 * reading-order view, and lint findings linked to the DOM nodes that caused
 * them. It does not measure differently and does not add a layout engine:
 * `collectInspectorInPage` runs on the same clean-template page the printer
 * measures, and everything else is a pure transformation of those numbers.
 *
 * The single in-page function is serialized into Chromium by pipeline.js;
 * it therefore has no Node imports or closure scope and takes one serializable
 * argument. The rest of this module is pure (except `writeLayoutTrace`), so the
 * model and trace contracts are testable without a browser.
 */
import fs from 'node:fs';
import path from 'node:path';
import { PRODUCT_NAME, PACKAGE_NAME, VERSION } from './brand.js';

/** Schema id of the in-memory inspector model. */
export const INSPECTOR_SCHEMA = 'colophon-layout-inspector';
/** Schema id of an exported layout trace. */
export const INSPECTOR_TRACE_SCHEMA = 'colophon-layout-trace';
/** Version shared by the inspector model and exported trace. */
export const INSPECTOR_VERSION = '1.0';
/** Cap on elements collected per page/section (readable traces, bounded JSON). */
export const INSPECTOR_MAX_ELEMENTS = 300;

const round2 = (n) => {
  const v = Number(n);
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
};

/**
 * The printed page's boxes in CSS pixels (96/inch): the page, its four margin
 * bands, and the printable text area. Shared by every inspector page.
 * @param {object} geo resolveGeometry() output
 * @returns {object} boxes in sheet-page CSS pixels
 */
export function buildPageBoxes(geo = {}) {
  const W_IN = Number(geo.W_IN) || 0;
  const H_IN = Number(geo.H_IN) || 0;
  const margins = geo.margins || {};
  const page = { x: 0, y: 0, w: Math.round(W_IN * 96), h: Math.round(H_IN * 96) };
  const left = round2((Number(margins.left) || 0) * 96);
  const right = round2((Number(margins.right) || 0) * 96);
  const top = round2((Number(margins.top) || 0) * 96);
  const bottom = round2((Number(margins.bottom) || 0) * 96);
  const content = {
    x: left,
    y: top,
    w: round2((W_IN - (Number(margins.left) || 0) - (Number(margins.right) || 0)) * 96),
    h: round2((H_IN - (Number(margins.top) || 0) - (Number(margins.bottom) || 0)) * 96),
  };
  const bandW = Math.max(0, round2(page.w - left - right));
  const bandH = Math.max(0, round2(page.h - top - bottom));
  return {
    units: 'px',
    dpi: 96,
    page,
    margin: { top, right, bottom, left },
    marginBoxes: {
      top: { x: left, y: 0, w: bandW, h: top },
      right: { x: round2(page.w - right), y: top, w: right, h: bandH },
      bottom: { x: left, y: round2(page.h - bottom), w: bandW, h: bottom },
      left: { x: 0, y: top, w: left, h: bandH },
    },
    content,
  };
}

const PDF_TAG_BY_HTML = Object.freeze({
  h1: 'H1',
  h2: 'H2',
  h3: 'H3',
  h4: 'H4',
  h5: 'H5',
  h6: 'H6',
  p: 'P',
  ul: 'L',
  ol: 'L',
  li: 'LI',
  table: 'Table',
  thead: 'THead',
  tbody: 'TBody',
  tfoot: 'TFoot',
  tr: 'TR',
  th: 'TH',
  td: 'TD',
  figure: 'Figure',
  img: 'Figure',
  svg: 'Figure',
  figcaption: 'Caption',
  blockquote: 'BlockQuote',
  pre: 'Code',
  code: 'Code',
  aside: 'Aside',
  math: 'Formula',
  section: 'Sect',
  article: 'Art',
  a: 'Link',
  caption: 'Caption',
  form: 'Form',
  label: 'Lbl',
  input: 'Form',
  select: 'Form',
  textarea: 'Form',
  button: 'Form',
});

/**
 * Predict the PDF structure tag Chromium's print writer maps an HTML element
 * to, for the inspector's tag/reading-order view. The actual structure tree is
 * the engine's at print time; this is the source-side expectation not a claim
 * about the finished PDF.
 * @param {string} tag HTML tag name (any case)
 * @param {string|null} [role] explicit ARIA role, when present
 * @returns {string|null} PDF structure tag or null for untagged layout nodes
 */
export function predictedPdfTag(tag, role) {
  const r = String(role || '').toLowerCase().trim();
  if (r === 'doc-footnote' || r === 'doc-endnote') return 'FENote';
  if (r === 'note') return 'Note';
  const t = String(tag || '').toLowerCase().trim();
  return PDF_TAG_BY_HTML[t] || null;
}

/** Heading level for h1..h6, else null. */
export function headingLevel(tag) {
  const m = /^h([1-6])$/.exec(String(tag || '').toLowerCase());
  return m ? Number(m[1]) : null;
}

/**
 * In-page collector — serialized into Chromium by pipeline.js/preview.js.
 * Reads the clean-template DOM the printer measures and returns a bounded,
 * plain object describing every visible element's layout box and flags. No
 * imports, no Node scope, one serializable argument.
 *
 * @param {{rootSelector?: string, maxElements?: number}} spec
 * @returns {{root: object|null, total: number, truncated: boolean,
 *   elements: Array<object>, images: Array<object>}}
 */
export function collectInspectorInPage(spec) {
  const opts = spec || {};
  const maxElements = Number.isFinite(opts.maxElements) && opts.maxElements > 0
    ? Math.floor(opts.maxElements)
    : 300;
  const root = document.querySelector(opts.rootSelector || 'main') || document.body;
  const r2 = (n) => {
    const v = Number(n);
    return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
  };
  if (!root) {
    return { root: null, total: 0, truncated: false, elements: [], images: [] };
  }
  const rootRect = root.getBoundingClientRect();
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'META', 'LINK', 'TITLE', 'HEAD', 'BR', 'WBR']);
  const escapeId = (value) => {
    if (typeof CSS !== 'undefined' && CSS && typeof CSS.escape === 'function') return CSS.escape(value);
    return String(value).replace(/[^A-Za-z0-9_-]/g, (c) => '\\' + c);
  };
  const selectorOf = (el) => {
    if (el === root) return el.id ? '#' + escapeId(el.id) : el.tagName.toLowerCase();
    const parts = [];
    let cur = el;
    while (cur && cur !== root && cur.nodeType === 1) {
      let part = cur.tagName.toLowerCase();
      if (cur.id) {
        part += '#' + escapeId(cur.id);
        parts.unshift(part);
        break;
      }
      const parent = cur.parentElement;
      if (parent) {
        const tag = cur.tagName;
        let count = 0;
        let index = 0;
        for (const c of Array.from(parent.children)) {
          if (c.tagName === tag) {
            count++;
            if (c === cur) index = count;
          }
        }
        if (count > 1) part += ':nth-of-type(' + index + ')';
      }
      parts.unshift(part);
      cur = cur.parentElement;
    }
    return parts.join(' > ') || (root.id ? '#' + escapeId(root.id) : root.tagName.toLowerCase());
  };
  const descriptorOf = (el) => {
    const id = el.id ? '#' + el.id : '';
    const cls = el.className && typeof el.className === 'string'
      ? '.' + el.className.trim().split(/\s+/)[0]
      : '';
    return (el.tagName.toLowerCase() + id + cls).slice(0, 60);
  };
  const depthOf = (el) => {
    let depth = 0;
    let cur = el;
    while (cur && cur !== root && depth < 64) {
      depth++;
      cur = cur.parentElement;
    }
    return depth;
  };

  const all = Array.from(root.querySelectorAll('*'));
  const elements = [];
  const images = [];
  let total = 0;
  for (const el of all) {
    if (SKIP.has(el.tagName)) continue;
    const cs = getComputedStyle(el);
    if (!cs || cs.display === 'none' || cs.visibility === 'hidden') continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) continue;
    total++;
    if (elements.length >= maxElements) continue;

    const tag = el.tagName.toLowerCase();
    const rawText = el.children.length <= 4 ? (el.textContent || '') : '';
    const text = String(rawText).replace(/\s+/g, ' ').trim().slice(0, 120);
    const scrollW = Number(el.scrollWidth) || 0;
    const scrollH = Number(el.scrollHeight) || 0;
    const clientW = Number(el.clientWidth) || 0;
    const clientH = Number(el.clientHeight) || 0;
    const overflowX = String(cs.overflowX || 'visible');
    const overflowY = String(cs.overflowY || 'visible');
    const clipX = overflowX !== 'visible' && scrollW > clientW + 1;
    const clipY = overflowY !== 'visible' && scrollH > clientH + 1;
    const isImg = tag === 'img';
    const src = isImg ? (el.currentSrc || el.src || el.getAttribute('src') || '') : null;
    const alt = isImg ? (el.getAttribute('alt') || '') : null;
    const hasAlt = isImg ? el.hasAttribute('alt') : undefined;
    const broken = isImg ? !!(el.complete && el.naturalWidth === 0) : undefined;
    const entry = {
      selector: selectorOf(el),
      descriptor: descriptorOf(el),
      tag,
      id: el.id || null,
      role: el.getAttribute('role') || null,
      className: typeof el.className === 'string' ? el.className.trim().slice(0, 80) : '',
      depth: depthOf(el),
      text,
      box: {
        x: r2(rect.left - rootRect.left),
        y: r2(rect.top - rootRect.top),
        w: r2(rect.width),
        h: r2(rect.height),
      },
      clipX,
      clipY,
      clipAmountX: clipX ? r2(scrollW - clientW) : 0,
      clipAmountY: clipY ? r2(scrollH - clientH) : 0,
      fixed: cs.position === 'fixed',
      image: isImg ? { src, alt, hasAlt, broken } : null,
    };
    elements.push(entry);
    if (isImg && images.length < 60) {
      images.push({
        selector: entry.selector,
        src,
        alt,
        hasAlt,
        broken,
        box: entry.box,
      });
    }
  }
  return {
    root: {
      selector: selectorOf(root),
      width: r2(rootRect.width),
      height: r2(rootRect.height),
      scrollWidth: Number(root.scrollWidth) || 0,
      scrollHeight: Number(root.scrollHeight) || 0,
    },
    total,
    truncated: total > elements.length,
    elements,
    images,
  };
}

/** Compact DOM-node reference attached to a linked finding. */
function findingNode(el) {
  if (!el) return null;
  return {
    selector: el.selector || null,
    tag: el.tag || null,
    page: el.page ?? null,
    sectionId: el.sectionId ?? null,
    sheetBox: el.sheetBox || null,
    text: el.text || null,
    pdfTag: el.pdfTag || null,
  };
}

const DOCUMENT_NODE = Object.freeze({
  selector: 'html',
  tag: 'html',
  page: null,
  sectionId: null,
  sheetBox: null,
  text: null,
  pdfTag: null,
});

function headingElements(elements) {
  return elements.filter((e) => /^h[1-6]$/i.test(e.tag || ''));
}

/**
 * Link lint findings to the DOM elements that caused them (pure).
 * Page-level findings point at the section/page element, broken assets at the
 * failing image, fixed/viewport findings at the descriptor-matched elements,
 * and accessibility findings at the matching source element. A finding with no
 * more specific node falls back to the document root.
 * @param {Array<object>} findings lintDocument() findings
 * @param {Array<object>} pages inspector pages (already mapped)
 * @returns {Array<object>} cloned findings with `node` (and `nodes` when many)
 */
export function linkFindings(findings = [], pages = []) {
  const elements = [];
  for (const page of pages) {
    for (const el of page.elements || []) elements.push(el);
  }
  const pageByIndex = new Map(pages.map((p) => [p.index, p]));
  const images = elements.filter((e) => e.tag === 'img');
  const findImage = (src) => {
    if (!src) return null;
    const target = String(src);
    return (
      images.find((e) => e.image && (e.image.src === target || String(e.image.src || '').endsWith(target) || target.endsWith(String(e.image.src || '')))) ||
      null
    );
  };
  const pageRoot = (finding) => {
    const page = pageByIndex.get(Number(finding.page));
    if (!page) return null;
    const candidates = (page.elements || []).filter((e) => e.tag === 'section' || e.tag === 'article' || e.tag === 'main');
    if (finding.sectionId) {
      const exact = candidates.find((e) => e.id === finding.sectionId);
      if (exact) return exact;
      const byId = (page.elements || []).find((e) => e.id === finding.sectionId);
      if (byId) return byId;
    }
    return candidates[0] || (page.elements || [])[0] || null;
  };
  const matchDescriptor = (desc) =>
    elements.find(
      (e) =>
        e.descriptor === desc ||
        e.selector === desc ||
        (e.tag && desc && String(desc).startsWith(e.tag + '#' + e.id)) ||
        (e.tag && desc && e.descriptor && String(desc).startsWith(e.descriptor))
    ) || null;

  return (findings || []).map((finding) => {
    const out = { ...finding };
    let matches = [];
    const rule = String(finding.rule || '');
    if (finding.page != null) {
      const root = pageRoot(finding);
      if (root) matches.push(root);
    }
    if (rule === 'broken-asset' || finding.src) {
      let img = findImage(finding.src);
      if (!img) {
        const brokenImages = elements.filter((e) => e.tag === 'img' && e.flags && e.flags.brokenImage);
        img = finding.page != null
          ? brokenImages.find((e) => e.page === Number(finding.page)) || null
          : brokenImages[0] || null;
      }
      if (img) matches = [img];
    }
    if (Array.isArray(finding.elements)) {
      const found = finding.elements.map(matchDescriptor).filter(Boolean);
      if (found.length) matches = found;
    }
    if (rule === 'blocked-request' && Array.isArray(finding.urls)) {
      const found = finding.urls.map(findImage).filter(Boolean);
      if (found.length) matches = found;
    }
    if (rule.startsWith('a11y-')) {
      let el = null;
      if (rule === 'a11y-img-alt') {
        el = images.find((e) => e.image && e.image.hasAlt === false) || images[0] || null;
      } else if (rule === 'a11y-form-label') {
        el = elements.find((e) => ['input', 'select', 'textarea'].includes(e.tag)) || null;
      } else if (rule === 'a11y-generic-link') {
        el = elements.find((e) => e.tag === 'a') || null;
      } else if (rule === 'a11y-table-headers') {
        el = elements.find((e) => e.tag === 'table') || null;
      } else if (rule === 'a11y-contrast') {
        el = elements.find((e) => e.text && e.tag !== 'html') || null;
      } else if (rule === 'a11y-heading-order' || rule === 'a11y-heading-count' || rule === 'a11y-no-headings') {
        el = headingElements(elements)[0] || null;
      }
      if (el) matches = [el];
      if (!matches.length && finding.page != null) {
        const root = pageRoot(finding);
        if (root) matches = [root];
      }
    }
    if (!matches.length && !finding.page && (rule === 'print-css-in-source' || rule === 'inconsistent-scale' || rule === 'column-narrower-than-layout' || rule === 'content-width-clamped' || rule === 'no-pages' || rule === 'a11y-html-lang')) {
      matches = [DOCUMENT_NODE];
    }
    if (matches.length) {
      const unique = [];
      const seen = new Set();
      for (const el of matches) {
        const key = `${el.page ?? ''}|${el.selector ?? ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        unique.push(el);
      }
      out.node = findingNode(unique[0]);
      if (unique.length > 1) out.nodes = unique.slice(0, 8).map(findingNode);
    } else {
      out.node = findingNode(DOCUMENT_NODE);
    }
    return out;
  });
}

function sectionBreakDecisions(page, pageSource, boxes, totalPages) {
  const breaks = [];
  const p = pageSource || {};
  const index = page.index;
  breaks.push({
    type: 'section-start',
    page: index,
    atY: boxes.content.y,
    reason: 'section layout prints each detected section on its own sheet',
  });
  const scale = Number(p.scaleApplied) || 1;
  if (scale < 0.999) {
    const widthBound = p.scaledFor === 'width';
    breaks.push({
      type: widthBound ? 'scale-width' : 'scale-height',
      page: index,
      scale,
      atY: round2(boxes.content.y + Math.min(boxes.content.h, Number(p.contentHeightPx) || 0)),
      reason: widthBound
        ? `content is wider than the text column; scaled to ${Math.round(scale * 100)}% to fit`
        : `content is taller than the text area; scaled to ${Math.round(scale * 100)}% to fit one sheet`,
    });
  }
  const endY = round2(boxes.content.y + Math.min(boxes.content.h, Number(p.contentHeightPx) || 0));
  if (Number(p.vhClamped) > 0) {
    breaks.push({
      type: 'viewport-clamp',
      page: index,
      count: Number(p.vhClamped),
      atY: endY,
      reason: `${p.vhClamped} viewport-sized block(s) were rewritten to the text-area height before measuring`,
    });
  }
  breaks.push({
    type: 'content-end',
    page: index,
    atY: endY,
    reason: p.blankTailPx > 0 ? `content ends here; ${Math.round(p.blankTailPx)}px of sheet below stays blank` : 'content reaches the bottom of the text area',
  });
  if (index < totalPages) {
    breaks.push({
      type: 'next-section',
      page: index,
      atY: endY,
      reason: 'the next section starts on a new sheet',
    });
  } else {
    breaks.push({
      type: 'document-end',
      page: index,
      atY: endY,
      reason: 'end of the document',
    });
  }
  if (p.strandedHeading) {
    breaks.push({
      type: 'stranded-heading',
      page: index,
      atY: endY,
      reason: 'the sheet ends on a heading; the content it introduces follows on the next sheet',
    });
  }
  return breaks;
}

function flowBreakDecisions(page, pageSource, boxes, totalPages) {
  const breaks = [
    {
      type: 'flow-page',
      page: page.index,
      atY: boxes.content.y,
      reason: 'Chromium paginates flowing content; the break position is measured from the PDF page',
    },
  ];
  const p = pageSource || {};
  const endY = round2(boxes.content.y + Math.min(boxes.content.h, Number(p.contentHeightPx) || 0));
  if (p.blank) breaks.push({ type: 'blank-page', page: page.index, atY: endY, reason: 'the sheet is empty' });
  if (p.clipped) breaks.push({ type: 'clipped-page', page: page.index, atY: endY, reason: 'text extends past the sheet edge and is clipped' });
  if (p.strandedHeading) breaks.push({ type: 'stranded-heading', page: page.index, atY: endY, reason: 'the sheet ends on heading-sized text' });
  if (typeof p.fillRatio === 'number' && p.fillRatio < 0.1) breaks.push({ type: 'near-empty', page: page.index, atY: endY, reason: 'the sheet is below the 10% flow fill floor — a widow or unbreakable block forced the break' });
  if (p.keptTogether === false) breaks.push({ type: 'split-keep-together', page: page.index, atY: endY, reason: 'a keep-together block split across sheets' });
  breaks.push({
    type: page.index < totalPages ? 'page-end' : 'document-end',
    page: page.index,
    atY: endY,
    reason: page.index < totalPages ? 'the next sheet begins after this break' : 'end of the document',
  });
  return breaks;
}

/**
 * Build the inspector model from existing measurements (pure).
 *
 * @param {object} input
 *   input?: string                 display label for the document
 *   layout?: 'section'|'flow'
 *   geometry: object               resolveGeometry() output
 *   pages?: Array<object>          judged page records (with index/sectionId/title/shot/etc.)
 *   snapshots?: Array<object>      collectInspectorInPage() outputs aligned with pages
 *   findings?: Array<object>       lintDocument() findings (linked to nodes here)
 *   quality?: object|null
 *   qualityLine?: string|null
 * @returns {object} inspector model (schema INSPECTOR_SCHEMA)
 */
export function buildInspectorReport(input = {}) {
  const layout = input.layout === 'flow' ? 'flow' : 'section';
  const geometry = input.geometry || {};
  const boxes = buildPageBoxes(geometry);
  const rawPages = Array.isArray(input.pages) ? input.pages : [];
  const snapshots = Array.isArray(input.snapshots) ? input.snapshots : [];
  const totalPages = rawPages.length;
  const pages = [];
  const readingOrder = [];
  const sourceToPage = [];
  const allElements = [];
  let orderCounter = 0;

  for (let i = 0; i < rawPages.length; i++) {
    const pageSource = rawPages[i] || {};
    const index = Number(pageSource.index) || i + 1;
    const snapshot = snapshots[i] || null;
    const sectionId = pageSource.sectionId ?? snapshot?.sectionId ?? null;
    const title = pageSource.title ?? snapshot?.title ?? null;
    const scale = Number.isFinite(Number(pageSource.scaleApplied)) && Number(pageSource.scaleApplied) > 0
      ? Number(pageSource.scaleApplied)
      : 1;
    const mainW = Number(snapshot?.root?.width) > 0 ? Number(snapshot.root.width) : Number(geometry.contentW) || boxes.content.w;
    const mainOffsetLayout = (boxes.content.w - mainW) / 2;
    const originX = boxes.content.x + (boxes.content.w - mainW * scale) / 2;
    const originY = boxes.content.y;

    const pageElements = [];
    const overflow = [];
    const clipping = [];
    for (const raw of snapshot?.elements || []) {
      const box = raw.box || { x: 0, y: 0, w: 0, h: 0 };
      const layoutX = Number(box.x) || 0;
      const layoutY = Number(box.y) || 0;
      const layoutW = Number(box.w) || 0;
      const layoutH = Number(box.h) || 0;
      const colLeft = mainOffsetLayout + layoutX;
      const colRight = colLeft + layoutW;
      const colTop = layoutY;
      const colBottom = layoutY + layoutH;
      const overflowX = colLeft < -0.5 || colRight > boxes.content.w + 0.5;
      const overflowY = colTop < -0.5 || colBottom > boxes.content.h + 0.5;
      const amountX = overflowX ? round2(Math.max(0, -colLeft, colRight - boxes.content.w)) : 0;
      const amountY = overflowY ? round2(Math.max(0, -colTop, colBottom - boxes.content.h)) : 0;
      const sheetBox = {
        x: round2(originX + layoutX * scale),
        y: round2(originY + layoutY * scale),
        w: round2(layoutW * scale),
        h: round2(layoutH * scale),
      };
      const sheetClipLeft = sheetBox.x < boxes.content.x - 0.5;
      const sheetClipTop = sheetBox.y < boxes.content.y - 0.5;
      const sheetClipRight = sheetBox.x + sheetBox.w > boxes.content.x + boxes.content.w + 0.5;
      const sheetClipBottom = sheetBox.y + sheetBox.h > boxes.content.y + boxes.content.h + 0.5;
      const sheetClipX = sheetClipLeft || sheetClipRight;
      const sheetClipY = sheetClipTop || sheetClipBottom;
      const pdfTag = predictedPdfTag(raw.tag, raw.role);
      const semantic = !!pdfTag;
      const order = semantic ? ++orderCounter : null;
      const element = {
        page: index,
        sectionId,
        selector: raw.selector,
        descriptor: raw.descriptor || null,
        tag: raw.tag,
        id: raw.id ?? null,
        role: raw.role ?? null,
        className: raw.className || '',
        depth: raw.depth ?? 0,
        text: raw.text || '',
        pdfTag,
        semantic,
        order,
        layoutBox: { x: round2(layoutX), y: round2(layoutY), w: round2(layoutW), h: round2(layoutH) },
        sheetBox,
        flags: {
          overflowX,
          overflowY,
          amountX,
          amountY,
          clipX: !!raw.clipX,
          clipY: !!raw.clipY,
          sheetClipX,
          sheetClipY,
          fixed: !!raw.fixed,
          brokenImage: !!(raw.image && raw.image.broken),
        },
        image: raw.image || null,
      };
      pageElements.push(element);
      allElements.push(element);
      sourceToPage.push({
        selector: element.selector,
        page: index,
        sectionId,
        title,
        tag: element.tag,
        pdfTag,
        order,
        sheetBox,
      });
      if (semantic) {
        readingOrder.push({
          order,
          page: index,
          sectionId,
          selector: element.selector,
          sourceTag: element.tag,
          pdfTag,
          level: headingLevel(element.tag),
          text: element.text,
          depth: element.depth,
          sheetBox,
        });
      }
      if (overflowX || overflowY) {
        const kinds = [];
        if (overflowX) kinds.push('column');
        if (overflowY) kinds.push('height');
        overflow.push({
          selector: element.selector,
          page: index,
          sectionId,
          tag: element.tag,
          text: element.text,
          kinds,
          amountX,
          amountY,
          layoutBox: element.layoutBox,
          sheetBox,
        });
      }
      if (raw.clipX || raw.clipY || sheetClipX || sheetClipY) {
        const edges = [];
        if (raw.clipX || sheetClipRight) edges.push('right');
        if (sheetClipLeft) edges.push('left');
        if (raw.clipY || sheetClipBottom) edges.push('bottom');
        if (sheetClipTop) edges.push('top');
        const clipKinds = [];
        if (raw.clipX || raw.clipY) clipKinds.push('internal');
        if (sheetClipX || sheetClipY) clipKinds.push('sheet-edge');
        clipping.push({
          selector: element.selector,
          page: index,
          sectionId,
          tag: element.tag,
          text: element.text,
          kinds: clipKinds,
          edges: [...new Set(edges)],
          amountX: round2(raw.clipX ? Number(raw.clipAmountX) || 0 : 0),
          amountY: round2(raw.clipY ? Number(raw.clipAmountY) || 0 : 0),
          layoutBox: element.layoutBox,
          sheetBox,
        });
      }
    }

    const pageRecord = {
      index,
      page: index,
      sectionId,
      title,
      shot: pageSource.shot ?? null,
      layout,
      fillRatio: pageSource.fillRatio ?? null,
      scaleApplied: scale,
      scaledFor: pageSource.scaledFor ?? null,
      contentHeightPx: pageSource.contentHeightPx ?? null,
      usableHeightPx: pageSource.usableHeightPx ?? null,
      blankTailPx: pageSource.blankTailPx ?? null,
      underfilled: pageSource.underfilled ?? null,
      strandedHeading: !!pageSource.strandedHeading,
      lastBlockKind: pageSource.lastBlockKind ?? null,
      keptTogether: pageSource.keptTogether ?? null,
      boxes: {
        units: 'px',
        dpi: 96,
        page: boxes.page,
        margin: boxes.margin,
        marginBoxes: boxes.marginBoxes,
        content: boxes.content,
      },
      breaks: layout === 'flow'
        ? flowBreakDecisions({ index }, pageSource, boxes, totalPages)
        : sectionBreakDecisions({ index }, { ...pageSource, vhClamped: snapshot?.vhClamped ?? pageSource.vhClamped ?? 0 }, boxes, totalPages),
      elements: pageElements,
      overlays: { overflow, clipping },
      snapshot: snapshot
        ? {
            total: snapshot.total ?? pageElements.length,
            truncated: !!snapshot.truncated,
            rootWidth: snapshot.root?.width ?? null,
            rootHeight: snapshot.root?.height ?? null,
          }
        : null,
    };
    pages.push(pageRecord);
  }

  const linkedFindings = linkFindings(input.findings || [], pages);
  const summary = {
    pages: pages.length,
    elements: allElements.length,
    readingOrder: readingOrder.length,
    overflow: pages.reduce((n, p) => n + p.overlays.overflow.length, 0),
    clipping: pages.reduce((n, p) => n + p.overlays.clipping.length, 0),
    findings: linkedFindings.length,
    errors: linkedFindings.filter((f) => f.severity === 'error').length,
    warnings: linkedFindings.filter((f) => f.severity === 'warning').length,
    notes: linkedFindings.filter((f) => f.severity === 'note').length,
  };
  const model = {
    schema: INSPECTOR_SCHEMA,
    version: INSPECTOR_VERSION,
    input: input.input ?? null,
    layout,
    units: 'px',
    sheet: { w: boxes.page.w, h: boxes.page.h },
    geometry,
    boxes: {
      page: boxes.page,
      margin: boxes.margin,
      marginBoxes: boxes.marginBoxes,
      content: boxes.content,
    },
    pages,
    readingOrder,
    sourceToPage,
    findings: linkedFindings,
    summary,
  };
  if (input.quality) model.quality = input.quality;
  if (input.qualityLine) model.qualityLine = input.qualityLine;
  return model;
}

/**
 * Build a standalone exportable trace from a preview/convert report (or an
 * inspector model). Pure and JSON-serializable.
 * @param {object} source report with `.inspector` or an inspector model
 * @returns {object} trace with schema INSPECTOR_TRACE_SCHEMA
 */
export function buildLayoutTrace(source) {
  const inspector = source && source.inspector ? source.inspector : source;
  if (!inspector || inspector.schema !== INSPECTOR_SCHEMA) {
    throw new Error('buildLayoutTrace: pass a preview/convert report (.inspector) or an inspector model');
  }
  const trace = {
    schema: INSPECTOR_TRACE_SCHEMA,
    version: INSPECTOR_VERSION,
    product: { name: PRODUCT_NAME, package: PACKAGE_NAME, version: VERSION },
    input: inspector.input ?? (source && source.input) ?? null,
    layout: inspector.layout,
    units: inspector.units,
    sheet: inspector.sheet,
    geometry: inspector.geometry,
    boxes: inspector.boxes,
    summary: inspector.summary,
    pages: inspector.pages,
    readingOrder: inspector.readingOrder,
    sourceToPage: inspector.sourceToPage,
    findings: inspector.findings,
  };
  const quality = (source && source.quality) || inspector.quality || null;
  if (quality) trace.quality = quality;
  const qualityLine = (source && source.qualityLine) || inspector.qualityLine || null;
  if (qualityLine) trace.qualityLine = qualityLine;
  return trace;
}

/** Pretty, stable JSON text for a trace. */
export function formatLayoutTrace(source) {
  const trace = source && source.schema === INSPECTOR_TRACE_SCHEMA ? source : buildLayoutTrace(source);
  return JSON.stringify(trace, null, 2) + '\n';
}

/** Safe default filename for an exported trace. */
export function traceFileName(input) {
  const base = path.basename(String(input || 'document')).replace(/\.[^.]+$/, '') || 'document';
  return `${base}.trace.json`;
}

/** Write a layout trace JSON file, creating parent directories. */
export function writeLayoutTrace(source, outPath) {
  const trace = buildLayoutTrace(source);
  const file = path.resolve(outPath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, formatLayoutTrace(trace));
  return { path: file, trace };
}
