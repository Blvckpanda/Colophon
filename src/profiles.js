/**
 * profiles.js — `--profile web|document|accessible|archive`.
 *
 * A profile is a CONTRACT about what kind of PDF the caller needs, not a
 * layout style. It bundles only the flags that define that contract:
 *
 *   web         no extra claim — the default layout (section or auto)
 *   document    flowing prose with page numbers
 *   accessible  flowing, tagged output (the PDF/UA-1-shaped tail)
 *   archive     flowing, PDF/A-2b-shaped output
 *
 * Document furniture (book TOCs, contract footers, invoice margins) belongs
 * to presets (`--preset`). The two compose: a contract rendered as a book is
 * `--preset book --profile accessible`. Explicit flags always win over both.
 *
 * `accessible` and `archive` are separate profiles on purpose: at the pinned
 * Chromium/validator build the two identification claims cannot share one
 * XMP packet, so silently combining them would promise a PDF that no longer
 * passes either claim. The converter refuses the combination instead.
 */

export const PROFILES = {
  web: {},
  document: { flow: true, pageNumbers: true },
  accessible: { flow: true, tagged: true },
  archive: { flow: true, pdfa: true },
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
