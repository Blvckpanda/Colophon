/**
 * browser.js — Chromium discovery for Colophon.
 *
 * Resolution order:
 *   1. explicit override in options (testability)
 *   2. COLOPHON_CHROMIUM environment variable (legacy TYMPAN_CHROMIUM is read
 *      during the migration window)
 *   3. Playwright's own pinned Chromium executable (`chromium.executablePath()`),
 *      which respects PLAYWRIGHT_BROWSERS_PATH and prevents version drift
 *   4. Fallback scan of PLAYWRIGHT_BROWSERS_PATH (when set and not "0") and
 *      standard home-folder Playwright caches
 *   5. null — callers surface a clear "run npx playwright install chromium"
 *      error rather than a cryptic launch failure
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { env } from './brand.js';

const require = createRequire(import.meta.url);

const EXECUTABLE_CANDIDATES = [
  // Windows
  ['chrome-win64', 'chrome.exe'],
  ['chrome-win', 'chrome.exe'],
  // macOS (newer Playwright builds use chrome-mac64)
  ['chrome-mac64', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'],
  ['chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'],
  // Linux (newer Playwright: chrome-linux64 "Chrome for Testing" layout;
  // older builds: chrome-linux)
  ['chrome-linux64', 'chrome'],
  ['chrome-linux', 'chrome'],
];

/**
 * Return the newest chromium-* build directory under a Playwright cache root,
 * or null when the root does not exist.
 */
export function newestChromiumBuild(root) {
  if (!fs.existsSync(root)) return null;
  const builds = fs
    .readdirSync(root)
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  return builds.length ? path.join(root, builds[0]) : null;
}

function chromeExecutableUnder(buildDir) {
  for (const candidate of EXECUTABLE_CANDIDATES) {
    const exe = path.join(buildDir, ...candidate);
    if (fs.existsSync(exe)) return exe;
  }
  return null;
}

function cacheRoots() {
  const home = os.homedir();
  const roots = [];
  const pwPath = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (pwPath && pwPath !== '0') {
    roots.push(path.resolve(pwPath));
  }
  if (process.env.LOCALAPPDATA) {
    roots.push(path.join(process.env.LOCALAPPDATA, 'ms-playwright'));
  }
  roots.push(path.join(home, 'AppData', 'Local', 'ms-playwright')); // Windows
  roots.push(path.join(home, 'Library', 'Caches', 'ms-playwright')); // macOS
  roots.push(path.join(home, '.cache', 'ms-playwright')); // Linux
  return roots;
}

/**
 * Return the Chromium executable path expected by the pinned Playwright
 * installation (respects PLAYWRIGHT_BROWSERS_PATH). Returns null if Playwright
 * cannot be resolved or has no executablePath().
 */
export function pinnedChromiumPath() {
  try {
    const pw = require('playwright');
    if (pw && pw.chromium && typeof pw.chromium.executablePath === 'function') {
      const exe = pw.chromium.executablePath();
      return typeof exe === 'string' && exe.length > 0 ? exe : null;
    }
  } catch {
    /* playwright not resolvable */
  }
  return null;
}

/**
 * Locate a Chromium executable for `chromium.launch({ executablePath })`.
 * @param {{ executablePath?: string }} [options]
 * @returns {string|null} absolute path, or null when nothing usable was found
 */
export function findChromium(options = {}) {
  const explicit = options.executablePath || env('CHROMIUM');
  if (explicit) {
    if (!fs.existsSync(explicit)) {
      throw new Error(`COLOPHON_CHROMIUM (or legacy TYMPAN_CHROMIUM) points to a missing file: ${explicit}`);
    }
    return explicit;
  }
  const pinned = pinnedChromiumPath();
  if (pinned && fs.existsSync(pinned)) {
    return pinned;
  }
  for (const root of cacheRoots()) {
    const direct = chromeExecutableUnder(root);
    if (direct) return direct;
    const build = newestChromiumBuild(root);
    if (!build) continue;
    const exe = chromeExecutableUnder(build);
    if (exe) return exe;
  }
  return null;
}

/** Standard launch options used across the pipeline (one place to tweak). */
export function launchOptions(options = {}) {
  const exe = findChromium(options);
  if (!exe) {
    throw new Error(
      'Chromium not found. Run `npx playwright install chromium`, or point COLOPHON_CHROMIUM at a chrome executable.'
    );
  }
  return {
    executablePath: exe,
    headless: true,
    // Browser-process background services (clients2.google.com, update.googleapis.com,
    // www.google.com, accounts.google.com) run outside any BrowserContext and bypass
    // openGatedPage()'s per-context filtering proxy. Dead-end them on RFC 863 discard
    // port 9 while letting direct loopback callers (like ui-browser tests) reach
    // localhost; every openGatedPage() context overrides this with its own filtering
    // proxy (`bypass: '<-loopback>'`) so pages still cannot reach loopback.
    proxy: { server: 'http://127.0.0.1:9', bypass: '127.0.0.1,localhost,::1' },
    args: [
      '--hide-scrollbars',
      // No `force-` prefix: that spelling was measured and still sent STUN packets.
      '--webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-domain-reliability',
      '--no-pings',
      // Full Chromium builds ask accounts.google.com who is signed in, on every
      // launch, and no "disable" switch stops it. Point that somewhere dead.
      '--gaia-url=http://127.0.0.1:9',
    ],
  };
}
