/**
 * security.js — secure-by-default two-layer network policy (spec §1 wedge #2, §6).
 *
 * Untrusted HTML is safe by default across HTTP, HTTPS, WebSockets, popups,
 * redirects, service workers, and iframes:
 *   - Layer 1 (per-context filtering proxy via `bypass: '<-loopback>'`):
 *     every outbound HTTP/HTTPS/WS/CONNECT/Upgrade connection from Chromium
 *     (including 127.0.0.1, localhost, server-side 301/302/307/308 redirects,
 *     WebSockets, and popups) passes through a local Node proxy that resolves
 *     names ONCE, checks EVERY returned address against the private/metadata
 *     blocklist, and dials the pinned IP directly (no DNS rebinding race, no
 *     auto-followed redirects).
 *   - Layer 2 (context-wide Playwright routes + popup killer):
 *     enforces `file://` isolation (only the top-level mainPage document is
 *     exempt), blocks unsupported schemes, blocks WebSockets via
 *     `routeWebSocket`, closes popups immediately, and handles capture/replay.
 *   - Service workers are blocked at context creation (`serviceWorkers: 'block'`),
 *     and non-proxied WebRTC UDP is disabled in `launchOptions()`.
 *   - `--offline` / options.offline blocks ALL network requests.
 *   - `--allow-net host` / options.allowNet overrides the private-range
 *     blocklist for named hosts (exact `host` or `host:port`; `*` allows all).
 *
 * Every block is counted and reported via `onProgress('blocked', ...)`.
 * Unsolicited Chromium background telemetry (non-private `CONNECT` probes
 * such as `www.google.com:443`) is still blocked with 403 at the proxy, without
 * inflating per-document `blockedRequests` counts.
 */
import http from 'node:http';
import net from 'node:net';
import dns from 'node:dns';

/** Names that always loop back, and suffixes that only resolve privately. */
const LOOPBACK_HOSTS = new Set(['localhost', 'localhost.localdomain']);
const PRIVATE_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];
const ALLOWED_SCHEMES = new Set(['http:', 'https:', 'file:', 'data:', 'blob:', 'about:']);

/** One net.BlockList over every range the manual octal math used to cover. */
let BLOCKLIST = null;
function blocklist() {
  if (!BLOCKLIST) {
    BLOCKLIST = new net.BlockList();
    const ranges = [
      ['0.0.0.0', 8],     // this-network
      ['10.0.0.0', 8],    // RFC1918 private
      ['100.64.0.0', 10], // CGNAT
      ['127.0.0.0', 8],   // v4 loopback
      ['169.254.0.0', 16],// link-local incl. cloud metadata
      ['172.16.0.0', 12], // RFC1918 private
      ['192.168.0.0', 16],// RFC1918 private
    ];
    for (const [net1, prefix] of ranges) BLOCKLIST.addSubnet(net1, prefix);
  }
  return BLOCKLIST;
}

/**
 * Canonical host for a decision: lowercase, unbracketed, zone-less,
 * trailing dots stripped. `localhost` and `localhost.` are one name.
 * @param {string} host
 * @returns {string}
 */
export function normalizeHost(host) {
  let h = String(host || '').toLowerCase().trim();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  const pct = h.indexOf('%');
  if (pct !== -1) h = h.slice(0, pct);
  while (h.endsWith('.')) h = h.slice(0, -1);
  return h;
}

/** One dotted part, parsed the way a resolver parses a URL host (octal on a leading 0). */
function partNum(part) {
  if (/^0x[0-9a-f]+$/.test(part)) return parseInt(part, 16);
  if (/^0[0-9]+$/.test(part)) return parseInt(part, 8);
  if (/^\d+$/.test(part)) return parseInt(part, 10);
  return NaN;
}

/**
 * A 4-part dotted or single-number IPv4 LITERAL (decimal or hex), normalized
 * to a dotted quad, or null. `2130706415` and `0x7f000001` are 127.0.0.1;
 * a leading-zero dotted part is OCTAL (`0177.0.0.1` = 127.0.0.1). 2/3-part
 * forms fall to the resolver, whose answer is then judged and pinned.
 * @param {string} host
 * @returns {string|null} canonical dotted quad
 */
