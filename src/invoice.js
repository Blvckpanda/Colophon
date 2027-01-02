/**
 * invoice.js — author Factur-X CII CrossIndustryInvoice XML from structured
 * invoice data.
 *
 * The invoice data can be JSON or HTML:
 *
 *   - JSON: an object with `invoice` (number, issueDate, currency, optional
 *     typeCode/dueDate/buyerReference), `seller`, `buyer`, `lines`, and optional
 *     `totals` / `taxes` assertions that are checked against the computed
 *     values. `conformance` (or `level`) selects `EN 16931` (default) or
 *     `MINIMUM`.
 *   - HTML: an element carrying `data-invoice` with metadata and totals as
 *     `data-*` attributes, seller/buyer elements (or root `data-seller-*` /
 *     `data-buyer-*` attributes), and a `<table data-invoice-lines>` whose
 *     header cells carry `data-field` or recognizable column names. Line rows
 *     may also come from `[data-invoice-line]` elements with data attributes.
 *
 * Validation is strict and happens before any XML is produced: seller, buyer,
 * line, tax and total fields are required or coerced with clear errors, line
 * totals and VAT groups are computed with deterministic cent rounding, and
 * supplied line totals, taxes or totals must agree with the arithmetic.
 *
 * The generated XML targets the Factur-X 1.0 MINIMUM and EN 16931 profiles and
 * can be passed directly to the existing einvoice profile via `einvoiceXml`
 * (or the convert `invoiceData` option). The conformance level is inferred from
 * the generated GuidelineSpecifiedDocumentContextParameter by the einvoice
 * profile and recorded in the result and receipt.
 */
import fs from 'node:fs';
import path from 'node:path';

export const FACTURX_MINIMUM_GUIDELINE = 'urn:factur-x.eu:1p0:minimum';
export const FACTURX_EN16931_GUIDELINE = 'urn:cen.eu:en16931:2017';
export const INVOICE_AUTHORING_LEVELS = Object.freeze(['MINIMUM', 'EN 16931']);
export const MAX_INVOICE_SOURCE_BYTES = 16 * 1024 * 1024;

const VAT_CATEGORIES = new Set(['S', 'Z', 'E', 'AE', 'K', 'G', 'O', 'L', 'M']);
const EXEMPT_CATEGORIES = new Set(['E', 'AE', 'K', 'G', 'O']);
// Standard VATEX codes for the categories that have exactly one. `E` covers
// many different exemptions, so its reason has to come from the author.
const DEFAULT_EXEMPTIONS = Object.freeze({
  AE: { code: 'VATEX-EU-AE', reason: 'Reverse charge' },
  K: { code: 'VATEX-EU-IC', reason: 'Intra-Community supply' },
  G: { code: 'VATEX-EU-G', reason: 'Export outside the EU' },
  O: { code: 'VATEX-EU-O', reason: 'Not subject to VAT' },
});
const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(obj, key) {
  return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
}

function pick(obj, keys) {
  if (!isObject(obj)) return undefined;
  for (const key of keys) {
    if (!hasOwn(obj, key)) continue;
    const value = obj[key];
    if (value === undefined || value === null) continue;
    if (typeof value === 'string' && value.trim() === '') continue;
    return value;
  }
  return undefined;
}

function cleanXmlText(value) {
  return String(value == null ? '' : value).replace(
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g,
    ''
  );
}

function xmlEscape(value) {
  return cleanXmlText(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function roundTo(value, decimals) {
  const factor = 10 ** decimals;
  const rounded = Math.round((value + Number.EPSILON) * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function formatDecimal(value, maxDecimals = 4) {
  const text = roundTo(Number(value), maxDecimals)
    .toFixed(maxDecimals)
    .replace(/0+$/, '')
    .replace(/\.$/, '');
  return text === '' || text === '-0' ? '0' : text;
}

function formatPrice(value) {
  const fixed = roundTo(Number(value), 4).toFixed(4).replace(/0+$/, '');
  const [whole, fracRaw = ''] = fixed.split('.');
  const frac = fracRaw.length === 0 ? '00' : fracRaw.length === 1 ? `${fracRaw}0` : fracRaw;
  return `${whole}.${frac}`;
}

function formatCents(cents) {
  return (cents / 100).toFixed(2);
}

function toCentsNumber(value) {
  return Math.round(Number(value) * 100 + 1e-9);
}

function centsFromValue(value, field) {
  const n = numberValue(value, field);
  if (n < 0) throw new Error(`${field} must not be negative (got ${JSON.stringify(value)})`);
  if (n > 1e12) throw new Error(`${field} is too large (got ${JSON.stringify(value)})`);
  return toCentsNumber(n);
}

function optionalText(value, field) {
  if (value == null) return null;
  if (typeof value === 'string') {
    const text = value.trim();
    return text ? text : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  throw new Error(`${field} must be a string (got ${typeof value})`);
}

function requiredText(value, field) {
  const text = optionalText(value, field);
  if (!text) throw new Error(`${field} is required`);
  return text;
}

function numberValue(value, field) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const text = value.trim();
    if (text && /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)) {
      const n = Number(text);
      if (Number.isFinite(n)) return n;
    }
  }
  if (value == null) throw new Error(`${field} is required`);
  throw new Error(`${field} must be a finite number (got ${JSON.stringify(value)})`);
}

function normalizeDate(value, field) {
  if (value == null) throw new Error(`${field} is required`);
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new Error(`${field} must be a valid date in YYYY-MM-DD or YYYYMMDD format (got ${JSON.stringify(value)})`);
  }
  const raw = String(value).trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw) || /^(\d{4})(\d{2})(\d{2})$/.exec(raw);
  if (!match) {
    throw new Error(`${field} must be a valid date in YYYY-MM-DD or YYYYMMDD format (got ${JSON.stringify(value)})`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    year < 1000 ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new Error(`${field} must be a valid date in YYYY-MM-DD or YYYYMMDD format (got ${JSON.stringify(value)})`);
  }
  return `${match[1]}-${match[2]}-${match[3]}`;
}

function dateToXml(isoDate) {
  return String(isoDate).replace(/-/g, '');
}

function normalizeAuthoringLevel(value) {
  if (value == null) return null;
  const raw = String(value).trim().toLowerCase().replace(/[\s_-]+/g, ' ').trim();
  if (raw === 'minimum') return 'MINIMUM';
  if (raw === 'en 16931' || raw === 'en16931') return 'EN 16931';
  throw new Error(
    `conformance must be MINIMUM or EN 16931 for generated Factur-X XML (got ${JSON.stringify(value)})`
  );
}

/* --------------------------------------------------------------- JSON input */

/**
 * Parse a JSON invoice data string. Pure; throws with a clear error on malformed
 * JSON, non-object data, or oversized input.
 * @param {string} text
 * @returns {object}
 */
export function parseInvoiceJson(text) {
  if (typeof text !== 'string') throw new Error('invoice JSON data must be a string');
  if (Buffer.byteLength(text, 'utf8') > MAX_INVOICE_SOURCE_BYTES) {
    throw new Error(`invoice JSON data exceeds ${MAX_INVOICE_SOURCE_BYTES} bytes`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (e) {
    throw new Error(`malformed JSON invoice data: ${e && e.message ? e.message : e}`);
  }
  if (!isObject(parsed)) throw new Error('invoice JSON data must be an object');
  return parsed;
}

/* --------------------------------------------------------------- HTML input */

function decodeHtmlEntities(text) {
  const named = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: '\u00a0',
    euro: '\u20ac',
    pound: '\u00a3',
    yen: '\u00a5',
    copy: '\u00a9',
    reg: '\u00ae',
    trade: '\u2122',
    ndash: '\u2013',
    mdash: '\u2014',
  };
  return String(text).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (match, entity) => {
    if (entity[0] === '#') {
      const hex = entity[1].toLowerCase() === 'x';
      const code = parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return match;
    }
    const value = named[entity.toLowerCase()];
    return value !== undefined ? value : match;
  });
}

function parseHtmlAttrs(raw) {
  const attrs = {};
  const re = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = re.exec(raw))) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    if (!hasOwn(attrs, name)) attrs[name] = decodeHtmlEntities(value);
  }
  return attrs;
}

