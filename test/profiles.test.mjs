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

test('profiles: the known set is web, document, accessible and archive', () => {
  assert.deepEqual(PROFILE_NAMES, ['web', 'document', 'accessible', 'archive']);
  assert.deepEqual(PROFILES.web, {});
  assert.deepEqual(PROFILES.document, { flow: true, pageNumbers: true });
  assert.deepEqual(PROFILES.accessible, { flow: true, tagged: true });
  assert.deepEqual(PROFILES.archive, { flow: true, pdfa: true });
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
