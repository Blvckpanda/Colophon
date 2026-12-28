/**
 * pdf2.test.mjs — the PDF 2.0 standards pack (PDF/A-4/4f, PDF/UA-2).
 *
 * Pure tests pin the XMP identifiers, option/attachment validation, header
 * rewrite, XML report parsing, and the fail-closed validator runner. Synthetic
 * pdf-lib documents pin the structure transformations (single Document root
 * in the PDF 2.0 namespace, FENote conversion + IDs, MathML Associated Files,
 * embedded-file rules, structure destinations). Browser-backed tests convert
 * through Chromium with a local fake veraPDF command to prove the end-to-end
 * gate, combined claims, and failure paths; they skip without Chromium.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFString } from 'pdf-lib';
import { buildTaggedXmp, applyStandardsTail, inspectTagged } from '../src/tagged.js';
import {
  PDF2_NAMESPACE,
  PDF_A4_PART,
  PDF_A4_REV,
  PDF_UA2_VERSION,
  PDF_UA2_REV,
  normalizeAttachments,
  normalizePdf2Options,
  normalizeMathMlText,
  setPdf2Header,
  readPdfVersion,
  checkPdf2Structure,
  applyPdf2Destinations,
} from '../src/pdf2.js';
import {
  parseVersionOutput,
  parseVeraPdfXml,
  validateWithVeraPdf,
  claimsForPdf2,
} from '../src/validator.js';
import { convert } from '../src/pipeline.js';
import { findChromium } from '../src/browser.js';
import { buildReceipt } from '../src/receipt.js';
import { buildJsonReport } from '../src/report.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));
const skip = findChromium() ? false : 'Chromium not available';

/* -------------------------------------------------------------- pure XMP */

test('PDF 2.0 XMP: PDF/A-4 vs 4f vs PDF/UA-2 vs combined claims', () => {
  const a4 = buildTaggedXmp({ pdfa4: true, pdfa4Conformance: '4' });
  assert.ok(a4.includes(`<pdfaid:part>${PDF_A4_PART}</pdfaid:part>`));
  assert.ok(a4.includes(`<pdfaid:rev>${PDF_A4_REV}</pdfaid:rev>`));
  assert.ok(!a4.includes('<pdfaid:conformance>'), 'base PDF/A-4 omits conformance');
  assert.ok(!a4.includes('pdfuaid'), 'archive-only packet has no UA claim');
  assert.ok(!a4.includes('pdfaExtension'), 'archive-only packet uses predefined schemas only');

  const a4f = buildTaggedXmp({ pdfa4: true, pdfa4Conformance: '4f' });
  assert.ok(a4f.includes('<pdfaid:conformance>F</pdfaid:conformance>'));

  const ua2 = buildTaggedXmp({ tagged2: true });
  assert.ok(ua2.includes(`<pdfuaid:part>${PDF_UA2_VERSION}</pdfuaid:part>`));
  assert.ok(ua2.includes(`<pdfuaid:rev>${PDF_UA2_REV}</pdfuaid:rev>`));
  assert.ok(!ua2.includes('pdfaid'), 'accessibility-only packet has no archive claim');

  const combined = buildTaggedXmp({ pdfa4: true, pdfa4Conformance: '4f', tagged2: true });
  assert.ok(combined.includes('<pdfaid:part>4</pdfaid:part>'));
  assert.ok(combined.includes('<pdfuaid:part>2</pdfuaid:part>'));
  assert.ok(combined.includes('<pdfuaid:rev>2024</pdfuaid:rev>'));
  assert.ok(combined.includes('pdfaExtension:schemas'), 'combined packet declares the pdfuaid extension schema');
  assert.ok(combined.includes('http://www.aiim.org/pdfua/ns/id/'));
});

/* ----------------------------------------------------- options/attachments */