/** Minimal deterministic HTML tokenizer/tree builder for invoice data. */
function parseHtmlDocument(html) {
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const appendText = (text) => {
    if (!text) return;
    stack[stack.length - 1].children.push(decodeHtmlEntities(text));
  };
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      appendText(html.slice(i));
      break;
    }
    if (lt > i) appendText(html.slice(i, lt));
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      if (end === -1) break;
      i = end + 3;
      continue;
    }
    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const end = html.indexOf('>', lt + 2);
      if (end === -1) break;
      i = end + 1;
      continue;
    }
    if (html[lt + 1] === '/') {
      const end = html.indexOf('>', lt + 2);
      if (end === -1) break;
      const nameMatch = /^\/\s*([A-Za-z][\w:-]*)/.exec(html.slice(lt + 1, end));
      if (nameMatch) {
        const name = nameMatch[1].toLowerCase();
        for (let s = stack.length - 1; s >= 1; s--) {
          if (stack[s].tag === name) {
            stack.length = s;
            break;
          }
        }
      }
      i = end + 1;
      continue;
    }
    if (!/[A-Za-z]/.test(html[lt + 1] || '')) {
      appendText('<');
      i = lt + 1;
      continue;
    }
    let j = lt + 1;
    let quote = null;
    while (j < html.length) {
      const ch = html[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      j++;
    }
    if (j >= html.length) {
      appendText(html.slice(lt));
      break;
    }
    const rawTag = html.slice(lt + 1, j);
    const selfClosing = /\/\s*$/.test(rawTag);
    const cleanRaw = selfClosing ? rawTag.replace(/\/\s*$/, '') : rawTag;
    const tagMatch = /^([A-Za-z][\w:-]*)/.exec(cleanRaw);
    if (!tagMatch) {
      appendText('<');
      i = lt + 1;
      continue;
    }
    const tag = tagMatch[1].toLowerCase();
    const attrs = parseHtmlAttrs(cleanRaw.slice(tagMatch[0].length));
    const node = { tag, attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    i = j + 1;
    if (tag === 'script' || tag === 'style') {
      const closeRe = new RegExp(`</\\s*${tag}\\s*>`, 'ig');
      closeRe.lastIndex = i;
      const close = closeRe.exec(html);
      i = close ? closeRe.lastIndex : html.length;
      continue;
    }
    if (!selfClosing && !VOID_TAGS.has(tag)) stack.push(node);
  }
  return root;
}

function elementChildren(node) {
  return (node && node.children ? node.children : []).filter((child) => typeof child !== 'string');
}

function descendants(node, predicate) {
  const out = [];
  const initial = elementChildren(node);
  const stack = [];
  for (let i = initial.length - 1; i >= 0; i--) stack.push(initial[i]);
  while (stack.length) {
    const current = stack.pop();
    if (predicate(current)) out.push(current);
    const kids = elementChildren(current);
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
  }
  return out;
}

function textOf(node) {
  if (typeof node === 'string') return node;
  let out = '';
  for (const child of node.children || []) out += textOf(child);
  return out;
}

function trimmedText(node) {
  return textOf(node).replace(/\s+/g, ' ').trim();
}

function hasAttr(node, name) {
  return !!node && isObject(node.attrs) && hasOwn(node.attrs, name);
}

function attrValue(node, name) {
  if (!hasAttr(node, name)) return undefined;
  return String(node.attrs[name]).trim();
}

function attrAny(node, names) {
  for (const name of names) {
    const value = attrValue(node, name);
    if (value !== undefined && value !== '') return value;
  }
  return undefined;
}

