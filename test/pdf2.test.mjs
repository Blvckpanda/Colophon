/**
 * pdf2.test.mjs — the PDF 2.0 standards pack (PDF/A-4/4f/4e, PDF/UA-2).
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
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFString } from 'pdf-lib';
import { buildTaggedXmp, applyStandardsTail, inspectTagged } from '../src/tagged.js';
import {
  PDF2_NAMESPACE,
  PDF_A4_PART,
  PDF_A4_REV,
  PDF_A4E_CONFORMANCE,
  PDF_UA2_VERSION,
  PDF_UA2_REV,
  normalizeAttachments,
  normalizePdf2Options,
  normalizeMathMlText,
  normalizeEngineeringModels,
  resolveEngineeringModels,
  setPdf2Header,
  readPdfVersion,
  checkPdf2Structure,
  applyPdf2Destinations,
  inspectEngineeringContent,
} from '../src/pdf2.js';
import {
  parseVersionOutput,
  parseVeraPdfXml,
  validateWithVeraPdf,
  claimsForPdf2,
  buildWindowsBatchCommand,
} from '../src/validator.js';
import { convert } from '../src/pipeline.js';
import { findChromium } from '../src/browser.js';
import { buildReceipt, buildProofSheetPdf } from '../src/receipt.js';
import { buildJsonReport } from '../src/report.js';
import { extractPages } from '../src/verify.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'bin', 'colophon.js');
const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));
const skip = findChromium() ? false : 'Chromium not available';

/* -------------------------------------------------------------- pure XMP */

test('PDF 2.0 XMP: PDF/A-4 vs 4f vs 4e vs PDF/UA-2 vs combined claims', () => {
  const a4 = buildTaggedXmp({ pdfa4: true, pdfa4Conformance: '4' });
  assert.ok(a4.includes(`<pdfaid:part>${PDF_A4_PART}</pdfaid:part>`));
  assert.ok(a4.includes(`<pdfaid:rev>${PDF_A4_REV}</pdfaid:rev>`));
  assert.ok(!a4.includes('<pdfaid:conformance>'), 'base PDF/A-4 omits conformance');
  assert.ok(!a4.includes('pdfuaid'), 'archive-only packet has no UA claim');
  assert.ok(!a4.includes('pdfaExtension'), 'archive-only packet uses predefined schemas only');

  const a4f = buildTaggedXmp({ pdfa4: true, pdfa4Conformance: '4f' });
  assert.ok(a4f.includes('<pdfaid:conformance>F</pdfaid:conformance>'));

  const a4e = buildTaggedXmp({ pdfa4: true, pdfa4Conformance: '4e' });
  assert.ok(a4e.includes(`<pdfaid:part>${PDF_A4_PART}</pdfaid:part>`));
  assert.ok(a4e.includes(`<pdfaid:rev>${PDF_A4_REV}</pdfaid:rev>`));
  assert.ok(a4e.includes(`<pdfaid:conformance>${PDF_A4E_CONFORMANCE}</pdfaid:conformance>`));
  assert.ok(!a4e.includes('pdfuaid'), '4e-only packet has no UA claim');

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

  const combined4e = buildTaggedXmp({ pdfa4: true, pdfa4Conformance: '4e', tagged2: true });
  assert.ok(combined4e.includes('<pdfaid:conformance>E</pdfaid:conformance>'));
  assert.ok(combined4e.includes('pdfaExtension:schemas'));
});

/* ----------------------------------------------------- options/attachments */