export function parseIPv4Literal(host) {
  const h = normalizeHost(host);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
    const vals = h.split('.').map(partNum);
    if (vals.some((v) => !Number.isFinite(v) || v > 255)) return null;
    return vals.join('.');
  }
  if (/^\d+$/.test(h) || /^0x[0-9a-f]+$/.test(h)) {
    const n = parseInt(h, h.startsWith('0x') ? 16 : 10);
    if (!Number.isFinite(n) || n < 0 || n > 4294967295) return null;
    return `${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;
  }
  return null;
}

/** Groups of `::a:b:c:...` (with `::` compression and an embedded v4 tail). */
function parseIPv6Groups(host) {
  let h = normalizeHost(host);
  if (!h || net.isIP(h) !== 6) return null;
  if (h.includes('.')) {
    const idx = h.lastIndexOf(':');
    const v4 = parseIPv4Literal(h.slice(idx + 1));
    if (!v4) return null;
    const o = v4.split('.').map((n) => Number(n));
    h = h.slice(0, idx + 1) + ((o[0] << 8) | o[1]).toString(16) + ':' + ((o[2] << 8) | o[3]).toString(16);
  }
  const compressed = h.includes('::');
  const halves = compressed ? h.split('::') : [h, null];
  if (!compressed && halves[0].split(':').length !== 8) return null;
  const head = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const tail = compressed && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = 8 - head.length - tail.length;
  if (missing < (compressed ? 1 : 0)) return null;
  const groups = [];
  for (const part of [...head, ...Array(missing).fill('0'), ...tail]) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    groups.push(parseInt(part, 16));
  }
  return groups;
}

/** If `groups` is IPv4-mapped (::ffff:0:0/96), the embedded dotted quad. */
function mappedV4(groups) {
  if (!groups || groups.slice(0, 5).some((g) => g !== 0) || groups[5] !== 0xffff) return null;
  return `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
}

/**
 * v6 private ranges judged on the parsed 128-bit value.
 * @type {Array<[bigint, number]>} network value, prefix bits
 */
const V6_PRIVATE_PREFIXES = [
  [0x0n, 128],          // unspecified ::
  [0x1n, 128],          // loopback ::1
  [0xfc00n << 112n, 7], // ULA (covers fd00:ec2::254 metadata endpoint)
  [0xfe80n << 112n, 10],// v6 link-local
  [0x0064ff9b0001n << 80n, 48], // local-use NAT64
];

/**
 * Is an ADDRESS private/metadata? Accepts any literal spelling a URL may
 * carry (dotted, numeric, hex, bracketed, mapped v6) and any resolved
 * address dns.lookup returns. Unparsable-but-ip-shaped input fails CLOSED.
 * @param {string} addr
 * @returns {boolean}
 */