test('normalizePdf2Options: claims, conflicts, 4f selection, attachment rules', () => {
  assert.deepEqual(normalizePdf2Options({}), {
    pdfa4: false,
    pdfa4Conformance: null,
    tagged2: false,
    attachments: [],
  });
  const plain = normalizePdf2Options({ pdfa4: true });
  assert.equal(plain.pdfa4Conformance, '4');
  const withFile = normalizePdf2Options({
    pdfa4: true,
    attachments: [{ name: 'data.txt', data: 'hello' }],
  });
  assert.equal(withFile.pdfa4Conformance, '4f', 'attachments select PDF/A-4f automatically');
  assert.equal(withFile.attachments[0].mimeType, 'application/octet-stream');
  assert.equal(withFile.attachments[0].afRelationship, 'Unspecified');

  assert.throws(() => normalizePdf2Options({ pdfa: true, pdfa4: true }), /pdfa and pdfa4 cannot combine/);
  assert.throws(() => normalizePdf2Options({ tagged: true, tagged2: true }), /tagged and tagged2 cannot combine/);
  assert.throws(() => normalizePdf2Options({ tagged: true, pdfa4: true }), /pdfa4 cannot combine with tagged/);
  assert.throws(() => normalizePdf2Options({ pdfa: true, tagged2: true }), /pdfa .* cannot combine with tagged2/);
  assert.throws(() => normalizePdf2Options({ pdfa4Conformance: '4f' }), /requires pdfa4/);
  assert.throws(() => normalizePdf2Options({ pdfa4: true, pdfa4Conformance: '4e' }), /'4' or '4f'/);
  assert.throws(() => normalizePdf2Options({ attachments: [{ name: 'a.txt', data: 'x' }] }), /require pdfa4 or tagged2/);
  assert.throws(
    () => normalizePdf2Options({ pdfa4: true, pdfa4Conformance: '4', attachments: [{ name: 'a.txt', data: 'x' }] }),
    /pdfa4Conformance '4f'/
  );
  // Combined claims are allowed here; the validator gate decides if they pass.
  const combined = normalizePdf2Options({ pdfa4: true, tagged2: true });
  assert.equal(combined.pdfa4, true);
  assert.equal(combined.tagged2, true);
});

test('normalizeAttachments: rejects malformed or unsafe attachment entries', () => {
  assert.throws(() => normalizeAttachments('x'), /must be an array/);
  assert.throws(() => normalizeAttachments([null]), /must be an object/);
  assert.throws(() => normalizeAttachments([{ name: '', data: 'x' }]), /non-empty string/);
  assert.throws(() => normalizeAttachments([{ name: '../evil.txt', data: 'x' }]), /no path separators/);
  assert.throws(() => normalizeAttachments([{ name: 'a.txt', data: 'x' }, { name: 'a.txt', data: 'y' }]), /unique names/);
  assert.throws(() => normalizeAttachments([{ name: 'a.txt', data: 42 }]), /must be a string/);
  assert.throws(
    () => normalizeAttachments([{ name: 'a.bin', data: 'not base64!', encoding: 'base64' }]),
    /not valid base64/
  );
  assert.throws(
    () => normalizeAttachments([{ name: 'a.txt', data: 'x', mimeType: 'not a mime' }]),
    /must be a MIME type/
  );
  assert.throws(
    () => normalizeAttachments([{ name: 'a.txt', data: 'x', afRelationship: 'Bogus' }]),
    /afRelationship must be one of/
  );
  const ok = normalizeAttachments([
    { name: '€.txt', data: 'x', afRelationship: 'Supplement', description: 'desc' },
  ]);
  assert.equal(ok[0].afRelationship, 'Supplement');
  assert.equal(ok[0].description, 'desc');
});

test('MathML normalization and PDF header rewrite', () => {
  assert.equal(
    normalizeMathMlText({ html: '<math><mi>x</mi></math>' }),
    '<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi></math>'
  );
  assert.equal(normalizeMathMlText({ html: '<div>not math</div>' }), null);

  const src = Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\nbody', 'latin1');
  const out = setPdf2Header(src);
  assert.equal(readPdfVersion(src), '1.7');
  assert.equal(readPdfVersion(out), '2.0');
  assert.equal(out.length, src.length);
  assert.equal(out.subarray(0, 8).toString('latin1'), '%PDF-2.0');
});

/* ---------------------------------------------------- validator parsing */

