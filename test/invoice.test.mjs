/**
 * invoice.test.mjs — Factur-X CII CrossIndustryInvoice authoring from JSON and
 * HTML invoice data: field mapping, MINIMUM and EN 16931 profiles, validation
 * errors, deterministic totals/tax arithmetic, XML escaping, existing einvoice
 * profile pass-through, receipts, CLI authoring/conversion flags, and an
 * optional browser-backed end-to-end conversion.
 *
 * Pure and synthetic tests need no Chromium. Browser-backed tests skip cleanly
 * when Chromium is unavailable.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import {
  FACTURX_MINIMUM_GUIDELINE,
  FACTURX_EN16931_GUIDELINE,
  INVOICE_AUTHORING_LEVELS,
  parseInvoiceJson,
  parseInvoiceHtml,
  parseInvoiceSource,
  normalizeInvoiceData,
  loadInvoiceData,
  buildCrossIndustryInvoiceXml,
} from '../src/invoice.js';
import {
  normalizeEinvoiceOptions,
  inferFacturxConformance,
  isCrossIndustryInvoiceXml,
  applyEinvoiceTail,
  checkEinvoiceStructure,
} from '../src/einvoice.js';
import { convert, hashInput } from '../src/pipeline.js';
import { buildReceipt } from '../src/receipt.js';
import { findChromium } from '../src/browser.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'bin', 'colophon.js');
const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));
const skip = findChromium() ? false : 'Chromium not available';

const BASE_DATA = {
  conformance: 'EN 16931',
  invoice: {
    number: 'INV-2024-001',
    issueDate: '2024-01-31',
    currency: 'EUR',
    dueDate: '2024-02-29',
    buyerReference: 'PO-42',
  },
  seller: {
    name: 'Acme & Fils SARL',
    vatId: 'FR12345678901',
    taxId: '123456789',
    legalId: '123 456 789',
    street: "1 Rue de l'Église",
    postcode: '75001',
    city: 'Paris',
    country: 'FR',
    email: 'billing@acme.example',
  },
  buyer: {
    name: 'Client <SA>',
    vatId: 'FR99887766554',
    street: '2 Avenue du Port',
    postcode: '33000',
    city: 'Bordeaux',
    country: 'FR',
  },
  lines: [
    { id: 'A', description: 'Widget & bolt', quantity: 2, unit: 'C62', unitPrice: 10.5, vatRate: 20 },
    { description: 'Service fee', quantity: 1, unit: 'HUR', unitPrice: 50, vatRate: 10 },
  ],
};

const HTML_DATA = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Invoice</title></head><body>
<article data-invoice data-number="INV-HTML-7" data-issue-date="2024-03-15"
  data-currency="EUR" data-type-code="380" data-due-date="2024-04-14"
  data-buyer-reference="Order 9" data-conformance="EN 16931"
  data-total-net="71.00" data-total-tax="9.20" data-total-gross="80.20" data-total-due="80.20">
  <section data-seller data-name="Acme &amp; Fils" data-vat-id="FR12345678901"
    data-street="1 Rue &lt;A&gt;" data-postcode="75001" data-city="Paris" data-country="fr"></section>
  <section data-party="buyer" data-country="FR">
    <h2 data-field="name">Client &amp; Co</h2>
    <span data-field="vat-id">FR99887766554</span>
    <span data-field="street">2 Avenue du Port</span>
    <span data-field="postcode">33000</span>
    <span data-field="city">Bordeaux</span>
  </section>
  <table data-invoice-lines>
    <thead><tr>
      <th data-field="description">Description</th>
      <th data-field="quantity">Qty</th>
      <th data-field="unit">Unit</th>
      <th data-field="unit-price">Unit price</th>
      <th data-field="vat-rate">VAT %</th>
    </tr></thead>
    <tbody>
      <tr><td>Widget &amp; bolt</td><td>2</td><td>C62</td><td>10.50</td><td>20</td></tr>
      <tr><td>Service fee</td><td>1</td><td>HUR</td><td>50</td><td>10</td></tr>
    </tbody>
  </table>
</article>
</body></html>`;

const EQUIVALENT_JSON = {
  invoice: {
    number: 'INV-HTML-7',
    issueDate: '2024-03-15',
    currency: 'EUR',
    typeCode: '380',
    dueDate: '2024-04-14',
    buyerReference: 'Order 9',
  },
  seller: {
    name: 'Acme & Fils',
    vatId: 'FR12345678901',
    street: '1 Rue <A>',
    postcode: '75001',
    city: 'Paris',
    country: 'FR',
  },
  buyer: {
    name: 'Client & Co',
    vatId: 'FR99887766554',
    street: '2 Avenue du Port',
    postcode: '33000',
    city: 'Bordeaux',
    country: 'FR',
  },
  lines: [
    { description: 'Widget & bolt', quantity: 2, unit: 'C62', unitPrice: 10.5, vatRate: 20 },
    { description: 'Service fee', quantity: 1, unit: 'HUR', unitPrice: 50, vatRate: 10 },
  ],
  totals: { net: 71, tax: 9.2, gross: 80.2, due: 80.2 },
};

/* --------------------------------------------------------------- pure data */