function normalizeFieldKey(value) {
  return String(value == null ? '' : value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

const PARTY_FIELDS = {
  name: ['name', 'legal-name', 'company'],
  vatId: ['vat-id', 'vatid', 'vat', 'vat-number', 'vatnumber', 'vat-registration-id'],
  taxId: ['tax-id', 'taxid', 'tax-number', 'taxnumber', 'tax-registration-id'],
  legalId: ['legal-id', 'legalid', 'legal-organization-id', 'legal-organization', 'registration-number'],
  street: ['street', 'address', 'address-line-1', 'line1', 'street-address'],
  postcode: ['postcode', 'postal-code', 'postalcode', 'zip', 'zip-code'],
  city: ['city', 'town'],
  country: ['country', 'country-code', 'country-id', 'countryid'],
  email: ['email'],
};
const PARTY_FIELD_BY_KEY = new Map();
for (const [field, aliases] of Object.entries(PARTY_FIELDS)) {
  PARTY_FIELD_BY_KEY.set(normalizeFieldKey(field), field);
  for (const alias of aliases) PARTY_FIELD_BY_KEY.set(normalizeFieldKey(alias), field);
}

function partyFieldFromDataField(value) {
  return PARTY_FIELD_BY_KEY.get(normalizeFieldKey(value)) || null;
}

function findPartyElement(root, role) {
  const found = descendants(root, (el) => {
    if (hasAttr(el, `data-${role}`) || hasAttr(el, `data-${role}-party`)) return true;
    const party = attrValue(el, 'data-party');
    if (party && party.toLowerCase() === role) return true;
    const dataRole = attrValue(el, 'data-role');
    return !!(dataRole && dataRole.toLowerCase() === role);
  });
  return found[0] || null;
}

function readParty(root, role) {
  const el = findPartyElement(root, role);
  const party = {};
  for (const [field, aliases] of Object.entries(PARTY_FIELDS)) {
    let value;
    if (el) {
      for (const alias of aliases) {
        const v = attrValue(el, `data-${alias}`);
        if (v) {
          value = v;
          break;
        }
      }
      if (!value) {
        const child = descendants(
          el,
          (node) =>
            (hasAttr(node, 'data-field') || hasAttr(node, 'data-invoice-field')) &&
            partyFieldFromDataField(
              hasAttr(node, 'data-field') ? attrValue(node, 'data-field') : attrValue(node, 'data-invoice-field')
            ) === field
        )[0];
        if (child) value = trimmedText(child) || undefined;
      }
    }
    if (!value) {
      for (const alias of aliases) {
        const v = attrValue(root, `data-${role}-${alias}`);
        if (v) {
          value = v;
          break;
        }
      }
    }
    if (value) party[field] = value;
  }
  return party;
}

const LINE_FIELDS = {
  id: ['id', 'lineid', 'line', 'linenumber', 'no', 'number'],
  description: ['description', 'item', 'product', 'name', 'designation', 'article', 'service', 'details'],
  quantity: ['quantity', 'qty', 'units', 'count', 'amountofunits'],
  unit: ['unit', 'unitcode', 'uom', 'uomcode'],
  unitPrice: ['unitprice', 'price', 'netprice', 'rate', 'unitnetprice', 'priceperunit', 'netunitprice'],
  vatRate: ['vatrate', 'vat', 'taxrate', 'tax', 'vatpercent', 'taxpercent', 'rateofvat', 'vatpercentage'],
  vatCategory: ['vatcategory', 'taxcategory', 'category', 'vatcode', 'taxcode', 'vatcategorycode'],
  lineTotal: ['linetotal', 'total', 'lineamount', 'netamount', 'linenetamount', 'amount', 'linetotalamount'],
};
const LINE_FIELD_BY_KEY = new Map();
for (const [field, aliases] of Object.entries(LINE_FIELDS)) {
  LINE_FIELD_BY_KEY.set(normalizeFieldKey(field), field);
  for (const alias of aliases) LINE_FIELD_BY_KEY.set(normalizeFieldKey(alias), field);
}
const LINE_FIELD_ENTRIES = [...LINE_FIELD_BY_KEY.entries()].sort((a, b) => b[0].length - a[0].length);

function lineFieldFromKey(value) {
  const key = normalizeFieldKey(value);
  const exact = LINE_FIELD_BY_KEY.get(key);
  if (exact) return exact;
  // Allow common header suffixes such as "(EUR)", "(%)" or "(units)".
  for (const [alias, field] of LINE_FIELD_ENTRIES) {
    if (alias.length >= 3 && key.startsWith(alias)) return field;
  }
  return null;
}

function collectTableRows(table) {
  const rows = [];
  const visit = (node) => {
    for (const child of elementChildren(node)) {
      if (child.tag === 'tr') {
        rows.push(child);
        continue;
      }
      if (child.tag === 'table' || child.tag === 'tfoot') continue;
      visit(child);
    }
  };
  visit(table);
  return rows;
}

function rowCells(row) {
  return elementChildren(row).filter((cell) => cell.tag === 'td' || cell.tag === 'th');
}

function findLineTable(root) {
  const tables = descendants(root, (el) => {
    if (el.tag !== 'table') return false;
    if (hasAttr(el, 'data-invoice-lines') || hasAttr(el, 'data-lines')) return true;
    const role = attrValue(el, 'data-role');
    if (role && role.toLowerCase() === 'lines') return true;
    const kind = attrValue(el, 'data-invoice-table');
    return !!(kind && kind.toLowerCase() === 'lines');
  });
  return tables[0] || null;
}

function parseLinesTable(table) {
  const rows = collectTableRows(table);
  if (!rows.length) throw new Error('HTML invoice line table has no rows');
  let headerIndex = rows.findIndex((row) => rowCells(row).some((cell) => cell.tag === 'th'));
  if (headerIndex < 0) {
    headerIndex = rows.findIndex((row) => rowCells(row).some((cell) => hasAttr(cell, 'data-field')));
  }
  if (headerIndex < 0) headerIndex = 0;
  const headerCells = rowCells(rows[headerIndex]);
  if (!headerCells.length) throw new Error('HTML invoice line table header row is empty');
  const columns = headerCells.map((cell) => {
    const explicit = attrAny(cell, ['data-field', 'data-column', 'data-invoice-field']);
    if (explicit) {
      const field = lineFieldFromKey(explicit);
      if (!field) {
        throw new Error(`HTML invoice line table has unknown data-field ${JSON.stringify(explicit)}`);
      }
      return field;
    }
    return lineFieldFromKey(trimmedText(cell));
  });
  const seenColumns = new Set();
  for (const field of columns) {
    if (!field) continue;
    if (seenColumns.has(field)) {
      throw new Error(`HTML invoice line table repeats column ${JSON.stringify(field)}`);
    }
    seenColumns.add(field);
  }
  const required = ['description', 'quantity', 'unitPrice', 'vatRate'];
  const missing = required.filter((field) => !seenColumns.has(field));
  if (missing.length) {
    throw new Error(`HTML invoice line table is missing required column(s): ${missing.join(', ')}`);
  }
  const lines = [];
  for (let r = headerIndex + 1; r < rows.length; r++) {
    const cells = rowCells(rows[r]);
    if (!cells.length) continue;
    const texts = cells.map((cell) => trimmedText(cell));
    if (texts.every((text) => text === '')) continue;
    if (cells.length !== columns.length) {
      throw new Error(
        `HTML invoice line table row ${r - headerIndex} has ${cells.length} cell(s), expected ${columns.length}`
      );
    }
    const line = {};
    for (let c = 0; c < cells.length; c++) {
      const columnField = columns[c];
      if (!columnField) continue;
      const explicit = attrAny(cells[c], ['data-field', 'data-invoice-field']);
      const cellField = explicit ? lineFieldFromKey(explicit) : columnField;
      if (explicit && !cellField) {
        throw new Error(`HTML invoice line table cell has unknown data-field ${JSON.stringify(explicit)}`);
      }
      const field = cellField || columnField;
      const text = texts[c];
      if (text === '' && field === 'lineTotal') continue;
      line[field] = text;
    }
    lines.push(line);
  }
  if (!lines.length) throw new Error('HTML invoice line table has no data rows');
  return lines;
}

function readElementField(el, attrNames, field) {
  for (const name of attrNames) {
    const value = attrValue(el, name);
    if (value) return value;
  }
  const child = descendants(el, (node) => {
    if (!hasAttr(node, 'data-field') && !hasAttr(node, 'data-invoice-field')) return false;
    const key = hasAttr(node, 'data-field')
      ? attrValue(node, 'data-field')
      : attrValue(node, 'data-invoice-field');
    return lineFieldFromKey(key) === field;
  })[0];
  return child ? trimmedText(child) || undefined : undefined;
}

function parseLineElements(root) {
  const elements = descendants(
    root,
    (el) => hasAttr(el, 'data-invoice-line') || hasAttr(el, 'data-line')
  );
  if (!elements.length) return null;
  return elements.map((el) => {
    const line = {};
    const read = (field, names) => {
      const value = readElementField(el, names, field);
      if (value !== undefined && value !== '') line[field] = value;
    };
    read('id', ['data-id', 'data-line-id', 'data-line']);
    read('description', ['data-description', 'data-name', 'data-item', 'data-product']);
    read('quantity', ['data-quantity', 'data-qty', 'data-count']);
    read('unit', ['data-unit', 'data-unit-code', 'data-uom']);
    read('unitPrice', ['data-unit-price', 'data-price', 'data-net-price']);
    read('vatRate', ['data-vat-rate', 'data-tax-rate', 'data-vat']);
    read('vatCategory', ['data-vat-category', 'data-tax-category']);
    read('exemptionReason', ['data-exemption-reason']);
    read('exemptionReasonCode', ['data-exemption-code', 'data-exemption-reason-code']);
    read('lineTotal', ['data-line-total', 'data-line-total-amount', 'data-total']);
    return line;
  });
}

/**
 * Parse HTML invoice data from data attributes and tables. Pure; throws clear
 * errors when the document has no `data-invoice` root or no line source.
 * @param {string} html
 * @returns {object}
 */
export function parseInvoiceHtml(html) {
  if (typeof html !== 'string') throw new Error('HTML invoice data must be a string');
  if (Buffer.byteLength(html, 'utf8') > MAX_INVOICE_SOURCE_BYTES) {
    throw new Error(`HTML invoice data exceeds ${MAX_INVOICE_SOURCE_BYTES} bytes`);
  }
  const doc = parseHtmlDocument(html);
  const root = descendants(doc, (el) => hasAttr(el, 'data-invoice') || hasAttr(el, 'data-invoice-root'))[0];
  if (!root) {
    throw new Error('HTML invoice data: no element with a data-invoice attribute was found');
  }

  const data = { invoice: {} };
  const markerValue = attrValue(root, 'data-invoice');
  const isMarkerValue = !markerValue || ['true', '1', 'root', 'invoice'].includes(markerValue.toLowerCase());
  const number =
    attrAny(root, ['data-number', 'data-invoice-number', 'data-invoice-id', 'data-id']) ??
    (isMarkerValue ? undefined : markerValue);
  if (number !== undefined) data.invoice.number = number;

  const issueDate = attrAny(root, ['data-issue-date', 'data-invoice-date', 'data-date']);
  if (issueDate !== undefined) data.invoice.issueDate = issueDate;
  const currency = attrAny(root, ['data-currency', 'data-currency-code']);
  if (currency !== undefined) data.invoice.currency = currency;
  const typeCode = attrAny(root, ['data-type-code', 'data-type']);
  if (typeCode !== undefined) data.invoice.typeCode = typeCode;
  const dueDate = attrAny(root, ['data-due-date', 'data-payment-due-date']);
  if (dueDate !== undefined) data.invoice.dueDate = dueDate;
  const buyerReference = attrAny(root, ['data-buyer-reference', 'data-buyer-ref', 'data-reference']);
  if (buyerReference !== undefined) data.invoice.buyerReference = buyerReference;

  const deliveryDate = attrAny(root, ['data-delivery-date', 'data-supply-date']);
  if (deliveryDate !== undefined) data.invoice.deliveryDate = deliveryDate;
  const deliveryCountry = attrAny(root, ['data-delivery-country']);
  if (deliveryCountry !== undefined) data.invoice.deliveryCountry = deliveryCountry;

  const conformance = attrAny(root, ['data-conformance', 'data-level', 'data-profile']);
  if (conformance !== undefined) data.conformance = conformance;

  data.seller = readParty(root, 'seller');
  data.buyer = readParty(root, 'buyer');

  const table = findLineTable(root);
  let lines = table ? parseLinesTable(table) : parseLineElements(root);
  if (!lines) {
    throw new Error(
      'HTML invoice data: a table carrying data-invoice-lines (or [data-invoice-line] elements) is required'
    );
  }
  if (!lines.length) throw new Error('HTML invoice data: line table has no data rows');
  data.lines = lines;

  const totals = {};
  for (const [field, aliases] of [
    ['net', ['data-total-net', 'data-subtotal', 'data-net-total', 'data-line-total']],
    ['tax', ['data-total-tax', 'data-tax-total', 'data-vat-total', 'data-total-vat']],
    ['gross', ['data-total-gross', 'data-grand-total', 'data-total']],
    ['due', ['data-total-due', 'data-due-payable', 'data-amount-due']],
  ]) {
    const value = attrAny(root, aliases);
    if (value !== undefined) totals[field] = value;
  }
  if (Object.keys(totals).length) data.totals = totals;

  return data;
}

/**
 * Parse invoice data from a string, auto-detecting JSON (an object) or HTML
 * (a tag). `options.format` can force `json` or `html`.
 * @param {string} text
 * @param {object} [options]
 * @returns {object}
 */
export function parseInvoiceSource(text, options = {}) {
  if (typeof text !== 'string') throw new Error('invoice data source must be a string');
  const format = options && options.format != null ? String(options.format).toLowerCase().replace(/^\./, '') : null;
  if (format) {
    if (format === 'json') return parseInvoiceJson(text);
    if (format === 'html' || format === 'htm') return parseInvoiceHtml(text);
    throw new Error(`unsupported invoice data format ${JSON.stringify(options.format)} (use json or html)`);
  }
  const trimmed = text.replace(/^\uFEFF/, '').trimStart();
  if (trimmed.startsWith('{')) return parseInvoiceJson(text);
  if (trimmed.startsWith('<')) return parseInvoiceHtml(text);
  throw new Error('invoice data must be a JSON object or HTML document (could not detect the format)');
}

/* --------------------------------------------------------------- validation */

function normalizeParty(raw, role, { requireTax }) {
  if (raw == null) throw new Error(`${role} is required`);
  if (!isObject(raw)) throw new Error(`${role} must be an object`);
  const address = isObject(raw.address) ? raw.address : {};
  const name = requiredText(pick(raw, ['name', 'legalName', 'company']), `${role}.name`);
  const countryRaw =
    pick(raw, ['country', 'countryCode', 'countryId']) ??
    pick(address, ['country', 'countryCode', 'countryId']);
  if (countryRaw == null) throw new Error(`${role}.country is required`);
  const country = String(countryRaw).trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) {
    throw new Error(`${role}.country must be a 2-letter country code (got ${JSON.stringify(countryRaw)})`);
  }
  const vatId = optionalText(pick(raw, ['vatId', 'vat', 'vatNumber', 'vatRegistrationId']), `${role}.vatId`);
  const taxId = optionalText(pick(raw, ['taxId', 'taxNumber', 'taxRegistrationId']), `${role}.taxId`);
  // A legal registration alone is only enough for category O; that is checked
  // once the categories are known.
  const legal = pick(raw, ['legalId', 'legalOrganization', 'legalOrganizationId', 'registrationNumber']);
  if (requireTax && !vatId && !taxId && !legal) {
    throw new Error(`${role}.vatId or ${role}.taxId is required`);
  }
  const party = { name, country };
  if (vatId) party.vatId = vatId;
  if (taxId) party.taxId = taxId;
  const pickWithAddress = (keys) => pick(raw, keys) ?? pick(address, keys);
  const optional = [
    ['legalId', ['legalId', 'legalOrganization', 'legalOrganizationId', 'registrationNumber']],
    ['street', ['street', 'addressLine1', 'line1', 'streetAddress']],
    ['postcode', ['postcode', 'postalCode', 'zip', 'zipCode']],
    ['city', ['city', 'town']],
    ['email', ['email']],
  ];
  for (const [field, aliases] of optional) {
    let rawValue = pickWithAddress(aliases);
    if (field === 'street' && rawValue == null && typeof raw.address === 'string') {
      rawValue = raw.address;
    }
    const value = optionalText(rawValue, `${role}.${field}`);
    if (value) party[field] = value;
  }
  return party;
}

function readExemption(raw, pathName) {
  const reason = optionalText(
    pick(raw, ['exemptionReason', 'vatExemptionReason']),
    `${pathName}.exemptionReason`
  );
  const code = optionalText(
    pick(raw, ['exemptionReasonCode', 'vatExemptionReasonCode', 'exemptionCode']),
    `${pathName}.exemptionReasonCode`
  );
  return { reason, code: code ? code.toUpperCase() : undefined };
}

// EN 16931 business rules that depend on which VAT categories are present.
// Checked here so the author hears about it before any XML exists.
function applyCategoryRules(groups, { invoice, seller, buyer, delivery }) {
  const has = (category) => groups.some((group) => group.category === category);
  for (const group of groups) {
    if (!EXEMPT_CATEGORIES.has(group.category)) {
      if (group.reason || group.code) {
        throw new Error(`VAT category ${group.category} must not carry an exemption reason`);
      }
      continue;
    }
    if (!group.reason && !group.code) {
      const standard = DEFAULT_EXEMPTIONS[group.category];
      if (!standard) {
        throw new Error('VAT category E needs exemptionReason or exemptionReasonCode on a line or taxes entry');
      }
      group.reason = standard.reason;
      group.code = standard.code;
    }
  }
  if (!has('O') && !seller.vatId && !seller.taxId) {
    throw new Error('seller.vatId or seller.taxId is required when VAT is charged or exempted');
  }
  if (has('O')) {
    if (groups.length > 1) throw new Error('VAT category O cannot be mixed with other VAT categories');
    if (seller.vatId || buyer.vatId) {
      throw new Error('a VAT category O invoice must not carry seller.vatId or buyer.vatId');
    }
  }
  for (const category of ['AE', 'K']) {
    if (has(category) && (!seller.vatId || !buyer.vatId)) {
      throw new Error(`VAT category ${category} needs both seller.vatId and buyer.vatId`);
    }
  }
  if (has('G') && !seller.vatId) throw new Error('VAT category G needs seller.vatId');
  if (has('K')) {
    if (!invoice.deliveryDate) throw new Error('VAT category K needs invoice.deliveryDate');
    invoice.deliveryCountry = delivery || buyer.country;
  }
}

function normalizeLine(raw, index) {
  const pathName = `lines[${index}]`;
  if (!isObject(raw)) throw new Error(`${pathName} must be an object`);
  const description = requiredText(
    pick(raw, ['description', 'name', 'product', 'item', 'title']),
    `${pathName}.description`
  );
  const quantityRaw = pick(raw, ['quantity', 'qty', 'count']);
  if (quantityRaw == null) throw new Error(`${pathName}.quantity is required`);
  const quantity = roundTo(numberValue(quantityRaw, `${pathName}.quantity`), 4);
  if (!(quantity > 0)) {
    throw new Error(`${pathName}.quantity must be a positive number (got ${JSON.stringify(quantityRaw)})`);
  }
  const unitRaw =
    optionalText(pick(raw, ['unit', 'unitCode', 'uom']), `${pathName}.unit`) ?? 'C62';
  const unit = unitRaw.toUpperCase();
  if (!/^[A-Z0-9]{1,5}$/.test(unit)) {
    throw new Error(`${pathName}.unit must be a short unit code (got ${JSON.stringify(unitRaw)})`);
  }
  const priceRaw = pick(raw, ['unitPrice', 'price', 'netPrice', 'unitPriceAmount']);
  if (priceRaw == null) throw new Error(`${pathName}.unitPrice is required`);
  const unitPrice = roundTo(numberValue(priceRaw, `${pathName}.unitPrice`), 4);
  if (unitPrice < 0) {
    throw new Error(`${pathName}.unitPrice must not be negative (got ${JSON.stringify(priceRaw)})`);
  }
  const rateRaw = pick(raw, ['vatRate', 'taxRate', 'vat']);
  if (rateRaw == null) throw new Error(`${pathName}.vatRate is required`);
  const vatRate = roundTo(numberValue(rateRaw, `${pathName}.vatRate`), 4);
  if (vatRate < 0 || vatRate > 100) {
    throw new Error(`${pathName}.vatRate must be a number from 0 to 100 (got ${JSON.stringify(rateRaw)})`);
  }
  const categoryRaw = pick(raw, ['vatCategory', 'taxCategory', 'vatCategoryCode']);
  const categoryText = optionalText(categoryRaw, `${pathName}.vatCategory`);
  const vatCategory = categoryText ? categoryText.toUpperCase() : vatRate > 0 ? 'S' : 'Z';
  if (!VAT_CATEGORIES.has(vatCategory)) {
    throw new Error(
      `${pathName}.vatCategory must be a VAT category code (${[...VAT_CATEGORIES].join(', ')}) (got ${JSON.stringify(categoryRaw)})`
    );
  }
  if ((vatCategory === 'Z' || EXEMPT_CATEGORIES.has(vatCategory)) && vatRate !== 0) {
    throw new Error(`${pathName}.vatRate must be 0 for VAT category ${vatCategory} (got ${vatRate})`);
  }
  const lineNetCents = toCentsNumber(quantity * unitPrice);
  if (lineNetCents > 1e14) throw new Error(`${pathName}.lineTotal is too large`);
  const providedLineTotal = pick(raw, [
    'lineTotal',
    'lineTotalAmount',
    'netAmount',
    'lineNetAmount',
    'amount',
  ]);
  if (providedLineTotal != null) {
    const provided = centsFromValue(providedLineTotal, `${pathName}.lineTotal`);
    if (provided !== lineNetCents) {
      throw new Error(
        `${pathName}.lineTotal does not match quantity * unitPrice (${formatCents(lineNetCents)}), got ${formatCents(provided)}`
      );
    }
  }
  const id =
    optionalText(pick(raw, ['id', 'lineId', 'line']), `${pathName}.id`) ?? String(index + 1);
  const exemption = readExemption(raw, pathName);
  return {
    exemption,
    line: {
      id,
      description,
      quantity,
      unit,
      unitPrice,
      vatCategory,
      vatRate,
      lineTotal: lineNetCents / 100,
    },
    cents: lineNetCents,
  };
}

function mergeExemption(group, exemption) {
  for (const key of ['reason', 'code']) {
    const value = exemption[key];
    if (!value) continue;
    if (group[key] && group[key] !== value) {
      throw new Error(`VAT category ${group.category} has two different exemption ${key}s`);
    }
    group[key] = value;
  }
}

function validateProvidedTaxes(rawTaxes, computed) {
  if (!Array.isArray(rawTaxes)) throw new Error('taxes must be an array');
  const provided = rawTaxes.map((entry, index) => {
    const field = `taxes[${index}]`;
    if (!isObject(entry)) throw new Error(`${field} must be an object`);
    const categoryRaw = pick(entry, ['category', 'vatCategory', 'taxCategory', 'code']);
    if (categoryRaw == null) throw new Error(`${field}.category is required`);
    const category = String(categoryRaw).trim().toUpperCase();
    if (!VAT_CATEGORIES.has(category)) {
      throw new Error(
        `${field}.category must be a VAT category code (${[...VAT_CATEGORIES].join(', ')}) (got ${JSON.stringify(categoryRaw)})`
      );
    }
    const rateRaw = pick(entry, ['rate', 'vatRate', 'taxRate']);
    if (rateRaw == null) throw new Error(`${field}.rate is required`);
    const rate = roundTo(numberValue(rateRaw, `${field}.rate`), 4);
    if (rate < 0 || rate > 100) {
      throw new Error(`${field}.rate must be a number from 0 to 100 (got ${JSON.stringify(rateRaw)})`);
    }
    if ((category === 'Z' || EXEMPT_CATEGORIES.has(category)) && rate !== 0) {
      throw new Error(`${field}.rate must be 0 for VAT category ${category} (got ${rate})`);
    }
    const basisRaw = pick(entry, ['basis', 'taxableAmount', 'basisAmount', 'net']);
    if (basisRaw == null) throw new Error(`${field}.basis is required`);
    const basisCents = centsFromValue(basisRaw, `${field}.basis`);
    const amountRaw = pick(entry, ['amount', 'taxAmount', 'vatAmount']);
    if (amountRaw == null) throw new Error(`${field}.amount is required`);
    const amountCents = centsFromValue(amountRaw, `${field}.amount`);
    return { category, rate, basisCents, amountCents, index, exemption: readExemption(entry, field) };
  });
  const seen = new Set();
  for (const item of provided) {
    const key = `${item.category}|${item.rate.toFixed(4)}`;
    if (seen.has(key)) {
      throw new Error(
        `taxes[${item.index}] duplicates category ${item.category} at ${formatDecimal(item.rate, 4)}%`
      );
    }
    seen.add(key);
    const match = computed.find(
      (group) => group.category === item.category && Math.abs(group.rate - item.rate) < 1e-9
    );
    if (match) mergeExemption(match, item.exemption);
    if (!match) {
      throw new Error(
        `taxes[${item.index}] (category ${item.category} at ${formatDecimal(item.rate, 4)}%) does not match any computed VAT group`
      );
    }
    if (match.basisCents !== item.basisCents) {
      throw new Error(
        `taxes[${item.index}].basis does not match computed ${formatCents(match.basisCents)} (got ${formatCents(item.basisCents)})`
      );
    }
    if (match.amountCents !== item.amountCents) {
      throw new Error(
        `taxes[${item.index}].amount does not match computed ${formatCents(match.amountCents)} (got ${formatCents(item.amountCents)})`
      );
    }
  }
  for (const group of computed) {
    const found = provided.some(
      (item) => item.category === group.category && Math.abs(group.rate - item.rate) < 1e-9
    );
    if (!found) {
      throw new Error(
        `taxes is missing computed VAT group category ${group.category} at ${formatDecimal(group.rate, 4)}%`
      );
    }
  }
}

function validateProvidedTotals(rawTotals, computed) {
  if (!isObject(rawTotals)) throw new Error('totals must be an object');
  const fields = [
    ['net', ['net', 'subtotal', 'lineTotal', 'lineTotalAmount', 'taxBasis', 'taxBasisTotal', 'taxBasisTotalAmount'], computed.netCents],
    ['tax', ['tax', 'taxTotal', 'taxTotalAmount', 'taxAmount'], computed.taxCents],
    ['gross', ['gross', 'grandTotal', 'grandTotalAmount', 'total', 'totalAmount'], computed.grossCents],
    ['due', ['due', 'duePayable', 'duePayableAmount', 'amountDue'], computed.dueCents],
  ];
  for (const [name, aliases, expected] of fields) {
    const value = pick(rawTotals, aliases);
    if (value == null) continue;
    const cents = centsFromValue(value, `totals.${name}`);
    if (cents !== expected) {
      throw new Error(
        `totals.${name} does not match computed ${formatCents(expected)} (got ${formatCents(cents)})`
      );
    }
  }
}

/**
 * Validate and normalize invoice data. Accepts an object, a JSON string, or an
 * HTML string. Computes line totals, VAT groups and header totals, and checks
 * supplied `lineTotal`, `taxes` and `totals` values against them. Pure.
 * @param {object|string} input
 * @param {object} [options] { conformance?: 'MINIMUM' | 'EN 16931', format?: 'json' | 'html' }
 * @returns {object} normalized invoice data with computed totals/taxes and guideline
 */
export function normalizeInvoiceData(input, options = {}) {
  let raw = input;
  if (typeof raw === 'string') raw = parseInvoiceSource(raw, options);
  if (!isObject(raw)) throw new Error('invoice data must be an object, JSON string, or HTML string');

  const invoiceNode = isObject(raw.invoice) ? raw.invoice : {};
  const metaPick = (keys) => {
    const nested = pick(invoiceNode, keys);
    return nested !== undefined ? nested : pick(raw, keys);
  };
  const conformanceRaw =
    options && options.conformance != null
      ? options.conformance
      : pick(raw, ['conformance', 'level', 'profile']) ??
        pick(invoiceNode, ['conformance', 'level', 'profile']) ??
        'EN 16931';
  const conformance = normalizeAuthoringLevel(conformanceRaw);
  const guideline =
    conformance === 'MINIMUM' ? FACTURX_MINIMUM_GUIDELINE : FACTURX_EN16931_GUIDELINE;

  const number = requiredText(
    metaPick(['number', 'invoiceNumber', 'invoiceNo', 'id']),
    'invoice.number'
  );
  const issueDateRaw = metaPick(['issueDate', 'date', 'invoiceDate']);
  if (issueDateRaw == null) throw new Error('invoice.issueDate is required');
  const issueDate = normalizeDate(issueDateRaw, 'invoice.issueDate');
  const currencyRaw = metaPick(['currency', 'currencyCode']);
  if (currencyRaw == null) throw new Error('invoice.currency is required');
  const currency = String(currencyRaw).trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new Error(`invoice.currency must be a 3-letter ISO currency code (got ${JSON.stringify(currencyRaw)})`);
  }
  const typeCodeRaw = metaPick(['typeCode', 'type', 'documentTypeCode']);
  const typeCode = typeCodeRaw == null ? '380' : String(typeCodeRaw).trim();
  if (!/^\d{3}$/.test(typeCode)) {
    throw new Error(`invoice.typeCode must be a 3-digit code (got ${JSON.stringify(typeCodeRaw)})`);
  }
  const dueDateRaw = metaPick(['dueDate', 'paymentDueDate']);
  let dueDate = null;
  if (dueDateRaw != null) {
    dueDate = normalizeDate(dueDateRaw, 'invoice.dueDate');
    if (dueDate < issueDate) {
      throw new Error(`invoice.dueDate must not be before invoice.issueDate (${dueDate} < ${issueDate})`);
    }
  }
  const buyerReference = optionalText(
    metaPick(['buyerReference', 'buyerRef', 'reference', 'poNumber']),
    'invoice.buyerReference'
  );

  const sellerRaw = pick(raw, ['seller', 'supplier']);
  if (sellerRaw == null) throw new Error('seller is required');
  const seller = normalizeParty(sellerRaw, 'seller', { requireTax: true });
  const buyerRaw = pick(raw, ['buyer', 'customer']);
  if (buyerRaw == null) throw new Error('buyer is required');
  const buyer = normalizeParty(buyerRaw, 'buyer', { requireTax: false });

  const linesRaw = pick(raw, ['lines', 'items', 'lineItems']);
  if (linesRaw == null) throw new Error('lines must be a non-empty array');
  if (!Array.isArray(linesRaw)) throw new Error('lines must be an array');
  if (!linesRaw.length) throw new Error('lines must contain at least one line');
  const normalized = linesRaw.map((line, index) => normalizeLine(line, index));
  const lines = normalized.map((entry) => entry.line);

  const groupMap = new Map();
  for (const entry of normalized) {
    const key = `${entry.line.vatCategory}|${entry.line.vatRate.toFixed(4)}`;
    let group = groupMap.get(key);
    if (!group) {
      group = { category: entry.line.vatCategory, rate: entry.line.vatRate, basisCents: 0 };
      groupMap.set(key, group);
    }
    group.basisCents += entry.cents;
    mergeExemption(group, entry.exemption);
  }
  const computedTaxes = [...groupMap.values()]
    .map((group) => ({
      category: group.category,
      rate: group.rate,
      basisCents: group.basisCents,
      amountCents: Math.round((group.basisCents * group.rate) / 100 + 1e-9),
      reason: group.reason,
      code: group.code,
    }))
    .sort((a, b) =>
      a.category < b.category ? -1 : a.category > b.category ? 1 : a.rate - b.rate
    );

  if (raw.taxes != null) validateProvidedTaxes(raw.taxes, computedTaxes);

  const deliveryDateRaw = metaPick(['deliveryDate', 'supplyDate']);
  const deliveryDate = deliveryDateRaw == null ? null : normalizeDate(deliveryDateRaw, 'invoice.deliveryDate');
  const deliveryCountry = optionalText(metaPick(['deliveryCountry']), 'invoice.deliveryCountry');
  if (deliveryCountry && !/^[A-Za-z]{2}$/.test(deliveryCountry)) {
    throw new Error(`invoice.deliveryCountry must be a 2-letter country code (got ${JSON.stringify(deliveryCountry)})`);
  }

  const netCents = normalized.reduce((sum, entry) => sum + entry.cents, 0);
  const taxCents = computedTaxes.reduce((sum, group) => sum + group.amountCents, 0);
  const grossCents = netCents + taxCents;
  const dueCents = grossCents;
  if (raw.totals != null) {
    validateProvidedTotals(raw.totals, { netCents, taxCents, grossCents, dueCents });
  }

  const invoice = { number, issueDate, typeCode, currency };
  if (dueDate) invoice.dueDate = dueDate;
  if (buyerReference) invoice.buyerReference = buyerReference;
  if (deliveryDate) invoice.deliveryDate = deliveryDate;
  if (deliveryCountry) invoice.deliveryCountry = deliveryCountry.toUpperCase();

  if (conformance === 'EN 16931') {
    if (!seller.vatId && !seller.legalId) {
      throw new Error(
        'seller.vatId or seller.legalId is required for EN 16931 (a tax number alone does not identify the seller; ' +
          'use legalId for a company registration number)'
      );
    }
    applyCategoryRules(computedTaxes, { invoice, seller, buyer, delivery: invoice.deliveryCountry });
  }

  return {
    conformance,
    guideline,
    invoice,
    seller,
    buyer,
    lines,
    taxes: computedTaxes.map((group) => ({
      category: group.category,
      rate: group.rate,
      basis: group.basisCents / 100,
      amount: group.amountCents / 100,
      ...(group.reason ? { exemptionReason: group.reason } : {}),
      ...(group.code ? { exemptionReasonCode: group.code } : {}),
    })),
    totals: {
      net: netCents / 100,
      tax: taxCents / 100,
      gross: grossCents / 100,
      due: dueCents / 100,
    },
  };
}