test('parseVersionOutput and parseVeraPdfXml: exact findings and counts', () => {
  assert.equal(parseVersionOutput('veraPDF 1.30.4'), '1.30.4');
  assert.equal(parseVersionOutput('Version: 1.26.2'), '1.26.2');
  assert.equal(parseVersionOutput('no digits here'), null);

  const okXml = `<?xml version="1.0"?><report>
    <buildInformation><releaseDetails id="core" version="1.30.4" buildDate="2023-01-10T02:34:00Z"/></buildInformation>
    <jobs><job><validationReport profileName="PDF/A-4 validation profile" statement="PDF file is compliant." isCompliant="true">
      <details passedRules="10" failedRules="0" passedChecks="200" failedChecks="0"></details>
    </validationReport></job></jobs></report>`;
  const ok = parseVeraPdfXml(okXml);
  assert.equal(ok.parsed, true);
  assert.equal(ok.compliant, true);
  assert.equal(ok.profileName, 'PDF/A-4 validation profile');
  assert.deepEqual(ok.counts, { passedRules: 10, failedRules: 0, passedChecks: 200, failedChecks: 0 });
  assert.deepEqual(ok.findings, []);
  assert.equal(ok.version, '1.30.4');

  const failXml = `<?xml version="1.0"?><report>
    <jobs><job><validationReport profileName="PDF/UA-2 validation profile" statement="PDF file is not compliant." isCompliant="false">
      <details passedRules="8" failedRules="1" passedChecks="40" failedChecks="2">
        <rule specification="ISO 14289-2:2024" clause="8.2.5.2" testNumber="2" status="failed" passedChecks="0" failedChecks="2">
          <description>The structure tree root shall contain a single Document structure element.</description>
          <object>PDStructTreeRoot</object>
          <test>kidsStandardTypes == 'Document'</test>
          <check status="failed"><context>root/document[0]/StructTreeRoot[0](2 0 obj)</context></check>
          <check status="failed"><context>root/document[0]/StructTreeRoot[1](3 0 obj)</context></check>
        </rule>
        <rule specification="ISO 14289-2:2024" clause="8.8" testNumber="1" status="passed" passedChecks="1" failedChecks="0">
          <description>Destinations.</description>
        </rule>
      </details>
    </validationReport></job></jobs></report>`;
  const fail = parseVeraPdfXml(failXml);
  assert.equal(fail.parsed, true);
  assert.equal(fail.compliant, false);
  assert.equal(fail.counts.failedRules, 1);
  assert.equal(fail.counts.failedChecks, 2);
  assert.equal(fail.findings.length, 1);
  assert.equal(fail.findings[0].clause, '8.2.5.2');
  assert.equal(fail.findings[0].testNumber, '2');
  assert.equal(fail.findings[0].object, 'PDStructTreeRoot');
  assert.match(fail.findings[0].description, /single Document structure element/);
  assert.deepEqual(fail.findings[0].contexts, [
    'root/document[0]/StructTreeRoot[0](2 0 obj)',
    'root/document[0]/StructTreeRoot[1](3 0 obj)',
  ]);
  assert.equal(parseVeraPdfXml('<not-a-report/>').parsed, false);
});

/* ------------------------------------------------- validator command gate */

function writeFakeValidator(dir, name, config = {}) {
  const script = path.join(dir, name);
  const cfg = JSON.stringify({
    version: '1.30.4',
    failFlavours: [],
    failVersion: false,
    reportVersion: '1.30.4',
    ...config,
  });
  const source = `// fake veraPDF CLI for tests
const cfg = ${cfg};
const args = process.argv.slice(2);
if (args.includes('--version')) {
  if (cfg.failVersion) process.exit(2);
  process.stdout.write('veraPDF ' + cfg.version + '\\n');
  process.exit(0);
}
const fi = args.indexOf('-f');
const flavour = fi >= 0 ? args[fi + 1] : '0';
const failed = cfg.failFlavours.includes(flavour) || cfg.failFlavours.includes('*');
const rule = '<rule specification="ISO 19005-4:2020" clause="6.1.2" testNumber="3" status="failed" passedChecks="0" failedChecks="1">' +
  '<description>Synthetic failure for ' + flavour + '</description>' +
  '<object>PDDocument</object><test>isValid == true</test>' +
  '<check status="failed"><context>root/document[0]</context></check></rule>';
const xml = '<?xml version="1.0" encoding="utf-8"?><report>' +
  '<buildInformation><releaseDetails id="core" version="' + cfg.reportVersion + '" buildDate="2024-01-01T00:00:00Z"/></buildInformation>' +
  '<jobs><job><item size="1"><name>input.pdf</name></item>' +
  '<validationReport profileName="Profile ' + flavour + '" statement="' +
  (failed ? 'PDF file is not compliant with Validation Profile requirements.' : 'PDF file is compliant with Validation Profile requirements.') +
  '" isCompliant="' + (failed ? 'false' : 'true') + '">' +
  '<details passedRules="1" failedRules="' + (failed ? 1 : 0) + '" passedChecks="1" failedChecks="' + (failed ? 1 : 0) + '">' +
  (failed ? rule : '') + '</details></validationReport></job></jobs></batchSummary></report>';
process.stdout.write(xml);
process.exit(failed ? 1 : 0);
`;
  fs.writeFileSync(script, source);
  return script;
}