test('invoice authoring: EN 16931 JSON mapping, totals, taxes, escaping and determinism', () => {
  assert.deepEqual(INVOICE_AUTHORING_LEVELS, ['MINIMUM', 'EN 16931']);
  const normalized = normalizeInvoiceData(BASE_DATA);
  assert.equal(normalized.conformance, 'EN 16931');
  assert.equal(normalized.guideline, FACTURX_EN16931_GUIDELINE);
  assert.equal(normalized.invoice.number, 'INV-2024-001');
  assert.equal(normalized.invoice.issueDate, '2024-01-31');
  assert.equal(normalized.invoice.typeCode, '380');
  assert.equal(normalized.invoice.currency, 'EUR');
  assert.equal(normalized.seller.name, 'Acme & Fils SARL');
  assert.equal(normalized.seller.country, 'FR');
  assert.equal(normalized.buyer.name, 'Client <SA>');
  assert.equal(normalized.lines.length, 2);
  assert.equal(normalized.lines[0].lineTotal, 21);
  assert.equal(normalized.lines[1].id, '2');
  assert.deepEqual(normalized.taxes, [
    { category: 'S', rate: 10, basis: 50, amount: 5 },
    { category: 'S', rate: 20, basis: 21, amount: 4.2 },
  ]);
  assert.deepEqual(normalized.totals, { net: 71, tax: 9.2, gross: 80.2, due: 80.2 });

  const xml = buildCrossIndustryInvoiceXml(BASE_DATA);
  assert.equal(isCrossIndustryInvoiceXml(xml), true);
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<rsm:CrossIndustryInvoice /);
  assert.ok(xml.includes(`<ram:ID>${FACTURX_EN16931_GUIDELINE}</ram:ID>`));
  assert.ok(xml.includes('<ram:ID>INV-2024-001</ram:ID>'));
  assert.ok(xml.includes('<ram:TypeCode>380</ram:TypeCode>'));
  assert.ok(xml.includes('<udt:DateTimeString format="102">20240131</udt:DateTimeString>'));
  assert.ok(xml.includes('<udt:DateTimeString format="102">20240229</udt:DateTimeString>'));
  assert.ok(xml.includes('<ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>'));
  assert.ok(xml.includes('<ram:Name>Acme &amp; Fils SARL</ram:Name>'));
  assert.ok(xml.includes('<ram:LineOne>1 Rue de l\'Église</ram:LineOne>'));
  assert.ok(xml.includes('<ram:URIID schemeID="EM">billing@acme.example</ram:URIID>'));
  assert.ok(xml.includes('<ram:ID schemeID="VA">FR12345678901</ram:ID>'));
  assert.ok(xml.includes('<ram:ID schemeID="FC">123456789</ram:ID>'));
  assert.ok(xml.includes('<ram:Name>Client &lt;SA&gt;</ram:Name>'));
  assert.ok(xml.includes('<ram:Name>Widget &amp; bolt</ram:Name>'));
  assert.ok(xml.includes('<ram:ChargeAmount>10.50</ram:ChargeAmount>'));
  assert.ok(xml.includes('<ram:BilledQuantity unitCode="C62">2</ram:BilledQuantity>'));
  assert.ok(xml.includes('<ram:LineTotalAmount>21.00</ram:LineTotalAmount>'));
  assert.ok(xml.includes('<ram:RateApplicablePercent>20</ram:RateApplicablePercent>'));
  assert.ok(xml.includes('<ram:CalculatedAmount>4.20</ram:CalculatedAmount>'));
  assert.ok(xml.includes('<ram:BasisAmount>21.00</ram:BasisAmount>'));
  assert.ok(xml.includes('<ram:TaxBasisTotalAmount>71.00</ram:TaxBasisTotalAmount>'));
  assert.ok(xml.includes('<ram:TaxTotalAmount currencyID="EUR">9.20</ram:TaxTotalAmount>'));
  assert.ok(xml.includes('<ram:GrandTotalAmount>80.20</ram:GrandTotalAmount>'));
  assert.ok(xml.includes('<ram:DuePayableAmount>80.20</ram:DuePayableAmount>'));
  assert.deepEqual(
    [...xml.matchAll(/<([\w:]+)\s+[^>]*currencyID=/g)].map((m) => m[1]),
    ['ram:TaxTotalAmount'],
    'only ram:TaxTotalAmount carries currencyID in Factur-X CII XSD'
  );
  assert.ok(xml.includes('<ram:ApplicableHeaderTradeDelivery/>'));
  assert.equal(inferFacturxConformance(xml).level, 'EN 16931');
  assert.equal(inferFacturxConformance(xml).guideline, FACTURX_EN16931_GUIDELINE);
  assert.equal(xml, buildCrossIndustryInvoiceXml(JSON.parse(JSON.stringify(BASE_DATA))));
  assert.equal(xml, buildCrossIndustryInvoiceXml(normalized));
});