/**
 * Read an invoice data file (`.json`, `.html` or `.htm`), parse it and return
 * the validated normalized invoice data.
 * @param {string} filePath
 * @param {object} [options] { conformance?: 'MINIMUM' | 'EN 16931' }
 * @returns {object}
 */
export function loadInvoiceData(filePath, options = {}) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new Error('invoice data file path is required');
  }
  const abs = path.resolve(filePath);
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch {
    throw new Error(`invoice data file not found: ${filePath}`);
  }
  if (!stat.isFile()) throw new Error(`invoice data path is not a file: ${filePath}`);
  const ext = path.extname(abs).toLowerCase();
  let format;
  if (ext === '.json') format = 'json';
  else if (ext === '.html' || ext === '.htm') format = 'html';
  else {
    throw new Error(
      `unsupported invoice data file type ${ext || '(none)'} for ${filePath} (use .json, .html or .htm)`
    );
  }
  if (stat.size > MAX_INVOICE_SOURCE_BYTES) {
    throw new Error(`invoice data file exceeds ${MAX_INVOICE_SOURCE_BYTES} bytes: ${filePath}`);
  }
  let text;
  try {
    text = fs.readFileSync(abs, 'utf8');
  } catch (e) {
    throw new Error(`cannot read invoice data file ${filePath}: ${e && e.message ? e.message : e}`);
  }
  return normalizeInvoiceData(parseInvoiceSource(text, { format }), options);
}

