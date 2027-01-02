/**
 * cache-key.test.mjs — pins the input digest to actually carry its options.
 *
 * The flow-options hash line in pipeline.js once sat INSIDE the comment above
 * it, so --flow, --page-numbers and fill presets never reached the digest and
 * two competing configurations could report the same input hash. These are
 * the pins against that regression. hashInput is pure, so nothing here needs
 * Chromium — and section-mode digests are unchanged by construction: the
 * flow line only runs when flow is on.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hashInput } from '../src/pipeline.js';

const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tympan-hash-'));
  const file = path.join(dir, 'doc.html');
  fs.writeFileSync(file, '<main><section><p>x</p></section></main>');
  return file;
};

test('hashInput: stable for the same options, digest-length hex', () => {
  const file = tmp();
  const a = hashInput(file, {});
  const b = hashInput(file, {});
  assert.equal(a, b, 'same input + same options = same digest');
  assert.match(a, /^[0-9a-f]{16}$/);
});

test('hashInput: --flow reaches the digest', () => {
  const file = tmp();
  assert.notEqual(hashInput(file, {}), hashInput(file, { flow: true }));
});

test('hashInput: --page-numbers under flow reaches the digest', () => {
  const file = tmp();
  assert.notEqual(hashInput(file, { flow: true }), hashInput(file, { flow: true, pageNumbers: true }));
});

test('hashInput: running page header and skip-first reach the digest', () => {
  const file = tmp();
  const base = { flow: true, pageHeader: 'Header {page} / {pages}' };
  assert.equal(hashInput(file, base), hashInput(file, { ...base }));
  assert.notEqual(hashInput(file, { flow: true }), hashInput(file, base));
  assert.notEqual(
    hashInput(file, base),
    hashInput(file, { ...base, pageHeaderSkipFirst: true })
  );
  assert.notEqual(
    hashInput(file, base),
    hashInput(file, { flow: true, pageHeader: 'Other {page} / {pages}' })
  );
});

test('hashInput: running page footer options reach the digest', () => {
  const file = tmp();
  const base = { flow: true, pageFooter: 'Footer {page} / {pages} {title}' };
  assert.equal(hashInput(file, base), hashInput(file, { ...base }));
  assert.notEqual(hashInput(file, { flow: true }), hashInput(file, base));
  assert.notEqual(
    hashInput(file, base),
    hashInput(file, { flow: true, pageFooter: 'Other {page} / {pages} {title}' })
  );
});

test('hashInput: fill presets reach the digest', () => {
  const file = tmp();
  assert.notEqual(hashInput(file, {}), hashInput(file, { fill: 'tight' }));
  assert.notEqual(hashInput(file, { fill: 'balanced' }), hashInput(file, { fill: 'tight' }));
});

test('hashInput: page budget and fit options reach the digest deterministically', () => {
  const file = tmp();
  assert.notEqual(hashInput(file, {}), hashInput(file, { maxPages: 2 }));
  assert.notEqual(
    hashInput(file, { maxPages: 2 }),
    hashInput(file, { maxPages: 2, fit: { alternateTemplate: '<main><!-- colophon-slot --></main>' } })
  );
  assert.equal(
    hashInput(file, { maxPages: 2, fit: { slot: 'x', alternateTemplate: 'y' } }),
    hashInput(file, { maxPages: 2, fit: { alternateTemplate: 'y', slot: 'x' } })
  );
});

test('hashInput: PDF 2.0 claims and attachments reach the digest', () => {
  const file = tmp();
  assert.notEqual(hashInput(file, {}), hashInput(file, { pdfa4: true }));
  assert.notEqual(hashInput(file, { tagged2: true }), hashInput(file, { pdfa4: true, tagged2: true }));
  assert.notEqual(
    hashInput(file, { pdfa4: true }),
    hashInput(file, { pdfa4: true, pdfa4Conformance: '4f', attachments: [{ name: 'a.txt', data: 'x' }] })
  );
  assert.notEqual(
    hashInput(file, { pdfa4: true, pdfa4Conformance: '4f' }),
    hashInput(file, { pdfa4: true, pdfa4Conformance: '4e' })
  );
});

test('hashInput: print and e-invoice options reach the digest', () => {
  const file = tmp();
  assert.notEqual(hashInput(file, {}), hashInput(file, { print: true }));
  assert.notEqual(hashInput(file, { print: true }), hashInput(file, { print: true, pdfx: 'X-6' }));
  assert.notEqual(hashInput(file, { print: true }), hashInput(file, { print: true, bleed: 0 }));
  assert.notEqual(
    hashInput(file, { print: true }),
    hashInput(file, { print: true, spotColors: ['Brand:0,1,0,0:#ff0000'] })
  );
  assert.notEqual(
    hashInput(file, { print: true, impose: '2x2' }),
    hashInput(file, { print: true, impose: 'booklet' })
  );
  assert.notEqual(
    hashInput(file, { print: true, impose: '2x2' }),
    hashInput(file, { print: true, impose: '2x2', gutter: 0.25 })
  );
  assert.equal(
    hashInput(file, { print: true, impose: '2x2' }),
    hashInput(file, { print: true, impose: { mode: 'grid', columns: 2, rows: 2 }, gutter: 0.125 })
  );
  assert.notEqual(hashInput(file, {}), hashInput(file, { einvoice: true, einvoiceXml: '<rsm:CrossIndustryInvoice/>' }));
  assert.notEqual(
    hashInput(file, { einvoice: true, einvoiceXml: '<a/>' }),
    hashInput(file, { einvoice: true, einvoiceXml: '<b/>' })
  );
});

test('hashInput: same input content, different files, same digest', () => {
  const a = tmp();
  const b = tmp();
  // The digest is over the file CONTENT, not the path: that is what makes the
  // determinism claim meaningful across machines. URLs are named instead.
  assert.equal(hashInput(a, { flow: true }), hashInput(b, { flow: true }));
});

test('hashInput: showHidden reaches the digest without changing default digests', () => {
  const file = tmp();
  assert.notEqual(hashInput(file, {}), hashInput(file, { showHidden: true }));
  assert.equal(hashInput(file, {}), hashInput(file, { showHidden: false }));
});