test('validateWithVeraPdf: pass, fail with exact findings, missing command, version fallback', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-pdf2-validator-'));
  try {
    const file = path.join(dir, 'doc.pdf');
    fs.writeFileSync(file, '%PDF-1.7\n');
    const pass = writeFakeValidator(dir, 'pass.mjs', {});
    const ok = validateWithVeraPdf(file, claimsForPdf2({ pdfa4: true, pdfa4Conformance: '4f', tagged2: true }), {
      validatorPath: pass,
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.gate, 'fail-closed');
    assert.equal(ok.validator.name, 'veraPDF');
    assert.equal(ok.validator.version, '1.30.4');
    assert.equal(ok.claims.length, 2);
    assert.deepEqual(ok.claims.map((c) => c.flavour), ['4f', 'ua2']);
    assert.ok(ok.claims.every((c) => c.ok && c.compliant));
    assert.deepEqual(ok.findings, []);

    const failing = writeFakeValidator(dir, 'fail.mjs', { failFlavours: ['ua2'] });
    const bad = validateWithVeraPdf(file, claimsForPdf2({ tagged2: true }), { validatorPath: failing });
    assert.equal(bad.ok, false);
    assert.equal(bad.claims[0].ok, false);
    assert.equal(bad.findings.length, 1);
    assert.equal(bad.findings[0].claim, 'PDF/UA-2');
    assert.equal(bad.findings[0].clause, '6.1.2');
    assert.equal(bad.findings[0].testNumber, '3');
    assert.deepEqual(bad.findings[0].contexts, ['root/document[0]']);
    assert.match(bad.error, /PDF\/UA-2/);

    const missing = validateWithVeraPdf(file, [{ claim: 'PDF/A-4', flavour: '4' }], {
      validatorPath: path.join(dir, 'no-such-verapdf'),
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.validator.version, null);
    assert.match(missing.error, /validator command not found/);

    const noVersionCmd = writeFakeValidator(dir, 'report-version.mjs', { failVersion: true, reportVersion: '1.30.9' });
    const fallback = validateWithVeraPdf(file, [{ claim: 'PDF/A-4', flavour: '4' }], {
      validatorPath: noVersionCmd,
    });
    assert.equal(fallback.ok, true);
    assert.equal(fallback.validator.version, '1.30.9', 'version falls back to the report build details');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------- synthetic structure/attachment */

test('tagged2 tail: Document root namespace, FENote, MathML Associated File', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]);
  const pageRef = page.ref || page.indirectReference;
  const ctx = doc.context;
  const pRef = ctx.register(ctx.obj({ Type: 'StructElem', S: 'P', Pg: pageRef, K: 0 }));
  const asideRef = ctx.register(ctx.obj({ Type: 'StructElem', S: 'Aside', Pg: pageRef, K: 1 }));
  const formulaRef = ctx.register(ctx.obj({ Type: 'StructElem', S: 'Formula', Pg: pageRef, K: 2 }));
  const rootRef = ctx.register(ctx.obj({ Type: 'StructTreeRoot', K: [pRef, asideRef, formulaRef] }));
  doc.catalog.set(PDFName.of('StructTreeRoot'), rootRef);
  doc.catalog.set(PDFName.of('MarkInfo'), ctx.obj({ Marked: true }));

  const tail = applyStandardsTail(doc, {
    tagged2: true,
    title: 'Synthetic UA2',
    lang: 'en',
    sourceFeatures: {
      math: [{ index: 0, alt: 'E equals m c squared', html: '<math><mi>E</mi></math>' }],
      notes: [{ index: 0, kind: 'footnote', text: 'a note' }],
    },
  });
  assert.equal(tail.pdf2.notes.tagged, 1);
  assert.equal(tail.pdf2.mathml.attached, 1);
  assert.equal(tail.pdf2.mathml.mapped, 1);

  const preflight = checkPdf2Structure(doc, { tagged2: true }, {
    tail: tail.pdf2,
    destinations: null,
  });
  assert.equal(preflight.ok, true, JSON.stringify(preflight.findings));
  assert.deepEqual(preflight.findings.filter((f) => f.severity === 'error'), []);
  assert.equal(preflight.structure.notes.tagged, 1);
  assert.equal(preflight.structure.mathml.mapped, 1);

  const saved = setPdf2Header(await doc.save({ useObjectStreams: false, updateMetadata: false }));
  const facts = inspectTagged(saved);
  assert.equal(facts.pdf2Header, true);
  assert.equal(facts.uaId, PDF_UA2_VERSION);
  assert.equal(facts.uaRev, PDF_UA2_REV);
  assert.equal(facts.pdf2Namespace, true);
  assert.ok(facts.noteCount >= 1, 'Aside paired with a source note becomes FENote');
  assert.ok(facts.formulaCount >= 1);
  assert.equal(facts.embeddedFileCount, 1, 'MathML is embedded');
  assert.ok(facts.associatedFileCount >= 1, 'MathML FileSpec is an Associated File');
  const text = Buffer.from(saved).toString('latin1');
  assert.match(text, /\/AFRelationship\s*\/Supplement/);
  assert.match(text, /\/Subtype\s*\/application#2Fmathml\+xml/);
  assert.match(text, /\/ID\s*\(colophon-note-1\)/);
  assert.match(text, /\/Alt\s*</);

  // Root must have a single Document child in the PDF 2.0 namespace.
  const root = doc.context.lookup(rootRef, PDFDict);
  const k = root.get(PDFName.of('K'));
  const docElem = k instanceof PDFRef ? doc.context.lookup(k, PDFDict) : null;
  assert.ok(docElem, 'root K points to the Document element');
  assert.equal(String(docElem.get(PDFName.of('S'))), '/Document');
  const ns = docElem.get(PDFName.of('NS'));
  const nsDict = ns instanceof PDFRef ? doc.context.lookup(ns, PDFDict) : null;
  assert.equal(nsDict.lookup(PDFName.of('NS')).asString(), PDF2_NAMESPACE);
});

test('pdfa4/4f tail: embedded-file rules and preflight', async () => {
  const doc = await PDFDocument.create();
  doc.setTitle('Will be stripped for PDF/A-4');
  doc.addPage([595.28, 841.89]);
  const tail = applyStandardsTail(doc, {
    pdfa4: true,
    pdfa4Conformance: '4f',
    title: 'Synthetic 4f',
    attachments: normalizeAttachments([
      { name: 'z.txt', data: 'last', mimeType: 'text/plain', description: 'last', afRelationship: 'Supplement' },
      { name: 'data.txt', data: 'hello world', mimeType: 'text/plain', description: 'sample', afRelationship: 'Supplement' },
      { name: 'a.txt', data: 'first', mimeType: 'text/plain', description: 'first', afRelationship: 'Supplement' },
    ]),
  });
  assert.equal(tail.pdf2.attachments, 3);
  assert.equal(doc.context.trailerInfo.Info, undefined, 'PDF/A-4 omits trailer /Info without /PieceInfo');
  const preflight = checkPdf2Structure(doc, { pdfa4: true, pdfa4Conformance: '4f' }, {
    tail: tail.pdf2,
    destinations: null,
  });
  assert.equal(preflight.ok, true, JSON.stringify(preflight.findings));
  assert.equal(preflight.structure.embeddedFiles.count, 3);
  assert.deepEqual(
    preflight.structure.embeddedFiles.files.map((f) => f.name),
    ['a.txt', 'data.txt', 'z.txt'],
    'EmbeddedFiles name tree keys are sorted in ascending byte order'
  );
  assert.ok(preflight.structure.embeddedFiles.files.every((f) => f.valid));
  assert.equal(preflight.structure.embeddedFiles.files[1].afRelationship, 'Supplement');

  const saved = setPdf2Header(await doc.save({ useObjectStreams: false, updateMetadata: false }));
  const facts = inspectTagged(saved);
  assert.equal(facts.pdf2Header, true);
  assert.equal(facts.pdfaid, '4');
  assert.equal(facts.pdfaRev, '2020');
  assert.equal(facts.pdfaConformance, 'F');
  assert.equal(facts.outputIntent, true);
  assert.equal(facts.embeddedFileCount, 3);
  assert.ok(facts.afRelationshipCount >= 3);
  const text = Buffer.from(saved).toString('latin1');
  assert.doesNotMatch(text, /\/Info\s+\d+\s+0\s+R/);
  assert.match(text, /\/F\s*\(data\.txt\)/);
  assert.match(text, /\/UF\s*</);
  assert.match(text, /\/Subtype\s*\/text#2Fplain/);
  assert.match(text, /\/ModDate\s*\(D:20000101000000Z\)/);
});

test('inspectFonts: detects unembedded fonts inside Form XObjects', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  const ctx = doc.context;
  const unembeddedFont = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' }));
  const formRef = ctx.register(
    ctx.flateStream(Buffer.from('BT /F1 12 Tf (hi) Tj ET', 'latin1'), {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 100, 100],
      Resources: ctx.obj({ Font: ctx.obj({ F1: unembeddedFont }) }),
    })
  );
  page.node.set(PDFName.of('Resources'), ctx.obj({ XObject: ctx.obj({ Fm0: formRef }) }));
  const preflight = checkPdf2Structure(doc, { pdfa4: true, pdfa4Conformance: '4' }, {});
  assert.ok(
    preflight.findings.some((f) => f.code === 'font-not-embedded' && /Helvetica/.test(f.description)),
    JSON.stringify(preflight.findings)
  );
});

test('structure destinations: GoTo links and outline items gain /SD', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]);
  const pageRef = page.ref || page.indirectReference;
  const ctx = doc.context;
  const pRef = ctx.register(ctx.obj({ Type: 'StructElem', S: 'P', Pg: pageRef, K: 0 }));
  const rootRef = ctx.register(ctx.obj({ Type: 'StructTreeRoot', K: pRef }));
  doc.catalog.set(PDFName.of('StructTreeRoot'), rootRef);
  doc.catalog.set(PDFName.of('MarkInfo'), ctx.obj({ Marked: true }));

  applyStandardsTail(doc, { tagged2: true, lang: 'en', sourceFeatures: { math: [], notes: [] } });

  const dest = ctx.obj([pageRef, PDFName.of('Fit')]);
  const annotRef = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Dest: dest }));
  page.node.set(PDFName.of('Annots'), ctx.obj([annotRef]));
  const childRef = ctx.register(ctx.obj({ Title: PDFString.of('Child'), Dest: dest }));
  const itemRef = ctx.register(ctx.obj({ Title: PDFString.of('Start'), Dest: dest, First: childRef, Last: childRef, Count: 1 }));
  childRef && ctx.lookup(childRef, PDFDict).set(PDFName.of('Parent'), itemRef);
  const outlinesRef = ctx.register(ctx.obj({ Type: 'Outlines', First: itemRef, Last: itemRef, Count: 2 }));
  doc.catalog.set(PDFName.of('Outlines'), outlinesRef);

  const stats = applyPdf2Destinations(doc);
  assert.equal(stats.destinations, 3);
  assert.equal(stats.structureDestinations, 3);
  assert.equal(stats.missing, 0);

  const annot = ctx.lookup(annotRef, PDFDict);
  const action = annot.lookup(PDFName.of('A'), PDFDict);
  assert.equal(String(action.get(PDFName.of('S'))), '/GoTo');
  assert.ok(action.get(PDFName.of('SD')) instanceof PDFArray, 'GoTo action carries /SD');
  assert.equal(annot.has(PDFName.of('Dest')), false, 'explicit page /Dest converted to GoTo action');
  const item = ctx.lookup(itemRef, PDFDict);
  assert.ok(item.get(PDFName.of('SD')) instanceof PDFArray, 'outline item carries /SD');
  const child = ctx.lookup(childRef, PDFDict);
  assert.ok(child.get(PDFName.of('SD')) instanceof PDFArray, 'nested child outline item carries /SD');
});