/* ------------------------------------------------------------- XML output */

function emit(lines, depth, text) {
  lines.push(`${'  '.repeat(depth)}${text}`);
}

function emitParty(lines, depth, tag, party, { profile, role }) {
  emit(lines, depth, `<ram:${tag}>`);
  emit(lines, depth + 1, `<ram:Name>${xmlEscape(party.name)}</ram:Name>`);
  if (party.legalId) {
    emit(lines, depth + 1, '<ram:SpecifiedLegalOrganization>');
    emit(lines, depth + 2, `<ram:ID>${xmlEscape(party.legalId)}</ram:ID>`);
    emit(lines, depth + 1, '</ram:SpecifiedLegalOrganization>');
  }
  if (profile === 'EN 16931' || role === 'seller') {
    emit(lines, depth + 1, '<ram:PostalTradeAddress>');
    if (profile === 'EN 16931') {
      if (party.postcode) emit(lines, depth + 2, `<ram:PostcodeCode>${xmlEscape(party.postcode)}</ram:PostcodeCode>`);
      if (party.street) emit(lines, depth + 2, `<ram:LineOne>${xmlEscape(party.street)}</ram:LineOne>`);
      if (party.city) emit(lines, depth + 2, `<ram:CityName>${xmlEscape(party.city)}</ram:CityName>`);
    }
    emit(lines, depth + 2, `<ram:CountryID>${xmlEscape(party.country)}</ram:CountryID>`);
    emit(lines, depth + 1, '</ram:PostalTradeAddress>');
  }
  if (profile === 'EN 16931' && party.email) {
    emit(lines, depth + 1, '<ram:URIUniversalCommunication>');
    emit(lines, depth + 2, `<ram:URIID schemeID="EM">${xmlEscape(party.email)}</ram:URIID>`);
    emit(lines, depth + 1, '</ram:URIUniversalCommunication>');
  }
  const includeTax = role === 'seller' || profile === 'EN 16931';
  if (includeTax && party.vatId) {
    emit(lines, depth + 1, '<ram:SpecifiedTaxRegistration>');
    emit(lines, depth + 2, `<ram:ID schemeID="VA">${xmlEscape(party.vatId)}</ram:ID>`);
    emit(lines, depth + 1, '</ram:SpecifiedTaxRegistration>');
  }
  if (includeTax && party.taxId) {
    emit(lines, depth + 1, '<ram:SpecifiedTaxRegistration>');
    emit(lines, depth + 2, `<ram:ID schemeID="FC">${xmlEscape(party.taxId)}</ram:ID>`);
    emit(lines, depth + 1, '</ram:SpecifiedTaxRegistration>');
  }
  emit(lines, depth, `</ram:${tag}>`);
}

