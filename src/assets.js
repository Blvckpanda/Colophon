/**
 * assets.js — local sibling images survive the request gate.
 *
 * Measured finding (plan v0.8, W1): `<img src="logo.png">` beside a local page
 * is refused by tympan's own request gate (`file://` reads are blocked by
 * design — that gate is the product's safety guarantee), so the image prints
 * as blank space and `tympan lint` reports `broken-asset` for a file the user
 * can see sitting on disk. The fix does NOT weaken the gate: Node reads the
 * file (the process already reads the user's local HTML) and hands the page a
 * data URI, so the printed document is complete and no request is unblocked.
 *
 * Bounds (all deterministic, all local-only):
 *   - only `file:` URLs on images that actually failed;
 *   - only image extensions we can name as MIME types (an `.html` or `.exe`
 *     sibling is never repackaged as a data URL);
 *   - only files that exist and are under the size cap (refusing a 4 GB
 *     asset beats partially loading it).
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const MAX_ASSET_BYTES = 8 * 1024 * 1024;

const MIME_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
};

const CSS_ASSET_MIME_BY_EXT = {
  ...MIME_BY_EXT,
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
};

/** DOM side: local image URLs that exist in the page but failed to load. */
export function collectLocalBrokenImagesInPage() {
  const out = [];
  for (const img of document.images) {
    if (!img.complete || img.naturalWidth !== 0) continue;
    const src = img.currentSrc || img.src || '';
    if (/^file:/i.test(src)) out.push(src);
  }
  return out;
}

/** DOM side: local sibling stylesheet URLs that failed to load under the request gate. */
export function collectLocalFailedStylesheetsInPage(failedUrls = []) {
  const failed = new Set(failedUrls);
  const out = [];
  for (const link of Array.from(document.querySelectorAll('link[rel~="stylesheet"][href]'))) {
    if (link.disabled || /^\s*print\s*$/i.test(link.media || '')) continue;
    const href = link.href || '';
    if ((!link.sheet || failed.has(href)) && /^file:/i.test(href)) out.push(href);
  }
  return out;
}

/** DOM side: swap failed local sources for data URIs the page can paint. */
export function inlineLocalImagesInPage(map) {
  let inlined = 0;
  for (const img of document.images) {
    const cur = img.currentSrc || img.src || '';
    if (map[cur]) {
      // srcset/sizes would re-select the failed candidate on the next sizing
      // pass; a data URI has exactly one variant.
      img.removeAttribute('srcset');
      img.removeAttribute('sizes');
      img.src = map[cur];
      inlined++;
    }
  }
  return inlined;
}

/** DOM side: swap failed local stylesheet `<link>` tags for inline `<style>` tags in place. */
export function inlineLocalStylesheetsInPage(map) {
  let inlined = 0;
  for (const link of Array.from(document.querySelectorAll('link[rel~="stylesheet"][href]'))) {
    const href = link.href || '';
    if (!Object.prototype.hasOwnProperty.call(map, href)) continue;
    const style = document.createElement('style');
    style.setAttribute('data-colophon-inlined-href', link.getAttribute('href') || href);
    if (link.media) style.media = link.media;
    style.textContent = map[href];
    link.replaceWith(style);
    inlined++;
  }
  return inlined;
}

/**
 * Node side: turn the page's list of failing `file:` URLs into data URIs.
 * Local asset inlining is confined to the input document's own directory:
 * real paths are resolved and anything outside `baseDir` (including `..`
 * traversals and symlink escapes) is refused. Without a `baseDir`, nothing is
 * inlined — callers that convert untrusted input (replay, serve, URL inputs)
 * must never read arbitrary local files.
 *
 * @param {string[]} urls file:// URLs reported by collectLocalBrokenImagesInPage
 * @param {{maxBytes?: number, exists?: (p: string) => boolean, read?: (p: string) => Buffer,
 *          stat?: (p: string) => fs.Stats, baseDir?: string}} [io]
 *   injectable for tests; defaults touch the real filesystem.
 * @returns {{map: Record<string,string>, inlined: string[], skipped: Array<{url: string, reason: string}>, bytes: number}}
 */
