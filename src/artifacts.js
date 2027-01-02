/**
 * artifacts.js — declare everything the structure tree does not cover as an
 * artifact.
 *
 * PDF/UA requires every painted mark to be either tagged or marked as an
 * artifact. Chromium tags text and figures but paints page backgrounds,
 * borders and shadows bare, so its tagged output fails ISO 14289 clause 7.1
 * on even a one-line document. This walks each content stream and brackets
 * the unmarked painting operators with /Artifact BMC ... EMC.
 */
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, decodePDFRawStream } from 'pdf-lib';

const WHITE = new Set([0, 9, 10, 12, 13, 32]);
const DELIMITER = new Set([...'()<>[]{}/%'].map((c) => c.charCodeAt(0)));
const PAINT = new Set(['f', 'F', 'f*', 'S', 's', 'B', 'B*', 'b', 'b*']);
const SHOW = new Set(['Tj', 'TJ', "'", '"', 'sh', 'BI']);

const regular = (b) => b !== undefined && !WHITE.has(b) && !DELIMITER.has(b);

/** Yield `{op, start, end}` per operator; `start` includes its operands. */
export function* operators(bytes) {
  let i = 0;
  let start = -1;
  let nesting = 0;
  const n = bytes.length;
  while (i < n) {
    const b = bytes[i];
    if (WHITE.has(b)) {
      i++;
      continue;
    }
    if (b === 0x25) {
      while (i < n && bytes[i] !== 10 && bytes[i] !== 13) i++;
      continue;
    }
    if (start === -1) start = i;
    if (b === 0x28) {
      let open = 1;
      for (i++; i < n && open; i++) {
        if (bytes[i] === 0x5c) i++;
        else if (bytes[i] === 0x28) open++;
        else if (bytes[i] === 0x29) open--;
      }
    } else if (b === 0x3c && bytes[i + 1] === 0x3c) {
      nesting++;
      i += 2;
    } else if (b === 0x3e && bytes[i + 1] === 0x3e) {
      nesting--;
      i += 2;
    } else if (b === 0x3c) {
      while (i < n && bytes[i] !== 0x3e) i++;
      i++;
    } else if (b === 0x5b) {
      nesting++;
      i++;
    } else if (b === 0x5d) {
      nesting--;
      i++;
    } else if (b === 0x2f) {
      for (i++; regular(bytes[i]); i++);
    } else if (!regular(b)) {
      i++;
    } else {
      let j = i;
      while (regular(bytes[j])) j++;
      const word = String.fromCharCode(...bytes.subarray(i, j));
      i = j;
      if (nesting || /^([+-]?(\d+\.?\d*|\.\d+)|true|false|null)$/.test(word)) continue;
      if (word === 'BI') {
        // Inline image: binary data runs to an EI standing on its own.
        for (; i < n; i++) {
          if (bytes[i] === 0x45 && bytes[i + 1] === 0x49 && WHITE.has(bytes[i - 1]) && !regular(bytes[i + 2])) {
            i += 2;
            break;
          }
        }
      }
      const operand = word === 'Do' ? String.fromCharCode(...bytes.subarray(start, j - 2)).trim() : null;
      yield { op: word, start, end: i, operand };
      start = -1;
    }
  }
}

/**
 * @param {Uint8Array} bytes  one content stream
 * @param {(name: string) => boolean} wrapXObject  false when the XObject
 *   carries its own tags and must not be hidden inside an artifact
 * @returns {Uint8Array|null} null when nothing needed wrapping
 */
export function markArtifacts(bytes, wrapXObject = () => true) {
  const spans = [];
  let depth = 0;
  let path = -1;
  for (const { op, start, end, operand } of operators(bytes)) {
    if (op === 'BMC' || op === 'BDC') depth++;
    else if (op === 'EMC') depth--;
    else if (op === 'm' || op === 're') {
      if (path === -1) path = start;
    } else if (op === 'n') path = -1;
    else if (PAINT.has(op)) {
      if (depth === 0) spans.push([path === -1 ? start : path, end]);
      path = -1;
    } else if (depth === 0 && (SHOW.has(op) || (op === 'Do' && wrapXObject(operand.slice(1))))) {
      spans.push([start, end]);
    }
  }
  if (!spans.length) return null;
  const open = Buffer.from('\n/Artifact BMC\n');
  const close = Buffer.from('\nEMC\n');
  const out = [];
  let from = 0;
  for (const [a, b] of spans) {
    out.push(bytes.subarray(from, a), open, bytes.subarray(a, b), close);
    from = b;
  }
  out.push(bytes.subarray(from));
  return Buffer.concat(out);
}

