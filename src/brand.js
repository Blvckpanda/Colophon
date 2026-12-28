/**
 * brand.js — the single source of truth for Colophon's public identity.
 *
 * Everything user-visible that names the product reads from here: CLI banners,
 * PDF producer metadata, XMP, receipts, proof sheets, and HTTP auth realms.
 * Keeping the name and version in one module means a release or a rename is a
 * one-file change, not a hunt through 80 string literals.
 *
 * `env()` is the compatibility seam for the Tympan → Colophon rename: the new
 * `COLOPHON_*` variable always wins, and the old `TYMPAN_*` name is still read
 * so existing deployments keep working through the migration window.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pkg = require('../package.json');

/** Machine name (commands, metadata prefixes, env vars). */
export const PRODUCT = 'colophon';
/** Human-facing product name. */
export const PRODUCT_NAME = 'Colophon';
/** npm package name (the bare `colophon` name is already taken on npm). */
export const PACKAGE_NAME = pkg.name;
/** Package version. */
export const VERSION = pkg.version;
/** PDF Producer / XMP producer string. */
export const PRODUCER = `${PRODUCT} ${VERSION}`;
/** Version of the render-receipt JSON schema. */
export const RECEIPT_SCHEMA_VERSION = '1.0';

/**
 * Read a Colophon environment variable, falling back to the legacy Tympan
 * spelling. Example: env('KEYS') reads COLOPHON_KEYS, then TYMPAN_KEYS.
 * @param {string} name suffix after the product prefix
 * @returns {string|undefined}
 */
export function env(name) {
  return process.env[`COLOPHON_${name}`] ?? process.env[`TYMPAN_${name}`];
}