export function resolveLocalAssets(urls, io = {}) {
  const read = io.read || ((p) => fs.readFileSync(p));
  const maxBytes = io.maxBytes ?? MAX_ASSET_BYTES;
  const map = {};
  const inlined = [];
  const skipped = [];
  let bytes = 0;
  let baseReal = null;
  if (io.baseDir) {
    try {
      baseReal = (io.realpath || fs.realpathSync)(path.resolve(io.baseDir));
    } catch {
      baseReal = null;
    }
  }
  for (const sourceUrl of urls) {
    let p;
    try {
      p = fileURLToPath(sourceUrl);
    } catch {
      skipped.push({ url: sourceUrl, reason: 'not a file URL' });
      continue;
    }
    if (!baseReal) {
      skipped.push({ url: sourceUrl, reason: 'no source directory for local asset lookup' });
      continue;
    }
    let stat = null;
    try {
      stat = io.stat ? io.stat(p) : fs.statSync(p);
    } catch {
      /* missing handled below */
    }
    if (!stat) {
      skipped.push({ url: sourceUrl, reason: 'file does not exist' });
      continue;
    }
    if (!stat.isFile || !stat.isFile()) {
      skipped.push({ url: sourceUrl, reason: 'not a regular file' });
      continue;
    }
    if (stat.size > maxBytes) {
      skipped.push({ url: sourceUrl, reason: `file is larger than ${maxBytes} bytes` });
      continue;
    }
    const ext = path.extname(p).replace('.', '').toLowerCase();
    const mime = MIME_BY_EXT[ext];
    if (!mime) {
      skipped.push({ url: sourceUrl, reason: `.${ext} is not a known image type` });
      continue;
    }
    let real;
    try {
      real = (io.realpath || fs.realpathSync)(p);
    } catch {
      skipped.push({ url: sourceUrl, reason: 'file does not exist' });
      continue;
    }
    const rel = path.relative(baseReal, real);
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      skipped.push({ url: sourceUrl, reason: 'outside the source document directory' });
      continue;
    }
    const buf = Buffer.from(read(real));
    map[sourceUrl] = `data:${mime};base64,${buf.toString('base64')}`;
    inlined.push(sourceUrl);
    bytes += buf.length;
  }
  return { map, inlined, skipped, bytes };
}

/**
 * Node side: turn failing local `file:` stylesheet URLs into inline CSS text,
 * strictly bounded to `io.baseDir`. Only `.css` regular files inside `baseReal`
 * and under `maxBytes` are read; relative `url(...)` references to local image
 * or font files inside `baseReal` are inlined as data URIs.
 *
 * @param {string[]} urls file:// URLs reported by collectLocalFailedStylesheetsInPage
 * @param {{maxBytes?: number, read?: (p: string) => Buffer, stat?: (p: string) => fs.Stats,
 *          realpath?: (p: string) => string, baseDir?: string}} [io]
 * @returns {{map: Record<string,string>, inlined: string[], skipped: Array<{url: string, reason: string}>, bytes: number}}
 */