test('invoice authoring: MINIMUM profile omits lines/tax breakdown but keeps validated totals', () => {
  const data = { ...BASE_DATA, conformance: 'minimum' };
  const normalized = normalizeInvoiceData(data);
  assert.equal(normalized.conformance, 'MINIMUM');
  assert.equal(normalized.guideline, FACTURX_MINIMUM_GUIDELINE);
  assert.deepEqual(normalized.totals, { net: 71, tax: 9.2, gross: 80.2, due: 80.2 });
  const xml = buildCrossIndustryInvoiceXml(normalized);
  assert.ok(xml.includes(`<ram:ID>${FACTURX_MINIMUM_GUIDELINE}</ram:ID>`));
  assert.ok(!xml.includes('IncludedSupplyChainTradeLineItem'));
  assert.ok(!xml.includes('<ram:ApplicableTradeTax>'));
  assert.ok(!xml.includes('<ram:LineTotalAmount'));
  assert.ok(!xml.includes('<ram:SpecifiedTradePaymentTerms>'), 'MINIMUM profile omits payment terms');
  assert.ok(xml.includes('<ram:Name>Acme &amp; Fils SARL</ram:Name>'));
  assert.ok(xml.includes('<ram:Name>Client &lt;SA&gt;</ram:Name>'));
  assert.ok(xml.includes('<ram:TaxBasisTotalAmount>71.00</ram:TaxBasisTotalAmount>'));
  assert.ok(xml.includes('<ram:TaxTotalAmount currencyID="EUR">9.20</ram:TaxTotalAmount>'));
  assert.ok(xml.includes('<ram:GrandTotalAmount>80.20</ram:GrandTotalAmount>'));
  assert.ok(xml.includes('<ram:DuePayableAmount>80.20</ram:DuePayableAmount>'));
  assert.deepEqual(
    [...xml.matchAll(/<([\w:]+)\s+[^>]*currencyID=/g)].map((m) => m[1]),
    ['ram:TaxTotalAmount'],
    'MINIMUM profile carries currencyID only on ram:TaxTotalAmount'
  );
  assert.equal(inferFacturxConformance(xml).level, 'MINIMUM');
  assert.equal(inferFacturxConformance(xml).guideline, FACTURX_MINIMUM_GUIDELINE);

  const overridden = normalizeInvoiceData(BASE_DATA, { conformance: 'minimum' });
  assert.equal(overridden.conformance, 'MINIMUM');
  assert.equal(overridden.guideline, FACTURX_MINIMUM_GUIDELINE);
  assert.equal(buildCrossIndustryInvoiceXml(BASE_DATA, { conformance: 'en16931' }), buildCrossIndustryInvoiceXml(BASE_DATA));
});

test('invoice authoring: HTML data attributes/table match equivalent JSON; fallbacks and entities', () => {
  const parsed = parseInvoiceHtml(HTML_DATA);
  assert.equal(parsed.invoice.number, 'INV-HTML-7');
  assert.equal(parsed.invoice.issueDate, '2024-03-15');
  assert.equal(parsed.seller.name, 'Acme & Fils');
  assert.equal(parsed.seller.street, '1 Rue <A>');
  assert.equal(parsed.buyer.name, 'Client & Co');
  assert.equal(parsed.lines.length, 2);
  assert.equal(parsed.totals.gross, '80.20');
  assert.equal(parsed.conformance, 'EN 16931');

  const xml = buildCrossIndustryInvoiceXml(HTML_DATA);
  assert.equal(xml, buildCrossIndustryInvoiceXml(EQUIVALENT_JSON));
  assert.ok(xml.includes('<ram:Name>Acme &amp; Fils</ram:Name>'));
  assert.ok(xml.includes('<ram:LineOne>1 Rue &lt;A&gt;</ram:LineOne>'));
  assert.ok(xml.includes('<ram:Name>Client &amp; Co</ram:Name>'));
  assert.ok(xml.includes('<ram:Name>Widget &amp; bolt</ram:Name>'));

  const headerTextHtml = `<!DOCTYPE html><html><body>
  <div data-invoice data-invoice-number="H-1" data-date="20240301" data-currency="USD"
       data-seller-name="Seller Inc" data-seller-vat-id="US123" data-seller-country="US"
       data-buyer-name="Buyer LLC" data-buyer-country="DE">
    <table data-invoice-lines>
      <thead><tr><th>Description</th><th>Qty</th><th>Unit price</th><th>VAT %</th></tr></thead>
      <tbody><tr><td>Consulting</td><td>1.5</td><td>100</td><td>20</td></tr></tbody>
    </table>
  </div></body></html>`;
  const headerText = normalizeInvoiceData(headerTextHtml);
  assert.equal(headerText.invoice.number, 'H-1');
  assert.equal(headerText.invoice.issueDate, '2024-03-01');
  assert.equal(headerText.invoice.currency, 'USD');
  assert.equal(headerText.lines[0].quantity, 1.5);
  assert.equal(headerText.lines[0].lineTotal, 150);
  assert.deepEqual(headerText.totals, { net: 150, tax: 30, gross: 180, due: 180 });

  const lineAttrsHtml = `<!DOCTYPE html><html><body>
  <div data-invoice="ATTR-9" data-issue-date="2024-05-01" data-currency="EUR"
       data-seller-name="Seller" data-seller-vat-id="FR111" data-seller-country="FR"
       data-buyer-name="Buyer" data-buyer-country="FR">
    <div data-invoice-line data-description="Design" data-quantity="2" data-unit="HUR"
         data-unit-price="50" data-vat-rate="0" data-vat-category="Z"></div>
  </div></body></html>`;
  const attrNormalized = normalizeInvoiceData(lineAttrsHtml);
  assert.equal(attrNormalized.invoice.number, 'ATTR-9');
  assert.equal(attrNormalized.lines[0].vatCategory, 'Z');
  assert.equal(attrNormalized.totals.tax, 0);
  assert.equal(attrNormalized.totals.gross, 100);
});