const decode = (stream) =>
  stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getUnencodedContents();

/** Apply {@link markArtifacts} to every page of a loaded pdf-lib document. */
export function markArtifactsInDocument(doc) {
  const ctx = doc.context;
  const done = new Map();

  const xobjects = (resources) => (resources ? resources.lookupMaybe(PDFName.of('XObject'), PDFDict) : undefined);

  // Whether a form, or anything it draws, carries tags.
  const tags = new Map();
  const isTagged = (ref, resources) => {
    if (tags.has(ref.tag)) return tags.get(ref.tag);
    tags.set(ref.tag, false);
    const stream = ctx.lookup(ref);
    if (String(stream.dict.get(PDFName.of('Subtype'))) !== '/Form') return false;
    const inner = stream.dict.lookupMaybe(PDFName.of('Resources'), PDFDict) || resources;
    const result = Array.from(operators(decode(stream))).some((o) => {
      if (o.op === 'BDC') return true;
      const child = o.op === 'Do' ? xobjects(inner)?.get(PDFName.of(o.operand.slice(1))) : null;
      return child instanceof PDFRef && isTagged(child, inner);
    });
    tags.set(ref.tag, result);
    return result;
  };

  // True when the caller may wrap the invocation. A tagged form may not be
  // hidden, so the bare painting inside it is marked instead.
  const handle = (resources, name) => {
    const ref = xobjects(resources)?.get(PDFName.of(name));
    if (!(ref instanceof PDFRef) || !isTagged(ref, resources)) return true;
    if (done.has(ref.tag)) return false;
    done.set(ref.tag, true);
    const stream = ctx.lookup(ref);
    const inner = stream.dict.lookupMaybe(PDFName.of('Resources'), PDFDict) || resources;
    const next = markArtifacts(decode(stream), (n) => handle(inner, n));
    if (next) {
      const kept = {};
      for (const [key, value] of stream.dict.entries()) {
        if (!['/Filter', '/Length', '/DecodeParms'].includes(String(key))) kept[String(key).slice(1)] = value;
      }
      ctx.assign(ref, ctx.flateStream(next, kept));
    }
    return false;
  };

  for (const page of doc.getPages()) {
    const contents = page.node.Contents();
    if (!contents) continue;
    const streams = contents instanceof PDFArray ? contents.asArray().map((r) => ctx.lookup(r)) : [contents];
    const bytes = Buffer.concat(streams.flatMap((s) => [Buffer.from(decode(s)), Buffer.from('\n')]));
    const resources = page.node.Resources();
    const next = markArtifacts(bytes, (name) => handle(resources, name));
    if (next) page.node.set(PDFName.of('Contents'), ctx.register(ctx.flateStream(next)));
  }
}

/** Structure types Chromium writes that PDF 1.7 does not define. */
const PDF17_EQUIVALENT = { Strong: 'Span', Em: 'Span', Title: 'P', Sub: 'Span', FENote: 'Note', Aside: 'Div', DocumentFragment: 'Div' };

/**
 * Two things Chromium's structure tree gets wrong for PDF/UA: list item
 * bodies are not wrapped in `LBody`, and (for PDF 1.7) some element types
 * have no role mapping.
 * @param {import('pdf-lib').PDFDocument} doc
 * @param {{roleMap?: boolean}} [opts]
 */