export function resolveLocalStylesheets(urls, io = {}) {
  const read = io.read || ((p) => fs.readFileSync(p));
  const statFn = io.stat || fs.statSync;
  const realpathFn = io.realpath || fs.realpathSync;
  const maxBytes = io.maxBytes ?? MAX_ASSET_BYTES;
  const map = {};
  const inlined = [];
  const skipped = [];
  let bytes = 0;
  let baseReal = null;
  if (io.baseDir) {
    try {
      baseReal = realpathFn(path.resolve(io.baseDir));
    } catch {
      baseReal = null;
    }
  }
  const insideBase = (real) => {
    const rel = path.relative(baseReal, real);
    return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  };
  const inlineCssUrls = (cssText, cssDir) =>
    cssText.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, quote, rawRef) => {
      const ref = String(rawRef || '').trim();
      if (!ref || /^(?:data:|blob:|about:|https?:|#|\/\/)/i.test(ref)) return full;
      let targetPath;
      try {
        targetPath = /^file:/i.test(ref)
          ? fileURLToPath(ref)
          : path.resolve(cssDir, decodeURIComponent(ref.split(/[?#]/)[0]));
      } catch {
        return full;
      }
      const ext = path.extname(targetPath).replace('.', '').toLowerCase();
      const mime = CSS_ASSET_MIME_BY_EXT[ext];
      if (!mime) return full;
      let st;
      let realRef;
      try {
        st = statFn(targetPath);
        if (!st || !st.isFile || !st.isFile() || st.size > maxBytes) return full;
        realRef = realpathFn(targetPath);
      } catch {
        return full;
      }
      if (!insideBase(realRef)) return full;
      const assetBuf = Buffer.from(read(realRef));
      if (assetBuf.length > maxBytes) return full;
      bytes += assetBuf.length;
      return `url(${quote || '"'}data:${mime};base64,${assetBuf.toString('base64')}${quote || '"'})`;
    });

  for (const sourceUrl of urls) {
    let p;
    try {
      p = fileURLToPath(sourceUrl);
    } catch {
      skipped.push({ url: sourceUrl, reason: 'not a file URL' });
      continue;
    }
    if (!baseReal) {
      skipped.push({ url: sourceUrl, reason: 'no source directory for local asset lookup' });
      continue;
    }
    let stat = null;
    try {
      stat = statFn(p);
    } catch {
      /* missing handled below */
    }
    if (!stat) {
      skipped.push({ url: sourceUrl, reason: 'file does not exist' });
      continue;
    }
    if (!stat.isFile || !stat.isFile()) {
      skipped.push({ url: sourceUrl, reason: 'not a regular file' });
      continue;
    }
    if (stat.size > maxBytes) {
      skipped.push({ url: sourceUrl, reason: `file is larger than ${maxBytes} bytes` });
      continue;
    }
    const ext = path.extname(p).replace('.', '').toLowerCase();
    if (ext !== 'css') {
      skipped.push({ url: sourceUrl, reason: `.${ext} is not a .css stylesheet` });
      continue;
    }
    let real;
    try {
      real = realpathFn(p);
    } catch {
      skipped.push({ url: sourceUrl, reason: 'file does not exist' });
      continue;
    }
    if (!insideBase(real)) {
      skipped.push({ url: sourceUrl, reason: 'outside the source document directory' });
      continue;
    }
    const buf = Buffer.from(read(real));
    if (buf.length > maxBytes) {
      skipped.push({ url: sourceUrl, reason: `file is larger than ${maxBytes} bytes` });
      continue;
    }
    bytes += buf.length;
    map[sourceUrl] = inlineCssUrls(buf.toString('utf8'), path.dirname(real));
    inlined.push(sourceUrl);
  }
  return { map, inlined, skipped, bytes };
}

/**
 * Orchestrate one inline round against an already-loaded page.
 * @param {import('playwright').Page} page the source page (fonts/images settled)
 * @param {{baseDir?: string}} [options] source document directory; required
 * @returns {Promise<{inlined: number, urls: string[], bytes: number, skipped: object[]}>}
 */
export async function inlineLocalAssets(page, options = {}) {
  let inlined = 0;
  const urls = [];
  let bytes = 0;
  const skipped = [];

  const cssUrls = await page.evaluate(collectLocalFailedStylesheetsInPage, options.failedUrls || []);
  if (cssUrls.length) {
    const css = resolveLocalStylesheets(cssUrls, { baseDir: options.baseDir });
    urls.push(...cssUrls);
    bytes += css.bytes;
    skipped.push(...css.skipped);
    if (css.inlined.length) {
      inlined += await page.evaluate(inlineLocalStylesheetsInPage, css.map);
    }
  }

  const imgUrls = await page.evaluate(collectLocalBrokenImagesInPage);
  if (imgUrls.length) {
    const img = resolveLocalAssets(imgUrls, { baseDir: options.baseDir });
    urls.push(...imgUrls);
    bytes += img.bytes;
    skipped.push(...img.skipped);
    if (img.inlined.length) {
      inlined += await page.evaluate(inlineLocalImagesInPage, img.map);
    }
  }

  return { inlined, urls, bytes, skipped };
}