export function isPrivateAddress(addr) {
  if (!addr) return false;
  const v4 = parseIPv4Literal(String(addr).replace(/^\[|\]$/g, ''));
  if (v4) return blocklist().check(v4);
  const bare = String(addr).replace(/^\[|\]$/g, '');
  if (net.isIP(bare) === 6) {
    const groups = parseIPv6Groups(bare);
    if (!groups) return true;
    const mapped = mappedV4(groups);
    if (mapped) return blocklist().check(mapped);
    // NAT64 well-known prefix 64:ff9b::/96: judge the IPv4 address it carries.
    if (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0)) {
      const [hi, lo] = [groups[6], groups[7]];
      return blocklist().check(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    let value = BigInt(0);
    for (const g of groups) value = (value << BigInt(16)) | BigInt(g);
    for (const [network, bits] of V6_PRIVATE_PREFIXES) {
      const mask = ~((BigInt(1) << BigInt(128 - bits)) - BigInt(1));
      if ((value & mask) === (BigInt(network) & mask)) return true;
    }
    return false;
  }
  return false;
}

/**
 * Is `host` a private/metadata NAME or ADDRESS literal? Name-level checks
 * stay cheap and DNS-free; address literals are judged on the blocklist.
 * @param {string} host
 * @returns {boolean}
 */
export function isPrivateTarget(host) {
  const h = normalizeHost(host);
  if (!h) return false;
  if (LOOPBACK_HOSTS.has(h)) return true;
  if (PRIVATE_SUFFIXES.some((s) => h.endsWith(s))) return true;
  return isPrivateAddress(h);
}

/** Resolution is expensive; one lookup per host per TTL, pinned to first address. */
const RESOLVE_TTL = 60_000;

function normalizeAllowedSet(allowNet) {
  return new Set(
    (allowNet || [])
      .map((h) => String(h || '').toLowerCase().trim())
      .map(normalizeHost)
      .filter(Boolean)
  );
}

function isHostAllowlisted(normHost, port, allowed) {
  if (!allowed || allowed.size === 0) return false;
  if (allowed.has('*') || allowed.has(normHost)) return true;
  if (port != null) {
    if (allowed.has(`${normHost}:${port}`)) return true;
    if (net.isIP(normHost) === 6 && allowed.has(`[${normHost}]:${port}`)) return true;
  }
  return false;
}

function normalizeLookupResults(addrs) {
  if (!Array.isArray(addrs)) return addrs ? [{ address: String(addrs) }] : [];
  return addrs.filter((r) => r && r.address);
}

/**
 * Resolve and validate a target host+port for the filtering proxy (true
 * resolve-and-pin: callers dial `connectHost` directly rather than passing the
 * hostname back to DNS). Pure given `policy.resolver` and `policy.cache`.
 *
 * @param {string} host
 * @param {number|null} port
 * @param {{offline?: boolean, replay?: boolean, allowed?: Set<string>,
 *          resolver?: Function, cache?: Map, allowCache?: Map}} policy
 * @returns {Promise<{ok: true, connectHost: string}|{ok: false, reason: string, isPrivate: boolean}>}
 */
export async function resolveHostTarget(host, port, policy = {}) {
  if (policy.replay) {
    return { ok: false, reason: 'not in bundle', isPrivate: false };
  }
  if (policy.offline) {
    return { ok: false, reason: 'offline mode', isPrivate: false };
  }
  const normHost = normalizeHost(host);
  if (!normHost) {
    return { ok: false, reason: 'invalid host', isPrivate: false };
  }
  const resolver = policy.resolver || ((h, opts) => dns.promises.lookup(h, opts));
  const v4Literal = parseIPv4Literal(normHost);
  const v6Literal = !v4Literal && net.isIP(normHost) === 6;

  if (isHostAllowlisted(normHost, port, policy.allowed)) {
    if (v4Literal) return { ok: true, connectHost: v4Literal };
    if (v6Literal) return { ok: true, connectHost: normHost };
    const allowCache = policy.allowCache || (policy.allowCache = new Map());
    const hit = allowCache.get(normHost);
    const now = Date.now();
    if (hit && now - hit.at < RESOLVE_TTL) return hit.result;
    let addrs;
    try {
      addrs = normalizeLookupResults(await resolver(normHost, { all: true, verbatim: true }));
    } catch {
      const result = { ok: false, reason: 'dns-unresolved', isPrivate: false };
      allowCache.set(normHost, { at: now, result });
      return result;
    }
    if (!addrs.length) {
      const result = { ok: false, reason: 'dns-unresolved', isPrivate: false };
      allowCache.set(normHost, { at: now, result });
      return result;
    }
    const result = { ok: true, connectHost: String(addrs[0].address) };
    allowCache.set(normHost, { at: now, result });
    return result;
  }

  if (v4Literal) {
    return isPrivateAddress(v4Literal)
      ? { ok: false, reason: 'private/metadata network', isPrivate: true }
      : { ok: true, connectHost: v4Literal };
  }
  if (v6Literal) {
    return isPrivateAddress(normHost)
      ? { ok: false, reason: 'private/metadata network', isPrivate: true }
      : { ok: true, connectHost: normHost };
  }
  if (isPrivateTarget(normHost)) {
    return { ok: false, reason: 'private/metadata network', isPrivate: true };
  }

  const cache = policy.cache || (policy.cache = new Map());
  const hit = cache.get(normHost);
  const now = Date.now();
  if (hit && now - hit.at < RESOLVE_TTL) {
    return hit.reason
      ? { ok: false, reason: hit.reason, isPrivate: !!hit.isPrivate }
      : { ok: true, connectHost: hit.address };
  }
  let addrs;
  try {
    addrs = normalizeLookupResults(await resolver(normHost, { all: true, verbatim: true }));
  } catch {
    cache.set(normHost, { at: now, reason: 'dns-unresolved', isPrivate: false, address: null });
    return { ok: false, reason: 'dns-unresolved', isPrivate: false };
  }
  if (!addrs.length) {
    cache.set(normHost, { at: now, reason: 'dns-unresolved', isPrivate: false, address: null });
    return { ok: false, reason: 'dns-unresolved', isPrivate: false };
  }
  if (addrs.some((r) => isPrivateAddress(r.address))) {
    cache.set(normHost, {
      at: now,
      reason: 'private/metadata network (resolved)',
      isPrivate: true,
      address: null,
    });
    return { ok: false, reason: 'private/metadata network (resolved)', isPrivate: true };
  }
  const pinned = String(addrs[0].address);
  cache.set(normHost, { at: now, reason: null, isPrivate: false, address: pinned });
  return { ok: true, connectHost: pinned };
}

/**
 * The gate's address-level decision for a normalized host (allowlist and
 * file:// rules already handled by the caller). Returns a block reason or
 * null — never throws; an unresolvable host blocks fail-closed.
 */
async function addressViolation(host, policy) {
  const decision = await resolveHostTarget(host, null, {
    offline: false,
    replay: false,
    allowed: new Set(),
    resolver: policy.resolver,
    cache: policy.cache || (policy.cache = new Map()),
  });
  return decision.ok ? null : decision.reason;
}

/** Headers that must not be forwarded by an HTTP proxy or survive capture/replay. */
const PROXY_DROP_HEADERS = new Set(['proxy-connection', 'proxy-authorization', 'proxy-authenticate']);

function sanitizeProxyHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    const key = String(k).toLowerCase();
    if (PROXY_DROP_HEADERS.has(key)) continue;
    out[k] = v;
  }
  return out;
}