/* -------------------------------------------------------- browser-backed */

test('archive4: PDF/A-4 output passes the validator gate; 4f with attachments', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-pdf2-a4-'));
  try {
    const validatorPath = writeFakeValidator(dir, 'pass.mjs', {});
    const a4 = await convert(path.join(FIXTURES, 'tagged.html'), {
      out: path.join(dir, 'a4.pdf'),
      profile: 'archive4',
      validatorPath,
      title: 'Archive 4 test',
    });
    assert.equal(a4.layout, 'flow');
    assert.equal(a4.pdfa4.applied, true);
    assert.equal(a4.pdfa4.part, '4');
    assert.equal(a4.pdfa4.rev, '2020');
    assert.equal(a4.pdfa4.flavour, '4');
    assert.equal(a4.pdfa4.conformance, null);
    assert.equal(a4.verification.ok, true, JSON.stringify(a4.standardsValidation));
    assert.equal(a4.standardsValidation.ok, true);
    assert.equal(a4.standardsValidation.validator.name, 'veraPDF');
    assert.equal(a4.standardsValidation.validator.version, '1.30.4');
    assert.deepEqual(a4.standardsValidation.claims.map((c) => [c.claim, c.flavour]), [['PDF/A-4', '4']]);
    const facts = inspectTagged(fs.readFileSync(a4.master));
    assert.equal(facts.pdf2Header, true);
    assert.equal(facts.pdfaid, '4');
    assert.equal(facts.pdfaRev, '2020');
    assert.equal(facts.outputIntent, true);

    const a4f = await convert(path.join(FIXTURES, 'tagged.html'), {
      out: path.join(dir, 'a4f.pdf'),
      profile: 'archive4',
      validatorPath,
      title: 'Archive 4f test',
      attachments: [
        { name: 'note.txt', data: 'attached note', mimeType: 'text/plain', description: 'note', afRelationship: 'Supplement' },
      ],
    });
    assert.equal(a4f.pdfa4.conformance, 'F');
    assert.equal(a4f.pdfa4.flavour, '4f');
    assert.equal(a4f.verification.ok, true, JSON.stringify(a4f.standardsValidation));
    assert.deepEqual(a4f.standardsValidation.claims.map((c) => c.claim), ['PDF/A-4f']);
    const front = inspectTagged(fs.readFileSync(a4f.master));
    assert.equal(front.pdfaConformance, 'F');
    assert.equal(front.embeddedFileCount, 1);
    assert.ok(front.afRelationshipCount >= 1);

    const receipt = buildReceipt(a4f, { input: 'tagged.html' });
    assert.equal(receipt.status, 'passed');
    assert.equal(receipt.standards.pdfa4.applied, true);
    assert.equal(receipt.standards.pdfa4.flavour, '4f');
    assert.ok(receipt.checks.some((c) => c.id === 'pdfa4' && c.ok === true));
    const valCheck = receipt.checks.find((c) => c.id === 'standards-validation');
    assert.ok(valCheck && valCheck.ok === true);
    assert.match(valCheck.detail, /veraPDF 1\.30\.4: PDF\/A-4f compliant/);
    assert.equal(buildJsonReport(a4f, { input: 'tagged.html' }).standardsValidation.ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('accessible2: PDF/UA-2 structure, notes, MathML Associated File, combined claims', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-pdf2-ua2-'));
  try {
    const validatorPath = writeFakeValidator(dir, 'pass.mjs', {});
    const src = path.join(dir, 'math.html');
    fs.writeFileSync(
      src,
      '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>UA2 fixture</title>' +
        '<style>body{font:16px sans-serif;max-width:640px;margin:40px auto}</style></head><body>' +
        '<h1>Formula and note</h1>' +
        '<p>The formula below is <math alt="E equals m c squared"><mi>E</mi><mo>=</mo><mi>m</mi><msup><mi>c</mi><mn>2</mn></msup></math>.</p>' +
        '<aside role="doc-footnote" id="n1">A footnote note.</aside>' +
        '</body></html>'
    );
    const ua2 = await convert(src, {
      out: path.join(dir, 'ua2.pdf'),
      profile: 'accessible2',
      validatorPath,
      title: 'UA2 test',
    });
    assert.equal(ua2.layout, 'flow');
    assert.equal(ua2.tagged2.applied, true);
    assert.equal(ua2.standardsValidation.ok, true, JSON.stringify(ua2.standardsValidation));
    assert.deepEqual(ua2.standardsValidation.claims.map((c) => c.claim), ['PDF/UA-2']);
    assert.ok(ua2.standardsValidation.structure.mathml.source >= 1);
    assert.equal(ua2.standardsValidation.structure.mathml.attached, ua2.standardsValidation.structure.mathml.source);
    const facts = inspectTagged(fs.readFileSync(ua2.master));
    assert.equal(facts.pdf2Header, true);
    assert.equal(facts.uaId, '2');
    assert.equal(facts.uaRev, '2024');
    assert.equal(facts.pdf2Namespace, true);
    assert.ok(facts.embeddedFileCount >= 1, 'MathML file embedded');
    assert.ok(facts.afRelationshipCount >= 1);
    assert.ok(facts.associatedFileCount >= 1);

    // Combined PDF/A-4 + PDF/UA-2: both validator flavours must pass.
    const combined = await convert(path.join(FIXTURES, 'tagged.html'), {
      out: path.join(dir, 'combined.pdf'),
      profile: 'archive4',
      tagged2: true,
      validatorPath,
      title: 'Combined test',
    });
    assert.equal(combined.pdfa4.applied, true);
    assert.equal(combined.tagged2.applied, true);
    assert.equal(combined.verification.ok, true, JSON.stringify(combined.standardsValidation));
    assert.equal(combined.standardsValidation.ok, true);
    assert.deepEqual(combined.standardsValidation.claims.map((c) => c.flavour), ['4', 'ua2']);
    const cFacts = inspectTagged(fs.readFileSync(combined.master));
    assert.equal(cFacts.pdf2Header, true);
    assert.equal(cFacts.pdfaid, '4');
    assert.equal(cFacts.uaId, '2');
    assert.equal(cFacts.uaRev, '2024');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('validator gate is fail-closed: non-compliant findings and missing validator fail verification', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-pdf2-gate-'));
  try {
    const failing = writeFakeValidator(dir, 'fail.mjs', { failFlavours: ['ua2'] });
    const bad = await convert(path.join(FIXTURES, 'tagged.html'), {
      out: path.join(dir, 'bad.pdf'),
      profile: 'accessible2',
      validatorPath: failing,
      title: 'Failing gate',
    });
    assert.equal(bad.verification.ok, false);
    assert.equal(bad.standardsValidation.ok, false);
    assert.equal(bad.standardsValidation.validatorOk, false);
    assert.equal(bad.standardsValidation.claims[0].ok, false);
    assert.equal(bad.standardsValidation.findings.length, 1);
    assert.equal(bad.standardsValidation.findings[0].clause, '6.1.2');
    assert.equal(bad.standardsValidation.findings[0].testNumber, '3');
    assert.match(bad.standardsValidation.findings[0].description, /Synthetic failure for ua2/);
    assert.deepEqual(bad.standardsValidation.findings[0].contexts, ['root/document[0]']);
    assert.match(bad.standardsValidation.error, /PDF\/UA-2/);
    assert.ok(fs.existsSync(bad.master), 'artifact is still produced for diagnosis');

    const receipt = buildReceipt(bad, { input: 'tagged.html' });
    assert.equal(receipt.status, 'failed');
    const valCheck = receipt.checks.find((c) => c.id === 'standards-validation');
    assert.equal(valCheck.ok, false);
    assert.equal(receipt.standardsValidation.findings[0].clause, '6.1.2');
    assert.equal(buildJsonReport(bad, { input: 'tagged.html' }).ok, false);

    const missing = await convert(path.join(FIXTURES, 'tagged.html'), {
      out: path.join(dir, 'missing.pdf'),
      profile: 'archive4',
      validatorPath: path.join(dir, 'no-such-verapdf'),
      title: 'Missing validator',
    });
    assert.equal(missing.verification.ok, false);
    assert.equal(missing.standardsValidation.ok, false);
    assert.equal(missing.standardsValidation.validator.version, null);
    assert.match(missing.standardsValidation.error, /validator command not found|PDF\/A-4/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