test('invoice authoring: required seller, buyer, line, tax and total validation errors', () => {
  const cases = [
    ['missing seller', (d) => { delete d.seller; }, /seller is required/],
    ['seller name', (d) => { d.seller.name = '   '; }, /seller\.name is required/],
    ['seller tax registration', (d) => { delete d.seller.vatId; delete d.seller.taxId; }, /seller\.vatId or seller\.taxId is required/],
    ['seller country', (d) => { d.seller.country = 'France'; }, /seller\.country must be a 2-letter country code/],
    ['missing buyer', (d) => { delete d.buyer; }, /buyer is required/],
    ['buyer name', (d) => { d.buyer.name = ''; }, /buyer\.name is required/],
    ['buyer country', (d) => { delete d.buyer.country; }, /buyer\.country is required/],
    ['missing lines', (d) => { delete d.lines; }, /lines must be a non-empty array/],
    ['empty lines', (d) => { d.lines = []; }, /lines must contain at least one line/],
    ['line description', (d) => { d.lines[0].description = ''; }, /lines\[0\]\.description is required/],
    ['line quantity', (d) => { d.lines[0].quantity = 0; }, /lines\[0\]\.quantity must be a positive number/],
    ['line unit price', (d) => { d.lines[0].unitPrice = -1; }, /lines\[0\]\.unitPrice must not be negative/],
    ['line vat rate missing', (d) => { delete d.lines[0].vatRate; }, /lines\[0\]\.vatRate is required/],
    ['line vat rate range', (d) => { d.lines[0].vatRate = 101; }, /lines\[0\]\.vatRate must be a number from 0 to 100/],
    ['line vat category', (d) => { d.lines[0].vatCategory = 'XX'; }, /lines\[0\]\.vatCategory must be a VAT category code/],
    ['line vat category E with nonzero rate', (d) => { d.lines[0].vatCategory = 'E'; d.lines[0].vatRate = 20; }, /vatRate must be 0 for VAT category E/],
    ['line vat category Z with nonzero rate', (d) => { d.lines[0].vatCategory = 'Z'; d.lines[0].vatRate = 10; }, /vatRate must be 0 for VAT category Z/],
    ['line total mismatch', (d) => { d.lines[0].lineTotal = 22; }, /lines\[0\]\.lineTotal does not match quantity \* unitPrice/],
    ['invoice number', (d) => { delete d.invoice.number; }, /invoice\.number is required/],
    ['invoice issue date', (d) => { d.invoice.issueDate = '2024-02-30'; }, /invoice\.issueDate must be a valid date/],
    ['invoice currency', (d) => { d.invoice.currency = 'EURO'; }, /invoice\.currency must be a 3-letter ISO currency code/],
    ['invoice due date order', (d) => { d.invoice.dueDate = '2024-01-01'; }, /invoice\.dueDate must not be before invoice\.issueDate/],
    ['unsupported conformance', (d) => { d.conformance = 'BASIC'; }, /conformance must be MINIMUM or EN 16931/],
    ['totals mismatch', (d) => { d.totals = { net: 71, tax: 9.2, gross: 99, due: 80.2 }; }, /totals\.gross does not match computed 80\.20/],
    ['taxes amount mismatch', (d) => { d.taxes = [{ category: 'S', rate: 20, basis: 21, amount: 4.3 }]; }, /does not match computed/],
    ['taxes missing group', (d) => { d.taxes = [{ category: 'S', rate: 20, basis: 21, amount: 4.2 }]; }, /missing computed VAT group category S at 10%/],
  ];
  for (const [label, mutate, expected] of cases) {
    const data = JSON.parse(JSON.stringify(BASE_DATA));
    mutate(data);
    assert.throws(() => buildCrossIndustryInvoiceXml(data), expected, label);
  }

  // Supplied totals/taxes that agree are accepted.
  const ok = JSON.parse(JSON.stringify(BASE_DATA));
  ok.totals = { net: 71, tax: 9.2, gross: 80.2, due: 80.2 };
  ok.taxes = [
    { category: 'S', rate: 20, basis: 21, amount: 4.2 },
    { category: 'S', rate: 10, basis: 50, amount: 5 },
  ];
  assert.equal(normalizeInvoiceData(ok).totals.gross, 80.2);

  // Nested postal address objects are accepted as well as flat fields.
  const nested = JSON.parse(JSON.stringify(BASE_DATA));
  nested.seller = {
    name: 'Nested Seller',
    vatId: 'FR111',
    address: { street: '1 Nested Way', postcode: '10000', city: 'Lyon', country: 'fr' },
  };
  nested.buyer = { name: 'Nested Buyer', address: { country: 'DE' } };
  const nestedNormalized = normalizeInvoiceData(nested);
  assert.equal(nestedNormalized.seller.country, 'FR');
  assert.equal(nestedNormalized.seller.street, '1 Nested Way');
  assert.equal(nestedNormalized.buyer.country, 'DE');
});