function emitInvoiceLine(lines, line, currency) {
  emit(lines, 2, '<ram:IncludedSupplyChainTradeLineItem>');
  emit(lines, 3, '<ram:AssociatedDocumentLineDocument>');
  emit(lines, 4, `<ram:LineID>${xmlEscape(line.id)}</ram:LineID>`);
  emit(lines, 3, '</ram:AssociatedDocumentLineDocument>');
  emit(lines, 3, '<ram:SpecifiedTradeProduct>');
  emit(lines, 4, `<ram:Name>${xmlEscape(line.description)}</ram:Name>`);
  emit(lines, 3, '</ram:SpecifiedTradeProduct>');
  emit(lines, 3, '<ram:SpecifiedLineTradeAgreement>');
  emit(lines, 4, '<ram:NetPriceProductTradePrice>');
  emit(
    lines,
    5,
    `<ram:ChargeAmount>${formatPrice(line.unitPrice)}</ram:ChargeAmount>`
  );
  emit(lines, 4, '</ram:NetPriceProductTradePrice>');
  emit(lines, 3, '</ram:SpecifiedLineTradeAgreement>');
  emit(lines, 3, '<ram:SpecifiedLineTradeDelivery>');
  emit(
    lines,
    4,
    `<ram:BilledQuantity unitCode="${xmlEscape(line.unit)}">${formatDecimal(line.quantity, 4)}</ram:BilledQuantity>`
  );
  emit(lines, 3, '</ram:SpecifiedLineTradeDelivery>');
  emit(lines, 3, '<ram:SpecifiedLineTradeSettlement>');
  emit(lines, 4, '<ram:ApplicableTradeTax>');
  emit(lines, 5, '<ram:TypeCode>VAT</ram:TypeCode>');
  emit(lines, 5, `<ram:CategoryCode>${xmlEscape(line.vatCategory)}</ram:CategoryCode>`);
  if (line.vatCategory !== 'O') {
    emit(lines, 5, `<ram:RateApplicablePercent>${formatDecimal(line.vatRate, 4)}</ram:RateApplicablePercent>`);
  }
  emit(lines, 4, '</ram:ApplicableTradeTax>');
  emit(lines, 4, '<ram:SpecifiedTradeSettlementLineMonetarySummation>');
  emit(
    lines,
    5,
    `<ram:LineTotalAmount>${formatCents(toCentsNumber(line.lineTotal))}</ram:LineTotalAmount>`
  );
  emit(lines, 4, '</ram:SpecifiedTradeSettlementLineMonetarySummation>');
  emit(lines, 3, '</ram:SpecifiedLineTradeSettlement>');
  emit(lines, 2, '</ram:IncludedSupplyChainTradeLineItem>');
}

