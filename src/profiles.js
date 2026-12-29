/**
 * profiles.js — `--profile web|document|accessible|archive|archive4|archive4e|accessible2|print|einvoice`.
 *
 * A profile is a CONTRACT about what kind of PDF the caller needs, not a
 * layout style. It bundles only the flags that define that contract:
 *
 *   web          no extra claim — the default layout (section or auto)
 *   document     flowing prose with page numbers
 *   accessible   flowing, tagged output (the PDF/UA-1-shaped tail)
 *   archive      flowing, PDF/A-2b-shaped output
 *   accessible2  flowing, PDF/UA-2 (PDF 2.0) — validator-gated, fail-closed
 *   archive4     flowing, PDF/A-4 / 4f (PDF 2.0) — validator-gated, fail-closed
 *   archive4e    flowing, PDF/A-4e engineering (PDF 2.0) — validator-gated,
 *                fail-closed (pdfaid:conformance E, engineering Associated Files)
 *   print        flowing, PDF/X-4 print output: bleed, crop marks, GTS_PDFX
 *                output intent, spot colors, preflight (PDF/X-6 via --pdfx)
 *   einvoice     flowing, Factur-X / ZUGFeRD e-invoice on the PDF/A-3b
 *                archival path — validator-gated (veraPDF 3b + Mustangproject)
 *
 * Document furniture (book TOCs, contract footers, invoice margins) belongs
 * to presets (`--preset`). The two compose: a contract rendered as a book is
 * `--preset book --profile accessible`. Explicit flags always win over both.
 *
 * `accessible` and `archive` are separate profiles on purpose: at the pinned
 * Chromium/validator build the two PDF 1.7 identification claims cannot share
 * one XMP packet, so silently combining them would promise a PDF that no
 * longer passes either claim. The PDF 2.0 pair (`archive4`/`archive4e` +
 * `tagged2`) may combine; the conversion only passes its gate when both
 * validators pass.
 * `print` and `einvoice` are separate standards contracts too (PDF/X vs
 * Factur-X PDF/A-3b) and cannot share one output.
 */

export const PROFILES = {
  web: {},
  document: { flow: true, pageNumbers: true },
  accessible: { flow: true, tagged: true },
  archive: { flow: true, pdfa: true },
  archive4: { flow: true, pdfa4: true },
  archive4e: { flow: true, pdfa4: true, pdfa4Conformance: '4e' },
  accessible2: { flow: true, tagged2: true },
  print: { flow: true, print: true, pdfx: 'X-4', bleed: 0.125, cropMarks: true },
  einvoice: { flow: true, einvoice: true },
};

export const PROFILE_NAMES = Object.keys(PROFILES);

/**
 * Resolve a profile name into option defaults.
 * @param {string} name
 * @returns {object} defaults to merge UNDER explicit options; {} for 'web'
 */
export function profileDefaults(name) {
  const profile = PROFILES[name];
  if (!profile) {
    throw new Error(`unknown profile "${name}" (known profiles: ${PROFILE_NAMES.join(', ')})`);
  }
  return { ...profile };
}

/**
 * Fold a profile over user options. Explicit user values always win, via the
 * `??` chain, so `flow: false` from an explicit `--layout deck` is never
 * clobbered by a profile default.
 * @param {string} name profile name ('' | undefined = no profile)
 * @param {object} [options] explicit user options
 * @returns {object} merged options
 */
export function applyProfile(name, options = {}) {
  if (!name) return options;
  const defaults = profileDefaults(name);
  const merged = { ...options };
  for (const [k, v] of Object.entries(defaults)) {
    merged[k] = merged[k] ?? v;
  }
  merged.profile = name;
  return merged;
}