export function repairStructure(doc, { roleMap = true } = {}) {
  const ctx = doc.context;
  const root = doc.catalog.lookupMaybe(PDFName.of('StructTreeRoot'), PDFDict);
  if (!root) return;
  const name = (n) => PDFName.of(n);
  const resolve = (v) => (v instanceof PDFRef ? ctx.lookup(v) : v);

  // ParentTree: the reverse index from marked content back to its element.
  const parents = new Map();
  const readTree = (node) => {
    const d = resolve(node);
    if (!(d instanceof PDFDict)) return;
    const nums = resolve(d.get(name('Nums')));
    if (nums) for (let i = 0; i + 1 < nums.size(); i += 2) parents.set(resolve(nums.get(i)).asNumber(), { nums, at: i + 1 });
    const kids = resolve(d.get(name('Kids')));
    if (kids) kids.asArray().forEach(readTree);
  };
  readTree(root.get(name('ParentTree')));

  const repoint = (owner, key, index, from, to) => {
    const holder = resolve(owner)?.get(name(key)) ?? resolve(owner)?.dict?.get(name(key));
    const entry = holder && parents.get(resolve(holder).asNumber());
    if (!entry) return;
    if (index === null) {
      if (entry.nums.get(entry.at) === from) entry.nums.set(entry.at, to);
      return;
    }
    const list = resolve(entry.nums.get(entry.at));
    if (list instanceof PDFArray && index < list.size() && list.get(index) === from) list.set(index, to);
  };

  const unmapped = new Set();
  const seen = new Set();
  const visit = (value) => {
    const elem = resolve(value);
    if (elem instanceof PDFArray) return elem.asArray().forEach(visit);
    if (!(elem instanceof PDFDict) || !elem.get(name('S')) || seen.has(elem)) return;
    seen.add(elem);
    const type = elem.get(name('S')).decodeText();
    if (PDF17_EQUIVALENT[type]) unmapped.add(type);
    const k = elem.get(name('K'));
    if (k === undefined) return;
    const kids = resolve(k) instanceof PDFArray ? resolve(k).asArray() : [k];
    kids.forEach(visit);
    if (type !== 'LI' || !(value instanceof PDFRef)) return;

    const isPart = (kid) => ['/Lbl', '/LBody'].includes(String(resolve(kid) instanceof PDFDict ? resolve(kid).get(name('S')) : ''));
    if (kids.every(isPart)) return;
    const next = [];
    let body = null;
    for (const kid of kids) {
      if (isPart(kid)) {
        next.push(kid);
        body = null;
        continue;
      }
      if (!body) {
        const dict = ctx.obj({ Type: 'StructElem', S: 'LBody', P: value, K: [] });
        if (elem.get(name('Pg'))) dict.set(name('Pg'), elem.get(name('Pg')));
        body = { ref: ctx.register(dict), kids: dict.get(name('K')) };
        next.push(body.ref);
      }
      body.kids.push(kid);
      const target = resolve(kid);
      const page = elem.get(name('Pg'));
      if (target instanceof PDFNumber) repoint(page, 'StructParents', target.asNumber(), value, body.ref);
      else if (target instanceof PDFDict && target.get(name('S'))) target.set(name('P'), body.ref);
      else if (target instanceof PDFDict && String(target.get(name('Type'))) === '/MCR') {
        const owner = target.get(name('Stm')) || target.get(name('Pg')) || page;
        repoint(owner, 'StructParents', resolve(target.get(name('MCID'))).asNumber(), value, body.ref);
      } else if (target instanceof PDFDict && target.get(name('Obj'))) {
        repoint(target.get(name('Obj')), 'StructParent', null, value, body.ref);
      }
    }
    elem.set(name('K'), ctx.obj(next));
  };
  visit(root.get(name('K')));

  if (roleMap && unmapped.size) {
    const map = resolve(root.get(name('RoleMap'))) || ctx.obj({});
    for (const type of unmapped) map.set(name(type), name(PDF17_EQUIVALENT[type]));
    root.set(name('RoleMap'), map);
  }
}

/**
 * Words the finished PDF files as decoration, which a screen reader skips.
 * Usually watermarks; sometimes something the author meant to be read.
 * @param {Uint8Array} bytes  the tagged PDF
 * @returns {Promise<string[]>}
 */
export async function listUnreadText(bytes) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  const doc = await task.promise;
  const unread = new Set();
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const { items } = await (await doc.getPage(i)).getTextContent({ includeMarkedContent: true });
      const stack = [];
      for (const item of items) {
        if (item.type?.startsWith('beginMarkedContent')) stack.push(item.tag);
        else if (item.type === 'endMarkedContent') stack.pop();
        else if (stack.includes('Artifact') && /[\p{L}\p{N}]/u.test(item.str || '')) unread.add(item.str.trim());
      }
    }
  } finally {
    await task.destroy();
  }
  return [...unread];
}