function parseAuthority(authority) {
  const raw = String(authority || '').trim();
  if (!raw) return null;
  let host;
  let portStr;
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    if (end === -1) return null;
    host = raw.slice(1, end);
    if (raw[end + 1] !== ':') return null;
    portStr = raw.slice(end + 2);
  } else {
    const idx = raw.lastIndexOf(':');
    if (idx === -1) return null;
    host = raw.slice(0, idx);
    portStr = raw.slice(idx + 1);
  }
  if (!/^\d+$/.test(portStr)) return null;
  const port = Number(portStr);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

function parseUpgradeTarget(req) {
  const rawUrl = String(req.url || '');
  try {
    if (/^https?:\/\//i.test(rawUrl) || /^wss?:\/\//i.test(rawUrl)) {
      const u = new URL(rawUrl);
      const isTls = u.protocol === 'https:' || u.protocol === 'wss:';
      return {
        url: rawUrl,
        host: u.hostname,
        port: Number(u.port) || (isTls ? 443 : 80),
        path: `${u.pathname}${u.search}`,
      };
    }
    const hostHdr = String(req.headers.host || '').trim();
    if (!hostHdr) return null;
    const u = new URL(`http://${hostHdr}${rawUrl.startsWith('/') ? rawUrl : '/' + rawUrl}`);
    return {
      url: u.href,
      host: u.hostname,
      port: Number(u.port) || 80,
      path: `${u.pathname}${u.search}`,
    };
  } catch {
    return null;
  }
}

/**
 * Start a loopback HTTP/CONNECT/Upgrade filtering proxy implementing true
 * resolve-and-pin DNS validation, no auto-followed redirects, and fail-closed
 * blocking for offline/replay/private/metadata targets.
 *
 * @param {object} [opts] { offline?, replay?, allowNet?, resolver?, onBlocked? }
 * @returns {Promise<{url: string, port: number, policy: object, close: () => Promise<void>}>}
 */