test('normalizePdf2Options: claims, conflicts, 4f/4e selection, attachment rules', () => {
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

  const engineering = normalizePdf2Options({
    pdfa4: true,
    pdfa4Conformance: '4e',
    attachments: [{ name: 'model.step', data: 'ISO-10303-21;', mimeType: 'model/step', afRelationship: 'Source' }],
  });
  assert.equal(engineering.pdfa4, true);
  assert.equal(engineering.pdfa4Conformance, '4e');
  assert.equal(engineering.attachments.length, 1);
  assert.equal(engineering.attachments[0].afRelationship, 'Source');
  assert.equal(normalizePdf2Options({ pdfa4: true, pdfa4Conformance: '4e' }).attachments.length, 0);

  assert.throws(() => normalizePdf2Options({ pdfa: true, pdfa4: true }), /pdfa and pdfa4 cannot combine/);
  assert.throws(
    () => normalizePdf2Options({ pdfa: true, pdfa4: true, pdfa4Conformance: '4e' }),
    /pdfa and pdfa4 cannot combine/
  );
  assert.throws(() => normalizePdf2Options({ tagged: true, tagged2: true }), /tagged and tagged2 cannot combine/);
  assert.throws(() => normalizePdf2Options({ tagged: true, pdfa4: true }), /pdfa4 cannot combine with tagged/);
  assert.throws(
    () => normalizePdf2Options({ tagged: true, pdfa4: true, pdfa4Conformance: '4e' }),
    /pdfa4 cannot combine with tagged/
  );
  assert.throws(() => normalizePdf2Options({ pdfa: true, tagged2: true }), /pdfa .* cannot combine with tagged2/);
  assert.throws(() => normalizePdf2Options({ pdfa4Conformance: '4f' }), /requires pdfa4/);
  assert.throws(() => normalizePdf2Options({ pdfa4Conformance: '4e' }), /requires pdfa4/);
  assert.throws(() => normalizePdf2Options({ pdfa4: true, pdfa4Conformance: '4x' }), /'4', '4e' or '4f'/);
  assert.throws(() => normalizePdf2Options({ attachments: [{ name: 'a.txt', data: 'x' }] }), /require pdfa4 or tagged2/);
  assert.throws(
    () => normalizePdf2Options({ pdfa4: true, pdfa4Conformance: '4', attachments: [{ name: 'a.txt', data: 'x' }] }),
    /pdfa4Conformance '4f'/
  );
  // Combined claims are allowed here; the validator gate decides if they pass.
  const combined = normalizePdf2Options({ pdfa4: true, tagged2: true });
  assert.equal(combined.pdfa4, true);
  assert.equal(combined.tagged2, true);
  const combined4e = normalizePdf2Options({ pdfa4: true, pdfa4Conformance: '4e', tagged2: true });
  assert.equal(combined4e.pdfa4Conformance, '4e');
  assert.equal(combined4e.tagged2, true);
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
  assert.throws(
    () => normalizeAttachments(Array.from({ length: 65 }, (_, i) => ({ name: `f${i}.txt`, data: 'x' }))),
    /at most 64 files/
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

    assert.deepEqual(claimsForPdf2({ pdfa4: true, pdfa4Conformance: '4e' }), [
      { claim: 'PDF/A-4e', flavour: '4e' },
    ]);
    assert.deepEqual(
      claimsForPdf2({ pdfa4: true, pdfa4Conformance: '4e', tagged2: true }).map((c) => c.flavour),
      ['4e', 'ua2']
    );
    const engineeringPass = validateWithVeraPdf(
      file,
      claimsForPdf2({ pdfa4: true, pdfa4Conformance: '4e' }),
      { validatorPath: pass }
    );
    assert.equal(engineeringPass.ok, true);
    assert.deepEqual(engineeringPass.claims.map((c) => [c.claim, c.flavour]), [['PDF/A-4e', '4e']]);
    const failing4e = writeFakeValidator(dir, 'fail4e.mjs', { failFlavours: ['4e'] });
    const bad4e = validateWithVeraPdf(
      file,
      claimsForPdf2({ pdfa4: true, pdfa4Conformance: '4e' }),
      { validatorPath: failing4e }
    );
    assert.equal(bad4e.ok, false);
    assert.equal(bad4e.claims[0].claim, 'PDF/A-4e');
    assert.equal(bad4e.claims[0].flavour, '4e');
    assert.match(bad4e.error, /PDF\/A-4e/);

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

test('pdfa4e tail: conformance E, engineering Associated File relationship and preflight', async () => {
  const doc = await PDFDocument.create();
  doc.setTitle('Will be stripped for PDF/A-4e');
  doc.addPage([595.28, 841.89]);
  const tail = applyStandardsTail(doc, {
    pdfa4: true,
    pdfa4Conformance: '4e',
    title: 'Synthetic 4e',
    attachments: normalizeAttachments([
      {
        name: 'model.u3d',
        data: 'model-bytes',
        mimeType: 'model/u3d',
        description: 'engineering model',
        afRelationship: 'Source',
      },
    ]),
  });
  assert.equal(tail.pdf2.attachments, 1);
  assert.equal(doc.context.trailerInfo.Info, undefined, 'PDF/A-4e omits trailer /Info without /PieceInfo');
  const preflight = checkPdf2Structure(doc, { pdfa4: true, pdfa4Conformance: '4e' }, {
    tail: tail.pdf2,
    destinations: null,
  });
  assert.equal(preflight.ok, true, JSON.stringify(preflight.findings));
  assert.equal(preflight.structure.embeddedFiles.count, 1);
  assert.equal(preflight.structure.embeddedFiles.files[0].afRelationship, 'Source');
  assert.ok(preflight.structure.embeddedFiles.files[0].valid);
  assert.deepEqual(preflight.structure.engineering, { streams: [], annotations: [], issues: [] });

  const saved = setPdf2Header(await doc.save({ useObjectStreams: false, updateMetadata: false }));
  const facts = inspectTagged(saved);
  assert.equal(facts.pdf2Header, true);
  assert.equal(facts.pdfaid, '4');
  assert.equal(facts.pdfaRev, '2020');
  assert.equal(facts.pdfaConformance, 'E');
  assert.equal(facts.outputIntent, true);
  assert.equal(facts.embeddedFileCount, 1);
  assert.ok(facts.afRelationshipCount >= 1);
  const text = Buffer.from(saved).toString('latin1');
  assert.match(text, /\/AFRelationship\s*\/Source/);
  assert.match(text, /\/Subtype\s*\/model#2Fu3d/);
});

test('pdfa4e preflight: wrong conformance, invalid AFRelationship and illegal engineering content fail', async () => {
  const wrong = await PDFDocument.create();
  wrong.addPage([200, 200]);
  applyStandardsTail(wrong, { pdfa4: true, pdfa4Conformance: '4f', title: 'Wrong conformance' });
  const wrongPreflight = checkPdf2Structure(wrong, { pdfa4: true, pdfa4Conformance: '4e' }, {});
  assert.ok(
    wrongPreflight.findings.some((f) => f.code === 'xmp-pdfa4e-conformance'),
    JSON.stringify(wrongPreflight.findings)
  );

  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  const ctx = doc.context;
  const tail = applyStandardsTail(doc, {
    pdfa4: true,
    pdfa4Conformance: '4e',
    title: 'Engineering checks',
    attachments: normalizeAttachments([
      { name: 'model.step', data: 'ISO-10303-21;', mimeType: 'model/step', afRelationship: 'Source' },
    ]),
  });
  for (const [, obj] of ctx.enumerateIndirectObjects()) {
    const dict = obj instanceof PDFDict ? obj : obj && obj.dict instanceof PDFDict ? obj.dict : null;
    if (dict && String(dict.get(PDFName.of('Type'))) === '/Filespec') {
      dict.set(PDFName.of('AFRelationship'), PDFName.of('Bogus'));
    }
  }
  ctx.register(ctx.obj({ Type: '3D', Subtype: 'Bogus' }));
  page.node.set(PDFName.of('Annots'), ctx.obj([
    ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Sound', Rect: [0, 0, 10, 10] })),
    ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Projection', Rect: [0, 0, 10, 10] })),
  ]));
  const preflight = checkPdf2Structure(doc, { pdfa4: true, pdfa4Conformance: '4e' }, { tail: tail.pdf2 });
  const rules = preflight.findings.map((f) => `${f.code}: ${f.description}`).join('\n');
  assert.equal(preflight.ok, false);
  assert.match(rules, /invalid AFRelationship \(got Bogus\)/);
  assert.match(rules, /3D stream Subtype must be U3D or PRC/);
  assert.match(rules, /annotation subtype Sound is not permitted in PDF\/A-4e/);
  assert.doesNotMatch(rules, /Projection is not permitted/);
  assert.ok(preflight.structure.engineering.annotations.includes('Projection'));
  assert.deepEqual(inspectEngineeringContent(doc).streams, ['Bogus']);
});

test('engineering models: format validation and local resolution are fail-closed', () => {
  const base64 = Buffer.from('U3D-model').toString('base64');
  const normalized = normalizeEngineeringModels([
    { name: 'pump.u3d', data: base64, description: 'Pump assembly' },
    { name: 'valve.prc', bytes: Buffer.from('PRC-model') },
  ]);
  assert.deepEqual(normalized.map((m) => [m.name, m.subtype, m.mimeType]), [
    ['pump.u3d', 'U3D', 'model/u3d'],
    ['valve.prc', 'PRC', 'application/vnd.prc'],
  ]);
  assert.equal(normalized[0].description, 'Pump assembly');
  assert.throws(
    () => normalizeEngineeringModels([{ name: 'part.step', bytes: Buffer.from('ISO-10303-21;') }]),
    /Unsupported engineering model format.*\.u3d or \.prc/
  );
  assert.throws(
    () => normalizeEngineeringModels([{ name: 'empty.u3d', bytes: Buffer.alloc(0) }]),
    /is empty/
  );
  assert.throws(
    () => normalizeEngineeringModels([
      { name: 'same.u3d', bytes: Buffer.from('a') },
      { name: 'same.u3d', bytes: Buffer.from('b') },
    ]),
    /unique names/
  );

  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-models-'));
  try {
    const srcDir = path.join(parent, 'src');
    fs.mkdirSync(path.join(srcDir, 'models'), { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'pump.u3d'), Buffer.from('U3D-file'));
    fs.writeFileSync(path.join(srcDir, 'models', 'valve.prc'), Buffer.from('PRC-file'));
    fs.writeFileSync(path.join(parent, 'outside.u3d'), Buffer.from('outside'));
    const resolved = resolveEngineeringModels(
      [
        { src: 'pump.u3d', description: 'Pump assembly' },
        { src: 'models/valve.prc', description: 'Valve body' },
      ],
      { baseDir: srcDir }
    );
    assert.deepEqual(resolved.map((m) => [m.name, m.subtype]), [
      ['pump.u3d', 'U3D'],
      ['valve.prc', 'PRC'],
    ]);
    assert.deepEqual(Buffer.from(resolved[0].bytes), Buffer.from('U3D-file'));
    assert.equal(resolved[0].description, 'Pump assembly');

    const inline = resolveEngineeringModels([
      { name: 'inline.prc', data: Buffer.from('PRC-inline').toString('base64') },
    ]);
    assert.equal(inline[0].subtype, 'PRC');
    assert.deepEqual(Buffer.from(inline[0].bytes), Buffer.from('PRC-inline'));

    assert.throws(
      () => resolveEngineeringModels([{ src: 'part.step' }], { baseDir: srcDir }),
      /Unsupported engineering model format "\.step".*\.u3d or \.prc/
    );
    assert.throws(
      () => resolveEngineeringModels([{ src: 'missing.u3d' }], { baseDir: srcDir }),
      /not found in the source document directory/
    );
    assert.throws(
      () => resolveEngineeringModels([{ src: '../outside.u3d' }], { baseDir: srcDir }),
      /outside the source document directory/
    );
    // Out-of-directory paths must fail with confinement error before stat (no existence/size oracle).
    assert.throws(
      () => resolveEngineeringModels([{ src: '../does-not-exist.u3d' }], { baseDir: srcDir }),
      /outside the source document directory/
    );
    fs.writeFileSync(path.join(parent, 'empty-outside.u3d'), Buffer.alloc(0));
    assert.throws(
      () => resolveEngineeringModels([{ src: '../empty-outside.u3d' }], { baseDir: srcDir }),
      /outside the source document directory/
    );
    assert.throws(
      () => resolveEngineeringModels([{ src: 'pump.u3d' }]),
      /requires a local HTML input/
    );
    assert.throws(
      () => resolveEngineeringModels([{ src: 'pump.u3d' }], { baseDir: srcDir, maxBytes: 3 }),
      /larger than 3 bytes/
    );
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test('pdfa4e engineering models: 3D stream, annotation /3DD, /AF Source and preflight', async () => {
  const build = async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 300]);
    const tail = applyStandardsTail(doc, {
      pdfa4: true,
      pdfa4Conformance: '4e',
      title: '3D engineering models',
      sourceFeatures: {
        math: [],
        notes: [],
        models: [
          { name: 'pump.u3d', bytes: Buffer.from('U3D-model-bytes'), description: 'Pump assembly' },
          { name: 'valve.prc', data: Buffer.from('PRC-model-bytes').toString('base64'), description: 'Valve body' },
        ],
      },
    });
    return { doc, page, tail };
  };
  const { doc, page, tail } = await build();
  assert.deepEqual(tail.pdf2.engineeringModels, ['pump.u3d', 'valve.prc']);
  const engineering = inspectEngineeringContent(doc);
  assert.deepEqual(engineering.streams, ['U3D', 'PRC']);
  assert.equal(engineering.annotations.filter((s) => s === '3D').length, 2);
  assert.deepEqual(engineering.issues, []);
  const preflight = checkPdf2Structure(doc, { pdfa4: true, pdfa4Conformance: '4e' }, { tail: tail.pdf2 });
  assert.equal(preflight.ok, true, JSON.stringify(preflight.findings));
  assert.deepEqual(preflight.structure.engineering.streams, ['U3D', 'PRC']);
  assert.equal(preflight.structure.engineering.issues.length, 0);
  assert.equal(preflight.structure.embeddedFiles.files.filter((f) => f.afRelationship === 'Source').length, 2);

  const annots = page.node.Annots();
  assert.equal(annots.size(), 2);
  for (let i = 0; i < annots.size(); i++) {
    const annot = doc.context.lookup(annots.get(i), PDFDict);
    assert.equal(String(annot.get(PDFName.of('Subtype'))), '/3D');
    const dd = annot.get(PDFName.of('3DD'));
    assert.ok(dd instanceof PDFRef, '3D annotation carries /3DD stream reference');
    const stream = doc.context.lookup(dd);
    assert.ok(stream && stream.dict, '/3DD resolves to a stream');
    assert.equal(String(stream.dict.get(PDFName.of('Type'))), '/3D');
    assert.ok(['/U3D', '/PRC'].includes(String(stream.dict.get(PDFName.of('Subtype')))));
    const af = annot.lookup(PDFName.of('AF'), PDFArray);
    assert.ok(af && af.size() === 1, '3D annotation carries /AF');
    const spec = doc.context.lookup(af.get(0), PDFDict);
    assert.equal(String(spec.get(PDFName.of('AFRelationship'))), '/Source');
    assert.ok(annot.has(PDFName.of('AP')), '3D annotation carries an appearance dictionary');
  }
  const saved = setPdf2Header(await doc.save({ useObjectStreams: false, updateMetadata: false }));
  const text = Buffer.from(saved).toString('latin1');
  assert.match(text, /\/Type\s*\/3D\b/);
  assert.match(text, /\/Subtype\s*\/U3D\b/);
  assert.match(text, /\/Subtype\s*\/PRC\b/);
  assert.match(text, /\/Subtype\s*\/3D\b/);
  assert.match(text, /\/3DD\s+\d+\s+0\s+R/);
  assert.match(text, /\/AFRelationship\s*\/Source/);
  assert.match(text, /\/AF\s*\[/);
  assert.match(text, /\/F\s+4\b/);

  const second = await build();
  const savedSecond = setPdf2Header(
    await second.doc.save({ useObjectStreams: false, updateMetadata: false })
  );
  assert.deepEqual(saved, savedSecond, '3D annotation output is deterministic');

  const bad = await PDFDocument.create();
  const badPage = bad.addPage([200, 200]);
  const badCtx = bad.context;
  const badTail = applyStandardsTail(bad, { pdfa4: true, pdfa4Conformance: '4e', title: 'Bad 3D' });
  badPage.node.set(PDFName.of('Annots'), badCtx.obj([
    badCtx.register(badCtx.obj({ Type: 'Annot', Subtype: '3D', Rect: [0, 0, 10, 10] })),
  ]));
  const badPreflight = checkPdf2Structure(bad, { pdfa4: true, pdfa4Conformance: '4e' }, { tail: badTail.pdf2 });
  const rules = badPreflight.findings.map((f) => f.description).join('; ');
  assert.match(rules, /3D annotation is missing a \/3DD 3D stream/);
  assert.match(rules, /3D annotation is missing an Associated File with AFRelationship \/Source/);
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

test('archive4e: engineering profile passes the 4e gate and records claim/verdict', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-pdf2-a4e-'));
  try {
    const validatorPath = writeFakeValidator(dir, 'pass.mjs', {});
    const src = path.join(dir, 'engineering.html');
    fs.writeFileSync(
      src,
      '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>4e fixture</title>' +
        '<style>body{font:16px sans-serif;margin:40px}</style></head><body>' +
        '<h1>Engineering package</h1><p>Drawing and model reference.</p></body></html>'
    );
    const a4e = await convert(src, {
      out: path.join(dir, 'a4e.pdf'),
      profile: 'archive4e',
      validatorPath,
      title: 'Engineering 4e test',
      attachments: [
        {
          name: 'model.step',
          data: 'ISO-10303-21;',
          mimeType: 'model/step',
          description: 'engineering model',
          afRelationship: 'Source',
        },
      ],
    });
    assert.equal(a4e.layout, 'flow');
    assert.equal(a4e.pdfa4.applied, true);
    assert.equal(a4e.pdfa4.claim, 'PDF/A-4e');
    assert.equal(a4e.pdfa4.part, '4');
    assert.equal(a4e.pdfa4.rev, '2020');
    assert.equal(a4e.pdfa4.conformance, 'E');
    assert.equal(a4e.pdfa4.flavour, '4e');
    assert.equal(a4e.verification.ok, true, JSON.stringify(a4e.standardsValidation));
    assert.equal(a4e.standardsValidation.ok, true);
    assert.equal(a4e.standardsValidation.validator.name, 'veraPDF');
    assert.equal(a4e.standardsValidation.validator.version, '1.30.4');
    assert.deepEqual(
      a4e.standardsValidation.claims.map((c) => [c.claim, c.flavour]),
      [['PDF/A-4e', '4e']]
    );
    assert.equal(a4e.standardsValidation.structure.engineering.issues.length, 0);
    const facts = inspectTagged(fs.readFileSync(a4e.master));
    assert.equal(facts.pdf2Header, true);
    assert.equal(facts.pdfaid, '4');
    assert.equal(facts.pdfaRev, '2020');
    assert.equal(facts.pdfaConformance, 'E');
    assert.equal(facts.outputIntent, true);
    assert.ok(facts.embeddedFileCount >= 1);
    assert.ok(facts.afRelationshipCount >= 1);
    const text = fs.readFileSync(a4e.master).toString('latin1');
    assert.match(text, /\/AFRelationship\s*\/Source/);

    const receipt = buildReceipt(a4e, { input: 'engineering.html' });
    assert.equal(receipt.status, 'passed');
    assert.equal(receipt.standards.pdfa4.claim, 'PDF/A-4e');
    assert.equal(receipt.standards.pdfa4.applied, true);
    assert.equal(receipt.standards.pdfa4.conformance, 'E');
    assert.equal(receipt.standards.pdfa4.flavour, '4e');
    const pdfa4Check = receipt.checks.find((c) => c.id === 'pdfa4');
    assert.ok(pdfa4Check && pdfa4Check.ok === true);
    assert.match(pdfa4Check.detail, /PDF\/A-4e identified/);
    const valCheck = receipt.checks.find((c) => c.id === 'standards-validation');
    assert.ok(valCheck && valCheck.ok === true);
    assert.match(valCheck.detail, /veraPDF 1\.30\.4: PDF\/A-4e compliant/);
    assert.equal(buildJsonReport(a4e, { input: 'engineering.html' }).standardsValidation.ok, true);

    const proofBytes = await buildProofSheetPdf(receipt);
    const proof = path.join(dir, 'a4e-proof.pdf');
    fs.writeFileSync(proof, proofBytes);
    const proofText = (await extractPages(proof)).join(' ');
    assert.match(proofText, /PDF\/A-4e output/);
    assert.match(proofText, /veraPDF 1\.30\.4: PDF\/A-4e compliant/);

    const modelPath = path.join(dir, 'part.step');
    fs.writeFileSync(modelPath, 'ISO-10303-21;');
    const cli = spawnSync(
      process.execPath,
      [
        CLI,
        src,
        '--flow',
        '--pdfa4e',
        '--attach',
        modelPath,
        '--validator',
        validatorPath,
        '--title',
        'CLI 4e',
        '-o',
        path.join(dir, 'cli-a4e.pdf'),
      ],
      { encoding: 'utf8' }
    );
    assert.equal(cli.status, 0, cli.stderr);
    const cliFacts = inspectTagged(fs.readFileSync(path.join(dir, 'cli-a4e.pdf')));
    assert.equal(cliFacts.pdfaConformance, 'E');
    assert.ok(cliFacts.embeddedFileCount >= 1);
    assert.match(fs.readFileSync(path.join(dir, 'cli-a4e.pdf')).toString('latin1'), /\/AFRelationship\s*\/Source/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('archive4e validator gate is fail-closed: 4e non-compliance fails verification', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-pdf2-gate4e-'));
  try {
    const failing = writeFakeValidator(dir, 'fail4e.mjs', { failFlavours: ['4e'] });
    const bad = await convert(path.join(FIXTURES, 'tagged.html'), {
      out: path.join(dir, 'bad4e.pdf'),
      profile: 'archive4e',
      validatorPath: failing,
      title: 'Failing 4e gate',
    });
    assert.equal(bad.verification.ok, false);
    assert.equal(bad.standardsValidation.ok, false);
    assert.equal(bad.standardsValidation.claims[0].claim, 'PDF/A-4e');
    assert.equal(bad.standardsValidation.claims[0].flavour, '4e');
    assert.match(bad.standardsValidation.error, /PDF\/A-4e/);
    const receipt = buildReceipt(bad, { input: 'tagged.html' });
    assert.equal(receipt.status, 'failed');
    assert.equal(receipt.standards.pdfa4.claim, 'PDF/A-4e');
    assert.equal(receipt.checks.find((c) => c.id === 'standards-validation').ok, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('archive4e: source data-engineering-model embeds local U3D/PRC 3D annotations', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-pdf2-3d-'));
  try {
    const validatorPath = writeFakeValidator(dir, 'pass.mjs', {});
    fs.writeFileSync(path.join(dir, 'pump.u3d'), Buffer.from('U3D\0fixture-model'));
    fs.mkdirSync(path.join(dir, 'models'));
    fs.writeFileSync(path.join(dir, 'models', 'valve.prc'), Buffer.from('PRC\0fixture-model'));
    const src = path.join(dir, 'engineering3d.html');
    fs.writeFileSync(
      src,
      '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>3D fixture</title>' +
        '<style>body{font:16px sans-serif;margin:40px}figure{margin:24px 0}</style></head><body>' +
        '<h1>Engineering package</h1><p>Pump and valve models.</p>' +
        '<figure data-engineering-model="pump.u3d" data-engineering-description="Pump assembly">' +
        '<figcaption>Pump assembly (U3D)</figcaption></figure>' +
        '<figure data-engineering-model="models/valve.prc"><figcaption>Valve body (PRC)</figcaption></figure>' +
        '</body></html>'
    );
    const result = await convert(src, {
      out: path.join(dir, 'engineering3d.pdf'),
      profile: 'archive4e',
      validatorPath,
      title: 'Engineering 3D test',
    });
    assert.equal(result.layout, 'flow');
    assert.equal(result.pdfa4.claim, 'PDF/A-4e');
    assert.equal(result.verification.ok, true, JSON.stringify(result.standardsValidation));
    assert.equal(result.standardsValidation.ok, true);
    const engineering = result.standardsValidation.structure.engineering;
    assert.deepEqual(engineering.streams, ['U3D', 'PRC']);
    assert.equal(engineering.annotations.filter((s) => s === '3D').length, 2);
    assert.equal(engineering.issues.length, 0);
    const bytes = fs.readFileSync(result.master);
    const facts = inspectTagged(bytes);
    assert.equal(facts.pdf2Header, true);
    assert.equal(facts.pdfaConformance, 'E');
    assert.ok(facts.embeddedFileCount >= 2);
    const text = bytes.toString('latin1');
    assert.match(text, /\/Type\s*\/3D\b/);
    assert.match(text, /\/Subtype\s*\/U3D\b/);
    assert.match(text, /\/Subtype\s*\/PRC\b/);
    assert.match(text, /\/Subtype\s*\/3D\b/);
    assert.match(text, /\/3DD\s+\d+\s+0\s+R/);
    assert.ok((text.match(/\/AFRelationship\s*\/Source/g) || []).length >= 2);
    assert.match(text, /\/AP\b/);

    const badSrc = path.join(dir, 'unsupported.html');
    fs.writeFileSync(
      badSrc,
      '<!DOCTYPE html><html><body><figure data-engineering-model="part.step">Part</figure></body></html>'
    );
    fs.writeFileSync(path.join(dir, 'part.step'), 'ISO-10303-21;');
    await assert.rejects(
      () => convert(badSrc, { out: path.join(dir, 'bad.pdf'), profile: 'archive4e', validatorPath }),
      /Unsupported engineering model format "\.step".*\.u3d or \.prc/
    );

    const missingSrc = path.join(dir, 'missing.html');
    fs.writeFileSync(
      missingSrc,
      '<!DOCTYPE html><html><body><figure data-engineering-model="missing.u3d">Missing</figure></body></html>'
    );
    await assert.rejects(
      () => convert(missingSrc, { out: path.join(dir, 'missing.pdf'), profile: 'archive4e', validatorPath }),
      /not found in the source document directory/
    );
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

test('validator Windows batch command builder quotes spaces/quotes and rejects control or percent chars', () => {
  const cmd = buildWindowsBatchCommand('C:\\tools with spaces\\verapdf.bat', [
    '-f',
    '4e',
    '--format',
    'xml',
    'C:\\my docs\\a "quoted".pdf',
  ]);
  assert.ok(cmd.spawnArgs.slice(0, 4).join(' ') === '/d /v:off /s /c');
  assert.equal(
    cmd.spawnArgs[4],
    '""C:\\tools with spaces\\verapdf.bat" "-f" "4e" "--format" "xml" "C:\\my docs\\a ""quoted"".pdf""'
  );
  assert.throws(() => buildWindowsBatchCommand('verapdf.bat', ['bad\narg']), /control or percent/);
  assert.throws(() => buildWindowsBatchCommand('verapdf.bat', ['bad\rarg']), /control or percent/);
  assert.throws(() => buildWindowsBatchCommand('verapdf.bat', ['bad\0arg']), /control or percent/);
  assert.throws(() => buildWindowsBatchCommand('verapdf.bat', ['%PATH%']), /control or percent/);
});