test('invoice authoring: JSON/HTML source parsing errors are loud and specific', () => {
  assert.throws(() => parseInvoiceJson('{"invoice":'), /malformed JSON invoice data/);
  assert.throws(() => parseInvoiceJson('[]'), /invoice JSON data must be an object/);
  assert.throws(() => parseInvoiceSource('plain text'), /could not detect the format/);
  assert.throws(() => parseInvoiceSource('{}', { format: 'xml' }), /unsupported invoice data format/);
  assert.throws(() => parseInvoiceHtml('<html><body>no marker</body></html>'), /no element with a data-invoice/);
  assert.throws(() => parseInvoiceHtml('<div data-invoice></div>'), /data-invoice-lines/);

  const missingCol = `<!DOCTYPE html><div data-invoice data-number="1" data-issue-date="2024-01-01" data-currency="EUR">
    <table data-invoice-lines><thead><tr><th>Description</th><th>Qty</th><th>Unit price</th></tr></thead>
    <tbody><tr><td>X</td><td>1</td><td>10</td></tr></tbody></table></div>`;
  assert.throws(() => parseInvoiceHtml(missingCol), /missing required column\(s\): vatRate/);

  const ragged = `<!DOCTYPE html><div data-invoice data-number="1" data-issue-date="2024-01-01" data-currency="EUR">
    <table data-invoice-lines><thead><tr><th>Description</th><th>Qty</th><th>Unit price</th><th>VAT %</th></tr></thead>
    <tbody><tr><td>X</td><td>1</td><td>10</td></tr></tbody></table></div>`;
  assert.throws(() => parseInvoiceHtml(ragged), /row 1 has 3 cell\(s\), expected 4/);

  const emptyBody = `<!DOCTYPE html><div data-invoice data-number="1" data-issue-date="2024-01-01" data-currency="EUR">
    <table data-invoice-lines><thead><tr><th>Description</th><th>Qty</th><th>Unit price</th><th>VAT %</th></tr></thead>
    <tbody></tbody></table></div>`;
  assert.throws(() => parseInvoiceHtml(emptyBody), /has no data rows/);

  const unknownField = `<!DOCTYPE html><div data-invoice data-number="1" data-issue-date="2024-01-01" data-currency="EUR">
    <table data-invoice-lines><thead><tr><th data-field="nope">X</th></tr></thead>
    <tbody><tr><td>1</td></tr></tbody></table></div>`;
  assert.throws(() => parseInvoiceHtml(unknownField), /unknown data-field "nope"/);

  const htmlMismatch = HTML_DATA.replace('data-total-gross="80.20"', 'data-total-gross="99.00"');
  assert.throws(() => buildCrossIndustryInvoiceXml(htmlMismatch), /totals\.gross does not match computed 80\.20/);
});