export async function createFilteringProxy(opts = {}) {
  const policy = {
    offline: !!opts.offline,
    replay: !!opts.replay,
    allowed: normalizeAllowedSet(opts.allowNet),
    resolver: opts.resolver || null,
    cache: new Map(),
    allowCache: new Map(),
  };
  const onBlocked = typeof opts.onBlocked === 'function' ? opts.onBlocked : null;
  const sockets = new Set();
  const trackSocket = (sock) => {
    sockets.add(sock);
    const drop = () => sockets.delete(sock);
    sock.once('close', drop);
    return sock;
  };
  const replyForbiddenSocket = (sock) => {
    try {
      sock.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    } catch {
      /* already closed */
    }
    sock.destroy();
  };

  const server = http.createServer(async (req, res) => {
    let target;
    try {
      target = new URL(req.url || '');
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain', connection: 'close' });
      res.end('Bad proxy request URL\n');
      return;
    }
    // Plain HTTP proxy requests must be http:; HTTPS/WSS tunnel over CONNECT.
    if (target.protocol !== 'http:') {
      onBlocked?.({ url: req.url, reason: 'unsupported scheme' });
      res.writeHead(403, { 'content-type': 'text/plain', connection: 'close', 'x-colophon-blocked': '1' });
      res.end('Blocked by Colophon security policy\n');
      return;
    }
    const port = Number(target.port) || 80;
    const decision = await resolveHostTarget(target.hostname, port, policy);
    if (!decision.ok) {
      onBlocked?.({ url: req.url, reason: decision.reason });
      res.writeHead(403, { 'content-type': 'text/plain', connection: 'close', 'x-colophon-blocked': '1' });
      res.end('Blocked by Colophon security policy\n');
      return;
    }
    const headers = sanitizeProxyHeaders(req.headers);
    const family = net.isIP(decision.connectHost) || undefined;
    const upstream = http.request(
      {
        host: decision.connectHost,
        port,
        ...(family ? { family } : {}),
        method: req.method,
        path: `${target.pathname}${target.search}`,
        headers,
      },
      (upRes) => {
        // Stream 3xx responses directly back to Chromium without following:
        // Chromium re-issues the redirect target through this proxy.
        res.writeHead(upRes.statusCode || 502, upRes.headers);
        upRes.pipe(res);
      }
    );
    upstream.on('socket', trackSocket);
    upstream.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'text/plain', connection: 'close' });
      }
      res.end('Upstream error\n');
    });
    req.pipe(upstream);
  });

  server.on('connection', trackSocket);

  server.on('connect', async (req, clientSocket, head) => {
    trackSocket(clientSocket);
    clientSocket.on('error', () => clientSocket.destroy());
    const parsed = parseAuthority(req.url);
    if (!parsed) {
      try {
        clientSocket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      } catch {
        /* already closed */
      }
      clientSocket.destroy();
      return;
    }
    const decision = await resolveHostTarget(parsed.host, parsed.port, policy);
    if (!decision.ok) {
      // Unsolicited Chromium background CONNECT probes (e.g. www.google.com:443)
      // are always blocked with 403, but only private/metadata hits report as
      // document-blocked requests so offline telemetry does not skew counts.
      if (decision.isPrivate) {
        onBlocked?.({ url: `connect://${req.url}`, reason: decision.reason });
      }
      replyForbiddenSocket(clientSocket);
      return;
    }
    const upstream = trackSocket(net.connect({ host: decision.connectHost, port: parsed.port }));
    const cleanup = () => {
      clientSocket.destroy();
      upstream.destroy();
    };
    upstream.once('connect', () => {
      try {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head && head.length) upstream.write(head);
        clientSocket.pipe(upstream);
        upstream.pipe(clientSocket);
      } catch {
        cleanup();
      }
    });
    upstream.once('error', () => {
      try {
        clientSocket.write('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
      } catch {
        /* already closed */
      }
      cleanup();
    });
    clientSocket.once('close', () => upstream.destroy());
    upstream.once('close', () => clientSocket.destroy());
  });

  server.on('upgrade', async (req, clientSocket, head) => {
    trackSocket(clientSocket);
    clientSocket.on('error', () => clientSocket.destroy());
    const target = parseUpgradeTarget(req);
    if (!target) {
      replyForbiddenSocket(clientSocket);
      return;
    }
    const decision = await resolveHostTarget(target.host, target.port, policy);
    if (!decision.ok) {
      onBlocked?.({ url: target.url, reason: decision.reason });
      replyForbiddenSocket(clientSocket);
      return;
    }
    const upstream = trackSocket(net.connect({ host: decision.connectHost, port: target.port }));
    const cleanup = () => {
      clientSocket.destroy();
      upstream.destroy();
    };
    upstream.once('connect', () => {
      try {
        let raw = `${req.method || 'GET'} ${target.path} HTTP/${req.httpVersion || '1.1'}\r\n`;
        const hdrs = req.rawHeaders || [];
        for (let i = 0; i < hdrs.length; i += 2) {
          const name = hdrs[i];
          const val = hdrs[i + 1];
          if (PROXY_DROP_HEADERS.has(String(name).toLowerCase())) continue;
          raw += `${name}: ${val}\r\n`;
        }
        raw += '\r\n';
        upstream.write(raw);
        if (head && head.length) upstream.write(head);
        clientSocket.pipe(upstream);
        upstream.pipe(clientSocket);
      } catch {
        cleanup();
      }
    });
    upstream.once('error', cleanup);
    clientSocket.once('close', () => upstream.destroy());
    upstream.once('close', () => clientSocket.destroy());
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const port = server.address().port;
  let closed = false;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    policy,
    async close() {
      if (closed) return;
      closed = true;
      for (const sock of [...sockets]) {
        try {
          sock.destroy();
        } catch {
          /* already gone */
        }
      }
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

/** Headers that must not survive a decoded-body capture/replay round-trip. */
function captureHeaders(headers) {
  const out = {};
  const drop = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive']);
  for (const [k, v] of Object.entries(headers || {})) {
    const key = String(k).toLowerCase();
    if (drop.has(key)) continue;
    out[key] = v;
  }
  return out;
}

/** Serve one captured asset to the page without touching the network. */
async function fulfillEntry(route, entry) {
  const body = Buffer.from(String(entry && entry.body ? entry.body : ''), 'base64');
  await route.fulfill({
    status: (entry && entry.status) || 200,
    headers: (entry && entry.headers) || {},
    body,
  });
}

function replayEntry(replay, url) {
  const entries = replay && replay.entries;
  if (!entries) return null;
  if (entries instanceof Map) return entries.get(url) || null;
  return Object.prototype.hasOwnProperty.call(entries, url) ? entries[url] : null;
}

/**
 * Layer 2 blocking Playwright route handler (bind with .bind(null, policy)).
 * The local source document itself is exempted when opened on `mainPage`.
 *
 * Bundle hooks (opt-in, used only by bundle()/replay()):
 *   policy.capture — first allowed GET http(s) response is recorded and served
 *     from the record; navigation 3xx hops stay explicit.
 *   policy.replay — every non-main request is served from the captured map or
 *     fails closed as "not in bundle"; no live network access is possible.
 */
export async function requestGate(policy, route) {
  const req = route.request();
  let url;
  try {
    url = new URL(req.url());
  } catch {
    route.abort('blockedbyclient');
    return 'unsupported scheme';
  }
  if (!ALLOWED_SCHEMES.has(url.protocol)) {
    route.abort('blockedbyclient');
    return 'unsupported scheme';
  }
  const host = normalizeHost(url.hostname);

  let frame = null;
  if (typeof req.frame === 'function') {
    try {
      frame = req.frame();
    } catch {
      frame = null; // popup/early navigation issued before frame exists
    }
  }
  const page = frame && typeof frame.page === 'function' ? frame.page() : null;
  const isMainPage = !policy.mainPage || !page || page === policy.mainPage;

  // Top-level local source document: exempt only on the owning mainPage.
  if (
    url.protocol === 'file:' &&
    req.isNavigationRequest() &&
    frame &&
    page &&
    frame === page.mainFrame() &&
    isMainPage &&
    req.url() === policy.mainUrl
  ) {
    return route.continue();
  }

  // Replay mode: captured responses only. Misses fail closed.
  if (policy.replay && policy.replay.entries) {
    if (url.protocol === 'data:' || url.protocol === 'blob:' || url.protocol === 'about:') {
      await route.continue();
      return null;
    }
    const hit = replayEntry(policy.replay, req.url());
    if (hit) {
      try {
        await fulfillEntry(route, hit);
      } catch {
        try {
          await route.abort('failed');
        } catch {
          /* page observes its own load failure */
        }
      }
      return null;
    }
    route.abort('blockedbyclient');
    return url.protocol === 'file:' ? 'file:// read' : 'not in bundle';
  }

  let blocked = null;
  const port = Number(url.port) || (url.protocol === 'https:' ? 443 : url.protocol === 'http:' ? 80 : null);
  if (policy.offline && url.protocol !== 'file:') {
    blocked = 'offline mode';
  } else if (isHostAllowlisted(host, port, policy.allowed)) {
    // explicit allowlist wins over every blocklist (host or exact host:port)
  } else if (url.protocol === 'file:') {
    blocked = 'file:// read';
  } else if (url.protocol === 'http:' || url.protocol === 'https:') {
    blocked = await addressViolation(host, policy);
  }
  if (blocked) {
    route.abort('blockedbyclient');
    return blocked;
  }

  // Capture mode: record every allowed GET over http(s) and serve it from the
  // record (first fetch wins), so print passes and replay see identical bytes.
  if (policy.capture && route.fetch && route.fulfill) {
    const method = typeof req.method === 'function' ? req.method() : 'GET';
    if (method === 'GET' && (url.protocol === 'http:' || url.protocol === 'https:')) {
      if (!policy.capture.entries) policy.capture.entries = new Map();
      const existing = replayEntry(policy.capture, req.url());
      if (existing) {
        await fulfillEntry(route, existing);
        return null;
      }
      try {
        // Navigations keep 3xx hops explicit. Subresources follow them (every
        // hop still passes the filtering proxy) so the bundle holds the asset
        // itself: replay cannot go and fetch a redirect target.
        const response = await route.fetch(
          req.isNavigationRequest() ? { maxRedirects: 0 } : {}
        );
        const body = await response.body();
        const headers = captureHeaders(response.headers());
        const entry = {
          status: response.status(),
          headers,
          body: body.toString('base64'),
        };
        policy.capture.entries.set(req.url(), entry);
        await fulfillEntry(route, entry);
        return null;
      } catch {
        try {
          await route.continue();
        } catch {
          /* page observes its own load failure */
        }
        return null;
      }
    }
  }

  await route.continue();
  return null;
}

/**
 * Evaluate the network policy for one WebSocket URL (`ws://` or `wss://`).
 */
async function evaluateWebSocketBlock(rawUrl, policy) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return 'unsupported scheme';
  }
  if (policy.replay && policy.replay.entries) return 'not in bundle';
  if (policy.offline) return 'offline mode';
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return 'unsupported scheme';
  const host = normalizeHost(url.hostname);
  const port = Number(url.port) || (url.protocol === 'wss:' ? 443 : 80);
  if (isHostAllowlisted(host, port, policy.allowed)) return null;
  return addressViolation(host, policy);
}

/**
 * Arm Layer 2 request policy on a page's context (falling back to the page
 * itself for unit-test mocks). Covers HTTP(S) routes, WebSockets, and popups.
 * @param {import('playwright').Page} page
 * @param {object} [opts] { offline, allowNet, mainUrl, capture, replay, onProgress, resolver }
 * @returns {{arm(): Promise<void>, unarm(): Promise<void>, blocked(): number}}
 */
export function armRequestPolicy(page, opts = {}) {
  const policy = {
    offline: !!opts.offline,
    allowed: normalizeAllowedSet(opts.allowNet),
    mainUrl: opts.mainUrl || null,
    mainPage: typeof page.mainFrame === 'function' ? page : null,
    capture: opts.capture || null,
    replay: opts.replay || null,
    resolver: opts.resolver || null,
  };
  const target = typeof page.context === 'function' ? page.context() : page;
  let count = 0;
  const gateHandler = requestGate.bind(null, policy);
  const routeHandler = async (route) => {
    const blocked = await gateHandler(route);
    if (blocked) {
      count++;
      if (opts.onProgress) opts.onProgress('blocked', { url: route.request().url(), reason: blocked });
    }
  };
  const wsHandler = async (ws) => {
    const wsUrl = ws.url();
    const blocked = await evaluateWebSocketBlock(wsUrl, policy);
    if (blocked) {
      count++;
      if (opts.onProgress) opts.onProgress('blocked', { url: wsUrl, reason: blocked });
      try {
        await ws.close();
      } catch {
        /* already closed */
      }
      return;
    }
    ws.connectToServer();
  };
  const popupHandler = (popup) => {
    if (popup !== page) popup.close().catch(() => {});
  };
  return {
    async arm() {
      await target.route('**/*', routeHandler);
      if (typeof target.routeWebSocket === 'function') {
        await target.routeWebSocket('**/*', wsHandler);
      }
      if (typeof target.on === 'function' && target !== page) {
        target.on('page', popupHandler);
      }
    },
    async unarm() {
      if (typeof target.off === 'function' && target !== page) {
        target.off('page', popupHandler);
      }
      if (typeof target.unrouteWebSocket === 'function') {
        await target.unrouteWebSocket('**/*', wsHandler).catch(() => {});
      }
      await target.unroute('**/*', routeHandler).catch(() => {});
    },
    blocked: () => count,
  };
}

/**
 * Open an isolated browser context + page protected by BOTH the loopback
 * filtering proxy (`bypass: '<-loopback>'`, `serviceWorkers: 'block'`) and
 * context-wide Playwright routes/WebSocket/popup guards.
 *
 * Pass `policyOpts._proxy` to reuse a shared proxy across passes inside one
 * conversion; otherwise this call owns and closes its proxy.
 *
 * @param {import('playwright').Browser} browser
 * @param {object} [pageOpts] Playwright `newContext` options (e.g. viewport)
 * @param {object} [policyOpts] { offline, allowNet, mainUrl, capture, replay, onProgress, resolver, _proxy }
 */
export async function openGatedPage(browser, pageOpts = {}, policyOpts = {}) {
  const ownsProxy = !policyOpts._proxy;
  const proxy =
    policyOpts._proxy ||
    (await createFilteringProxy({
      offline: !!policyOpts.offline,
      replay: Boolean(policyOpts.replay && policyOpts.replay.entries),
      allowNet: policyOpts.allowNet,
      resolver: policyOpts.resolver,
      onBlocked: (info) => {
        if (policyOpts.onProgress) policyOpts.onProgress('blocked', info);
      },
    }));
  let context = null;
  let gate = null;
  try {
    context = await browser.newContext({
      ...pageOpts,
      serviceWorkers: 'block',
      proxy: { server: proxy.url, bypass: '<-loopback>' },
    });
    // Caller-supplied browsers may lack the WebRTC launch flag, and WebRTC's
    // UDP never goes through an HTTP proxy.
    await context.addInitScript(() => {
      for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection']) delete globalThis[name];
    });
    const page = await context.newPage();
    gate = armRequestPolicy(page, policyOpts);
    await gate.arm();
    let closed = false;
    return {
      context,
      page,
      gate,
      proxy,
      async close() {
        if (closed) return;
        closed = true;
        try {
          if (gate) await gate.unarm();
        } catch {
          /* best effort */
        }
        try {
          if (context) await context.close();
        } catch {
          /* best effort */
        }
        if (ownsProxy) await proxy.close();
      },
    };
  } catch (err) {
    try {
      if (gate) await gate.unarm();
    } catch {
      /* best effort */
    }
    try {
      if (context) await context.close();
    } catch {
      /* best effort */
    }
    if (ownsProxy) await proxy.close();
    throw err;
  }
}