function renderInvoiceXml(data) {
  const currency = xmlEscape(data.invoice.currency);
  const lines = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push(
    '<rsm:CrossIndustryInvoice xmlns:qdt="urn:un:unece:uncefact:data:standard:QualifiedDataType:100" ' +
      'xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" ' +
      'xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" ' +
      'xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100" ' +
      'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
  );
  emit(lines, 1, '<rsm:ExchangedDocumentContext>');
  emit(lines, 2, '<ram:GuidelineSpecifiedDocumentContextParameter>');
  emit(lines, 3, `<ram:ID>${xmlEscape(data.guideline)}</ram:ID>`);
  emit(lines, 2, '</ram:GuidelineSpecifiedDocumentContextParameter>');
  emit(lines, 1, '</rsm:ExchangedDocumentContext>');
  emit(lines, 1, '<rsm:ExchangedDocument>');
  emit(lines, 2, `<ram:ID>${xmlEscape(data.invoice.number)}</ram:ID>`);
  emit(lines, 2, `<ram:TypeCode>${xmlEscape(data.invoice.typeCode)}</ram:TypeCode>`);
  emit(lines, 2, '<ram:IssueDateTime>');
  emit(lines, 3, `<udt:DateTimeString format="102">${dateToXml(data.invoice.issueDate)}</udt:DateTimeString>`);
  emit(lines, 2, '</ram:IssueDateTime>');
  emit(lines, 1, '</rsm:ExchangedDocument>');
  emit(lines, 1, '<rsm:SupplyChainTradeTransaction>');

  if (data.conformance === 'EN 16931') {
    for (const line of data.lines) emitInvoiceLine(lines, line, currency);
  }

  emit(lines, 2, '<ram:ApplicableHeaderTradeAgreement>');
  if (data.invoice.buyerReference) {
    emit(lines, 3, `<ram:BuyerReference>${xmlEscape(data.invoice.buyerReference)}</ram:BuyerReference>`);
  }
  emitParty(lines, 3, 'SellerTradeParty', data.seller, {
    profile: data.conformance,
    role: 'seller',
  });
  emitParty(lines, 3, 'BuyerTradeParty', data.buyer, {
    profile: data.conformance,
    role: 'buyer',
  });
  emit(lines, 2, '</ram:ApplicableHeaderTradeAgreement>');
  if (data.conformance === 'EN 16931' && (data.invoice.deliveryDate || data.invoice.deliveryCountry)) {
    emit(lines, 2, '<ram:ApplicableHeaderTradeDelivery>');
    if (data.invoice.deliveryCountry) {
      emit(lines, 3, '<ram:ShipToTradeParty>');
      emit(lines, 4, '<ram:PostalTradeAddress>');
      emit(lines, 5, `<ram:CountryID>${xmlEscape(data.invoice.deliveryCountry)}</ram:CountryID>`);
      emit(lines, 4, '</ram:PostalTradeAddress>');
      emit(lines, 3, '</ram:ShipToTradeParty>');
    }
    if (data.invoice.deliveryDate) {
      emit(lines, 3, '<ram:ActualDeliverySupplyChainEvent>');
      emit(lines, 4, '<ram:OccurrenceDateTime>');
      emit(lines, 5, `<udt:DateTimeString format="102">${dateToXml(data.invoice.deliveryDate)}</udt:DateTimeString>`);
      emit(lines, 4, '</ram:OccurrenceDateTime>');
      emit(lines, 3, '</ram:ActualDeliverySupplyChainEvent>');
    }
    emit(lines, 2, '</ram:ApplicableHeaderTradeDelivery>');
  } else {
    emit(lines, 2, '<ram:ApplicableHeaderTradeDelivery/>');
  }
  emit(lines, 2, '<ram:ApplicableHeaderTradeSettlement>');
  emit(lines, 3, `<ram:InvoiceCurrencyCode>${currency}</ram:InvoiceCurrencyCode>`);

  if (data.conformance === 'EN 16931') {
    for (const group of data.taxes) {
      emit(lines, 3, '<ram:ApplicableTradeTax>');
      emit(
        lines,
        4,
        `<ram:CalculatedAmount>${formatCents(toCentsNumber(group.amount))}</ram:CalculatedAmount>`
      );
      emit(lines, 4, '<ram:TypeCode>VAT</ram:TypeCode>');
      if (group.exemptionReason) {
        emit(lines, 4, `<ram:ExemptionReason>${xmlEscape(group.exemptionReason)}</ram:ExemptionReason>`);
      }
      emit(
        lines,
        4,
        `<ram:BasisAmount>${formatCents(toCentsNumber(group.basis))}</ram:BasisAmount>`
      );
      emit(lines, 4, `<ram:CategoryCode>${xmlEscape(group.category)}</ram:CategoryCode>`);
      if (group.exemptionReasonCode) {
        emit(lines, 4, `<ram:ExemptionReasonCode>${xmlEscape(group.exemptionReasonCode)}</ram:ExemptionReasonCode>`);
      }
      if (group.category !== 'O') {
        emit(lines, 4, `<ram:RateApplicablePercent>${formatDecimal(group.rate, 4)}</ram:RateApplicablePercent>`);
      }
      emit(lines, 3, '</ram:ApplicableTradeTax>');
    }
  }

  if (data.conformance === 'EN 16931' && data.invoice.dueDate) {
    emit(lines, 3, '<ram:SpecifiedTradePaymentTerms>');
    emit(lines, 4, '<ram:DueDateDateTime>');
    emit(
      lines,
      5,
      `<udt:DateTimeString format="102">${dateToXml(data.invoice.dueDate)}</udt:DateTimeString>`
    );
    emit(lines, 4, '</ram:DueDateDateTime>');
    emit(lines, 3, '</ram:SpecifiedTradePaymentTerms>');
  }

  emit(lines, 3, '<ram:SpecifiedTradeSettlementHeaderMonetarySummation>');
  if (data.conformance === 'EN 16931') {
    emit(
      lines,
      4,
      `<ram:LineTotalAmount>${formatCents(toCentsNumber(data.totals.net))}</ram:LineTotalAmount>`
    );
  }
  emit(
    lines,
    4,
    `<ram:TaxBasisTotalAmount>${formatCents(toCentsNumber(data.totals.net))}</ram:TaxBasisTotalAmount>`
  );
  emit(
    lines,
    4,
    `<ram:TaxTotalAmount currencyID="${currency}">${formatCents(toCentsNumber(data.totals.tax))}</ram:TaxTotalAmount>`
  );
  emit(
    lines,
    4,
    `<ram:GrandTotalAmount>${formatCents(toCentsNumber(data.totals.gross))}</ram:GrandTotalAmount>`
  );
  emit(
    lines,
    4,
    `<ram:DuePayableAmount>${formatCents(toCentsNumber(data.totals.due))}</ram:DuePayableAmount>`
  );
  emit(lines, 3, '</ram:SpecifiedTradeSettlementHeaderMonetarySummation>');
  emit(lines, 2, '</ram:ApplicableHeaderTradeSettlement>');
  emit(lines, 1, '</rsm:SupplyChainTradeTransaction>');
  lines.push('</rsm:CrossIndustryInvoice>');
  return lines.join('\n') + '\n';
}

/**
 * Build a Factur-X CII CrossIndustryInvoice XML document from structured
 * invoice data. Accepts an object, JSON string or HTML string (or already
 * normalized data). Pure and deterministic.
 * @param {object|string} input
 * @param {object} [options] { conformance?: 'MINIMUM' | 'EN 16931', format?: 'json' | 'html' }
 * @returns {string} XML document ending with a newline
 */
export function buildCrossIndustryInvoiceXml(input, options = {}) {
  const data = normalizeInvoiceData(input, options);
  return renderInvoiceXml(data);
}