test('invoice authoring: loadInvoiceData reads JSON/HTML and rejects bad paths/extensions', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-invoice-data-'));
  try {
    const jsonFile = path.join(dir, 'invoice.json');
    fs.writeFileSync(jsonFile, JSON.stringify(BASE_DATA));
    const htmlFile = path.join(dir, 'invoice.html');
    fs.writeFileSync(htmlFile, HTML_DATA);
    const txtFile = path.join(dir, 'invoice.txt');
    fs.writeFileSync(txtFile, '{}');
    assert.equal(loadInvoiceData(jsonFile).conformance, 'EN 16931');
    assert.equal(loadInvoiceData(jsonFile, { conformance: 'MINIMUM' }).conformance, 'MINIMUM');
    assert.equal(loadInvoiceData(htmlFile).invoice.number, 'INV-HTML-7');
    assert.throws(() => loadInvoiceData(path.join(dir, 'missing.json')), /invoice data file not found/);
    assert.throws(() => loadInvoiceData(txtFile), /unsupported invoice data file type/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* -------------------------------------------- existing einvoice pass-through */

test('invoice authoring: generated XML passes through einvoice options, tail, preflight and receipt', async () => {
  for (const [level, guideline] of [
    ['EN 16931', FACTURX_EN16931_GUIDELINE],
    ['MINIMUM', FACTURX_MINIMUM_GUIDELINE],
  ]) {
    const xml = buildCrossIndustryInvoiceXml({ ...BASE_DATA, conformance: level });
    const spec = normalizeEinvoiceOptions({ einvoice: true, einvoiceXml: xml });
    assert.equal(spec.einvoice, true);
    assert.equal(spec.conformance, level);
    assert.equal(spec.guideline, guideline);
    assert.equal(spec.xmlBytes, Buffer.byteLength(xml, 'utf8'));

    const doc = await PDFDocument.create();
    doc.addPage([595.28, 841.89]);
    const tail = applyEinvoiceTail(doc, spec, { title: `Invoice ${level}` });
    assert.equal(tail.xmlConformance, level);
    assert.equal(tail.xmlGuideline, guideline);
    const preflight = checkEinvoiceStructure(doc, spec, { tail });
    assert.equal(preflight.ok, true, JSON.stringify(preflight.findings));
    assert.equal(preflight.structure.xml.conformance, level);
    assert.equal(preflight.structure.xml.guideline, guideline);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-invoice-receipt-'));
    try {
      const master = path.join(dir, 'invoice.pdf');
      fs.writeFileSync(master, await doc.save({ useObjectStreams: false, updateMetadata: false }));
      const receipt = buildReceipt(
        {
          master,
          profile: 'einvoice',
          layout: 'flow',
          verification: { mode: 'flow', ok: true, pages: 1 },
          einvoice: { ...tail, preflight },
          preflight: { ok: true, findings: preflight.findings },
          contentHash: 'test-content-hash',
        },
        { input: 'invoice.html' }
      );
      assert.equal(receipt.standards.einvoice.xmlConformance, level);
      assert.equal(receipt.standards.einvoice.xmlGuideline, guideline);
      assert.ok(
        receipt.checks.some(
          (c) => c.id === 'einvoice' && c.ok === true && c.detail.includes(`Factur-X ${level}`)
        )
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('invoiceData pipeline option validates before launch and joins the input digest', async () => {
  const badInvoice = {
    invoice: { number: 'X', issueDate: '2024-01-01', currency: 'EUR' },
    seller: {},
    buyer: {},
    lines: [],
  };
  await assert.rejects(
    () => convert('missing.html', { flow: true, profile: 'einvoice', invoiceData: badInvoice }),
    /seller\.name is required/
  );
  await assert.rejects(
    () =>
      convert('missing.html', {
        flow: true,
        profile: 'einvoice',
        invoiceData: BASE_DATA,
        einvoiceXml: buildCrossIndustryInvoiceXml(BASE_DATA),
      }),
    /invoiceData cannot combine with einvoiceXml/
  );
  await assert.rejects(
    () =>
      convert('missing.html', {
        flow: true,
        profile: 'einvoice',
        invoiceData: BASE_DATA,
        einvoiceConformance: 'BASIC',
      }),
    /conformance must be MINIMUM or EN 16931/
  );

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-invoice-hash-'));
  try {
    const file = path.join(dir, 'doc.html');
    fs.writeFileSync(file, '<!DOCTYPE html><html><head><title>Invoice</title></head><body><p>Hi</p></body></html>');
    const explicit = buildCrossIndustryInvoiceXml(BASE_DATA);
    assert.equal(
      hashInput(file, { einvoice: true, invoiceData: BASE_DATA }),
      hashInput(file, { einvoice: true, einvoiceXml: explicit })
    );
    assert.notEqual(
      hashInput(file, { einvoice: true, invoiceData: BASE_DATA }),
      hashInput(file, { einvoice: true, invoiceData: { ...BASE_DATA, conformance: 'MINIMUM' } })
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* --------------------------------------------------------------------- CLI */

test('CLI: colophon invoice writes XML from JSON and HTML, with conformance override', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-invoice-cli-'));
  try {
    const jsonFile = path.join(dir, 'invoice.json');
    fs.writeFileSync(jsonFile, JSON.stringify(BASE_DATA));
    const htmlFile = path.join(dir, 'invoice.html');
    fs.writeFileSync(htmlFile, HTML_DATA);
    const run = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8' });

    const outFile = path.join(dir, 'factur-x.xml');
    const fromJson = run(['invoice', jsonFile, '-o', outFile]);
    assert.equal(fromJson.status, 0, fromJson.stderr);
    const xml = fs.readFileSync(outFile, 'utf8');
    assert.equal(isCrossIndustryInvoiceXml(xml), true);
    assert.ok(xml.includes(`<ram:ID>${FACTURX_EN16931_GUIDELINE}</ram:ID>`));
    assert.ok(xml.includes('<ram:ID>INV-2024-001</ram:ID>'));

    const fromHtml = run(['invoice', htmlFile, '--einvoice-conformance', 'MINIMUM']);
    assert.equal(fromHtml.status, 0, fromHtml.stderr);
    assert.equal(isCrossIndustryInvoiceXml(fromHtml.stdout), true);
    assert.ok(fromHtml.stdout.includes(`<ram:ID>${FACTURX_MINIMUM_GUIDELINE}</ram:ID>`));
    assert.ok(!fromHtml.stdout.includes('IncludedSupplyChainTradeLineItem'));

    const badData = path.join(dir, 'bad.json');
    fs.writeFileSync(badData, JSON.stringify({ invoice: { number: 'X' } }));
    const bad = run(['invoice', badData]);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /seller\.name is required|invoice\.issueDate is required/);

    const missing = run(['invoice', path.join(dir, 'missing.json')]);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /invoice data file not found/);

    const help = run(['--help']);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /colophon invoice <data\.json\|data\.html>/);
    assert.match(help.stdout, /--invoice-data <f>/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI: --invoice-data validates early (exit 2) and rejects conflicts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-invoice-flag-'));
  try {
    const doc = path.join(dir, 'doc.html');
    fs.writeFileSync(doc, '<!DOCTYPE html><html><head><title>Doc</title></head><body><main><section><p>Hi</p></section></main></body></html>');
    const good = path.join(dir, 'invoice.json');
    fs.writeFileSync(good, JSON.stringify(BASE_DATA));
    const bad = path.join(dir, 'bad.json');
    fs.writeFileSync(
      bad,
      JSON.stringify({
        invoice: { number: 'X', issueDate: '2024-01-01', currency: 'EUR' },
        seller: {},
        buyer: {},
        lines: [],
      })
    );
    const xml = path.join(dir, 'invoice.xml');
    fs.writeFileSync(xml, buildCrossIndustryInvoiceXml(BASE_DATA));
    const run = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8' });

    const badData = run([doc, '--flow', '--profile', 'einvoice', '--invoice-data', bad]);
    assert.equal(badData.status, 2);
    assert.match(badData.stderr, /seller\.name is required/);

    const conflict = run([doc, '--flow', '--profile', 'einvoice', '--invoice-data', good, '--einvoice-xml', xml]);
    assert.equal(conflict.status, 2);
    assert.match(conflict.stderr, /cannot combine/);

    const noFlow = run([doc, '--invoice-data', good]);
    assert.equal(noFlow.status, 2);
    assert.match(noFlow.stderr, /--flow only/);

    const badConformance = run([doc, '--flow', '--profile', 'einvoice', '--invoice-data', good, '--einvoice-conformance', 'BASIC']);
    assert.equal(badConformance.status, 2);
    assert.match(badConformance.stderr, /conformance must be MINIMUM or EN 16931/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* -------------------------------------------------------- validator fakes */

function writeFakeMustang(dir, name, config = {}) {
  const cfg = JSON.stringify({ version: '2.5.0', valid: true, exitCode: null, errors: [], ...config });
  const script = path.join(dir, name);
  const source = `// fake Mustangproject CLI for tests
const cfg = ${cfg};
const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('Mustangproject ' + cfg.version + '\\n');
  process.exit(0);
}
const errors = cfg.errors.map((e) => '<error>' + e + '</error>').join('');
const xml = '<?xml version="1.0" encoding="UTF-8"?><validation><validator version="' + cfg.version + '"/><summary status="' + (cfg.valid ? 'valid' : 'invalid') + '"/>' +
  (errors ? '<errors>' + errors + '</errors>' : '') + '<notices><notice>A notice</notice></notices></validation>';
process.stdout.write(xml);
process.exit(cfg.exitCode == null ? (cfg.valid ? 0 : 1) : cfg.exitCode);
`;
  fs.writeFileSync(script, source);
  return script;
}

function writeFakeVeraPdf(dir, name, config = {}) {
  const cfg = JSON.stringify({ version: '1.30.4', failFlavours: [], ...config });
  const script = path.join(dir, name);
  const source = `// fake veraPDF CLI for tests
const cfg = ${cfg};
const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('veraPDF ' + cfg.version + '\\n');
  process.exit(0);
}
const fi = args.indexOf('-f');
const flavour = fi >= 0 ? args[fi + 1] : '0';
const failed = cfg.failFlavours.includes(flavour) || cfg.failFlavours.includes('*');
const xml = '<?xml version="1.0"?><report><buildInformation><releaseDetails id="core" version="' + cfg.version + '"/></buildInformation>' +
  '<jobs><job><validationReport profileName="PDF/A-3b" statement="' + (failed ? 'not compliant' : 'compliant') + '" isCompliant="' + (failed ? 'false' : 'true') + '">' +
  '<details passedRules="1" failedRules="' + (failed ? 1 : 0) + '" passedChecks="1" failedChecks="' + (failed ? 1 : 0) + '">' +
  '</details></validationReport></job></jobs></report>';
process.stdout.write(xml);
process.exit(failed ? 1 : 0);
`;
  fs.writeFileSync(script, source);
  return script;
}

/* ------------------------------------------------------ browser-backed */

test('generated Factur-X XML end-to-end through einvoice profile and CLI', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-invoice-e2e-'));
  try {
    const vera = writeFakeVeraPdf(dir, 'vera.mjs', {});
    const mustang = writeFakeMustang(dir, 'mustang.mjs', {});
    const fixture = path.join(FIXTURES, 'tagged.html');

    const enOut = path.join(dir, 'en16931.pdf');
    const en = await convert(fixture, {
      out: enOut,
      profile: 'einvoice',
      invoiceData: BASE_DATA,
      title: 'Generated EN 16931',
      validatorPath: vera,
      facturxValidatorPath: mustang,
    });
    assert.equal(en.verification.ok, true, JSON.stringify(en.standardsValidation));
    assert.equal(en.einvoice.xmlConformance, 'EN 16931');
    assert.equal(en.einvoice.xmlGuideline, FACTURX_EN16931_GUIDELINE);
    assert.equal(en.einvoice.preflight.ok, true, JSON.stringify(en.einvoice.preflight));
    const enReceipt = buildReceipt(en, { input: 'tagged.html' });
    assert.equal(enReceipt.status, 'passed');
    assert.equal(enReceipt.standards.einvoice.xmlConformance, 'EN 16931');
    assert.equal(enReceipt.standards.einvoice.xmlGuideline, FACTURX_EN16931_GUIDELINE);
    assert.match(enReceipt.checks.find((c) => c.id === 'einvoice').detail, /Factur-X EN 16931/);

    const minOut = path.join(dir, 'minimum.pdf');
    const min = await convert(fixture, {
      out: minOut,
      profile: 'einvoice',
      invoiceData: { ...BASE_DATA, conformance: 'MINIMUM' },
      title: 'Generated MINIMUM',
      validatorPath: vera,
      facturxValidatorPath: mustang,
    });
    assert.equal(min.verification.ok, true, JSON.stringify(min.standardsValidation));
    assert.equal(min.einvoice.xmlConformance, 'MINIMUM');
    assert.equal(min.einvoice.xmlGuideline, FACTURX_MINIMUM_GUIDELINE);
    const minReceipt = buildReceipt(min, { input: 'tagged.html' });
    assert.equal(minReceipt.standards.einvoice.xmlConformance, 'MINIMUM');
    assert.equal(minReceipt.standards.einvoice.xmlGuideline, FACTURX_MINIMUM_GUIDELINE);

    const dataFile = path.join(dir, 'invoice.json');
    fs.writeFileSync(dataFile, JSON.stringify({ ...BASE_DATA, conformance: 'MINIMUM' }));
    const cliOut = path.join(dir, 'cli.pdf');
    const receiptFile = path.join(dir, 'cli.receipt.json');
    const cli = spawnSync(
      process.execPath,
      [
        CLI,
        fixture,
        '--flow',
        '--profile',
        'einvoice',
        '--invoice-data',
        dataFile,
        '--validator',
        vera,
        '--facturx-validator',
        mustang,
        '--receipt',
        receiptFile,
        '-o',
        cliOut,
      ],
      { encoding: 'utf8' }
    );
    assert.equal(cli.status, 0, cli.stderr);
    assert.ok(fs.existsSync(cliOut));
    const receiptJson = JSON.parse(fs.readFileSync(receiptFile, 'utf8'));
    assert.equal(receiptJson.standards.einvoice.xmlConformance, 'MINIMUM');
    assert.equal(receiptJson.standards.einvoice.xmlGuideline, FACTURX_MINIMUM_GUIDELINE);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('invoice: VAT categories carry what EN 16931 requires, or are refused', () => {
  const withLine = (line, extra = {}) => ({
    ...BASE_DATA,
    ...extra,
    lines: [{ description: 'x', quantity: 1, unitPrice: 10, vatRate: 0, ...line }],
  });
  const reverse = buildCrossIndustryInvoiceXml(withLine({ vatCategory: 'AE' }));
  assert.match(reverse, /<ram:ExemptionReason>Reverse charge<\/ram:ExemptionReason>/);
  assert.match(reverse, /<ram:ExemptionReasonCode>VATEX-EU-AE<\/ram:ExemptionReasonCode>/);
  assert.equal((reverse.match(/<ram:RateApplicablePercent>0</g) || []).length, 2);

  assert.throws(() => buildCrossIndustryInvoiceXml(withLine({ vatCategory: 'E' })), /needs exemptionReason/);
  assert.match(
    buildCrossIndustryInvoiceXml(withLine({ vatCategory: 'E', exemptionReason: 'Article 132' })),
    /<ram:ExemptionReason>Article 132</
  );
  assert.throws(() => buildCrossIndustryInvoiceXml(withLine({ vatCategory: 'K' })), /deliveryDate/);
  assert.throws(() => buildCrossIndustryInvoiceXml(withLine({ vatCategory: 'O' })), /must not carry seller\.vatId/);

  const outside = withLine(
    { vatCategory: 'O' },
    { seller: { name: 'S', legalId: 'RC1', country: 'NG' }, buyer: { name: 'B', country: 'NG' } }
  );
  assert.doesNotMatch(buildCrossIndustryInvoiceXml(outside), /RateApplicablePercent/);

  const taxOnly = withLine({ vatRate: 7.5 }, { seller: { name: 'S', taxId: '1', country: 'NG' } });
  assert.throws(() => buildCrossIndustryInvoiceXml(taxOnly), /seller\.vatId or seller\.legalId/);
});
