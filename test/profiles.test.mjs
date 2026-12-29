/**
 * profiles.test.mjs — pure tests for the contract profiles (`--profile`).
 *
 * Profiles bundle only what defines a PDF contract (layout + standards), and
 * compose with document presets. Explicit options must always win. No browser
 * is needed: these are table lookups and nullish merges.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { PROFILES, PROFILE_NAMES, profileDefaults, applyProfile } from '../src/profiles.js';
import { applyPreset } from '../src/presets.js';

test('profiles: the known set is web, document, accessible, archive, archive4, archive4e, accessible2, print and einvoice', () => {
  assert.deepEqual(PROFILE_NAMES, [
    'web',
    'document',
    'accessible',
    'archive',
    'archive4',
    'archive4e',
    'accessible2',
    'print',
    'einvoice',
  ]);
  assert.deepEqual(PROFILES.web, {});
  assert.deepEqual(PROFILES.document, { flow: true, pageNumbers: true });
  assert.deepEqual(PROFILES.accessible, { flow: true, tagged: true });
  assert.deepEqual(PROFILES.archive, { flow: true, pdfa: true });
  assert.deepEqual(PROFILES.archive4, { flow: true, pdfa4: true });
  assert.deepEqual(PROFILES.archive4e, { flow: true, pdfa4: true, pdfa4Conformance: '4e' });
  assert.deepEqual(PROFILES.accessible2, { flow: true, tagged2: true });
  assert.deepEqual(PROFILES.print, {
    flow: true,
    print: true,
    pdfx: 'X-4',
    bleed: 0.125,
    cropMarks: true,
  });
  assert.deepEqual(PROFILES.einvoice, { flow: true, einvoice: true });
});

test('profiles: defaults are copies, not shared mutable state', () => {
  const a = profileDefaults('accessible');
  a.flow = false;
  assert.equal(PROFILES.accessible.flow, true);
});

test('profiles: explicit options win over profile defaults', () => {
  const merged = applyProfile('accessible', { flow: false, tagged: false });
  assert.equal(merged.flow, false);
  assert.equal(merged.tagged, false);
  assert.equal(merged.profile, 'accessible');
});

test('profiles: no profile leaves the options object untouched', () => {
  const opts = { flow: true };
  assert.equal(applyProfile(undefined, opts), opts);
  assert.equal(applyProfile('', opts), opts);
});

test('profiles: unknown profile names throw a helpful error', () => {
  assert.throws(() => profileDefaults('pdfx'), /unknown profile "pdfx"/);
  assert.throws(() => applyProfile('nope', {}), /web, document, accessible, archive/);
});

test('profiles compose with presets: book furniture + accessible contract', () => {
  const preset = applyPreset('book', {});
  const merged = applyProfile('accessible', preset);
  assert.equal(merged.flow, true);
  assert.equal(merged.pageNumbers, true);
  assert.equal(merged.toc, true);
  assert.equal(merged.tagged, true);
  assert.equal(merged.profile, 'accessible');
});

test('profiles: accessible and archive are separate claims (both flags checked by the CLI)', () => {
  assert.equal(applyProfile('accessible', {}).tagged, true);
  assert.equal(applyProfile('accessible', {}).pdfa, undefined);
  assert.equal(applyProfile('archive', {}).pdfa, true);
  assert.equal(applyProfile('archive', {}).tagged, undefined);
});

test('profiles: the PDF 2.0 profiles bundle their validator-gated claims', () => {
  const a4 = applyProfile('archive4', {});
  assert.equal(a4.flow, true);
  assert.equal(a4.pdfa4, true);
  assert.equal(a4.tagged, undefined);
  const a4e = applyProfile('archive4e', {});
  assert.equal(a4e.flow, true);
  assert.equal(a4e.pdfa4, true);
  assert.equal(a4e.pdfa4Conformance, '4e');
  assert.equal(a4e.tagged, undefined);
  const ua2 = applyProfile('accessible2', {});
  assert.equal(ua2.flow, true);
  assert.equal(ua2.tagged2, true);
  assert.equal(ua2.pdfa, undefined);
  // Explicit flags still compose: archive4 + tagged2 is the allowed combined pair.
  const combined = applyProfile('archive4', { tagged2: true });
  assert.equal(combined.pdfa4, true);
  assert.equal(combined.tagged2, true);
  assert.equal(combined.profile, 'archive4');
  // Explicit options win over the archive4e profile default.
  const overridden = applyProfile('archive4e', { pdfa4Conformance: '4f' });
  assert.equal(overridden.pdfa4Conformance, '4f');
});

test('profiles: print and einvoice bundle their standards contracts', () => {
  const print = applyProfile('print', {});
  assert.equal(print.flow, true);
  assert.equal(print.print, true);
  assert.equal(print.pdfx, 'X-4');
  assert.equal(print.bleed, 0.125);
  assert.equal(print.cropMarks, true);
  // Explicit flags win over the print defaults.
  const x6 = applyProfile('print', { pdfx: 'X-6', bleed: 0, cropMarks: false });
  assert.equal(x6.pdfx, 'X-6');
  assert.equal(x6.bleed, 0);
  assert.equal(x6.cropMarks, false);
  const einvoice = applyProfile('einvoice', {});
  assert.equal(einvoice.flow, true);
  assert.equal(einvoice.einvoice, true);
  assert.equal(einvoice.print, undefined);
});
