/**
 * security-gate.test.mjs — two-layer network gate regression tests.
 *
 * Pure/hermetic tests exercise `resolveHostTarget` and `createFilteringProxy`
 * directly without Chromium (HTTP, CONNECT, Upgrade, true DNS resolve-and-pin
 * against rebinding, offline/replay without DNS).
 *
 * Browser-backed tests reproduce every vector from the red-team bypass report:
 * direct image, 302 redirect in iframe/img/fetch, WebSocket (normal & offline),
 * window.open popup (normal & offline), --flow mode, bundle/replay, and
 * `colophon serve` tenant HTML. They skip cleanly when Chromium is unavailable.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveHostTarget, createFilteringProxy } from '../src/security.js';
import { convert } from '../src/pipeline.js';
import { bundle, replay } from '../src/bundle.js';
import { createServeServer } from '../src/serve.js';
import { extractPages } from '../src/verify.js';
import { findChromium } from '../src/browser.js';

const skip = findChromium() ? false : 'Chromium not available';

async function listenHttp(handler, onUpgrade) {
  const server = http.createServer(handler);
  if (onUpgrade) server.on('upgrade', onUpgrade);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

function rawHttpRequest(port, payload) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: '127.0.0.1', port }, () => {
      sock.write(payload);
    });
    let data = '';
    sock.setTimeout(3000, () => {
      sock.destroy();
      resolve(data);
    });
    sock.on('data', (chunk) => {
      data += chunk.toString('latin1');
    });
    sock.on('end', () => resolve(data));
    sock.on('error', reject);
  });
}

function tmpdir(prefix = 'colophon-secgate-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/* ----------------------------------------------------- pure / hermetic tests */

test('resolveHostTarget: pins first resolved address and blocks mixed/rebinding/offline/unresolved hosts', async () => {
  let calls = 0;
  const pubResolver = async () => {
    calls++;
    if (calls === 1) return [{ address: '93.184.216.34' }];
    return [{ address: '127.0.0.1' }];
  };
  const cache = new Map();
  const first = await resolveHostTarget('example.com', 443, { resolver: pubResolver, cache });
  assert.deepEqual(first, { ok: true, connectHost: '93.184.216.34' });
  // Second call hits pinned cache and never re-resolves to the rebound 127.0.0.1.
  const second = await resolveHostTarget('example.com', 443, { resolver: pubResolver, cache });
  assert.deepEqual(second, { ok: true, connectHost: '93.184.216.34' });
  assert.equal(calls, 1, 'resolved IP is pinned for the TTL window');

  // Mixed public + private answer fails closed.
  const mixed = await resolveHostTarget('dual.example.com', 80, {
    resolver: async () => [{ address: '93.184.216.34' }, { address: '127.0.0.1' }],
  });
  assert.equal(mixed.ok, false);
  assert.equal(mixed.isPrivate, true);
  assert.match(mixed.reason, /private\/metadata/);

  // Unresolvable host fails closed.
  const unresolved = await resolveHostTarget('missing.example.invalid', 80, {
    resolver: async () => {
      throw new Error('ENOTFOUND');
    },
  });
  assert.equal(unresolved.ok, false);
  assert.equal(unresolved.reason, 'dns-unresolved');

  // Offline and replay fail closed without invoking DNS.
  let dnsCalled = false;
  const never = async () => {
    dnsCalled = true;
    return [{ address: '93.184.216.34' }];
  };
  assert.deepEqual(await resolveHostTarget('example.com', 80, { offline: true, resolver: never }), {
    ok: false,
    reason: 'offline mode',
    isPrivate: false,
  });
  assert.deepEqual(await resolveHostTarget('example.com', 80, { replay: true, resolver: never }), {
    ok: false,
    reason: 'not in bundle',
    isPrivate: false,
  });
  assert.equal(dnsCalled, false);
});

test('createFilteringProxy: blocks private/loopback/metadata on HTTP, CONNECT, and Upgrade', async () => {
  const blocked = [];
  const internal = await listenHttp(
    (_req, res) => {
      blocked.push('INTERNAL_HIT');
      res.writeHead(200);
      res.end('SECRET');
    },
    (_req, sock) => {
      blocked.push('INTERNAL_WS_HIT');
      sock.destroy();
    }
  );
  const internalPort = internal.address().port;
  const events = [];
  const proxy = await createFilteringProxy({
    onBlocked: (info) => events.push(info),
  });
  try {
    const httpRes = await rawHttpRequest(
      proxy.port,
      `GET http://127.0.0.1:${internalPort}/secret HTTP/1.1\r\nHost: 127.0.0.1:${internalPort}\r\nConnection: close\r\n\r\n`
    );
    assert.match(httpRes, /^HTTP\/1\.1 403 Forbidden/);

    const connRes = await rawHttpRequest(
      proxy.port,
      `CONNECT 169.254.169.254:80 HTTP/1.1\r\nHost: 169.254.169.254:80\r\n\r\n`
    );
    assert.match(connRes, /^HTTP\/1\.1 403 Forbidden/);

    const upgRes = await rawHttpRequest(
      proxy.port,
      `GET http://localhost:${internalPort}/ws HTTP/1.1\r\nHost: localhost:${internalPort}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`
    );
    assert.match(upgRes, /^HTTP\/1\.1 403 Forbidden/);

    assert.deepEqual(blocked, []);
    assert.equal(events.length, 3);
  } finally {
    await proxy.close();
    internal.close();
  }
});

test('createFilteringProxy: dials pinned IP directly on DNS rebinding attempt and does not auto-follow 302', async () => {
  const secretHits = [];
  const secret = await listenHttp((req, res) => {
    secretHits.push(req.url);
    res.writeHead(200);
    res.end('INTERNAL-SECRET');
  });
  const allowedHits = [];
  const allowed = await listenHttp((req, res) => {
    allowedHits.push(req.url);
    res.writeHead(302, { location: `http://127.0.0.1:${secret.address().port}/after-302` });
    res.end();
  });
  let lookups = 0;
  const proxy = await createFilteringProxy({
    allowNet: ['rebind.test'],
    resolver: async () => {
      lookups++;
      // First lookup pins to `allowed`; a second lookup would point at `secret`.
      return lookups === 1
        ? [{ address: '127.0.0.1' }]
        : [{ address: '10.0.0.99' }];
    },
  });
  try {
    const res1 = await rawHttpRequest(
      proxy.port,
      `GET http://rebind.test:${allowed.address().port}/start HTTP/1.1\r\nHost: rebind.test:${allowed.address().port}\r\nConnection: close\r\n\r\n`
    );
    assert.match(res1, /^HTTP\/1\.1 302/);
    assert.equal(lookups, 1, 'proxy resolves once and pins');
    assert.deepEqual(allowedHits, ['/start']);
    assert.deepEqual(secretHits, [], 'proxy does not auto-follow 302 into internal server');
  } finally {
    await proxy.close();
    allowed.close();
    secret.close();
  }
});

/* ----------------------------------------------------- browser-backed tests */

test('security gate (browser): blocks direct, 302 redirects (iframe/img/fetch), WebSockets, and popups in section, flow, offline, bundle/replay, and serve', { skip }, async () => {
  const dir = tmpdir('colophon-secgate-e2e-');
  let hits = [];
  const internal = await listenHttp(
    (req, res) => {
      hits.push(req.url);
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<h1>INTERNAL-SECRET</h1>');
    },
    (req, sock) => {
      hits.push('WS ' + req.url);
      sock.destroy();
    }
  );
  const P = internal.address().port;
  const redirector = await listenHttp((req, res) => {
    const suffix = req.url || '/hop';
    res.writeHead(302, { location: `http://127.0.0.1:${P}/redir${suffix}` });
    res.end();
  });
  const A = redirector.address().port;
  const allow = { allowNet: [`127.0.0.1:${A}`] };

  let serve;
  try {
    const cases = [
      ['direct image', `<img src="http://127.0.0.1:${P}/direct">`, {}],
      ['redirect in iframe', `<iframe src="http://127.0.0.1:${A}/iframe" width="500" height="200"></iframe>`, allow],
      ['redirect in img', `<img src="http://127.0.0.1:${A}/img">`, allow],
      ['redirect in fetch', `<script>fetch('http://127.0.0.1:${A}/fetch').catch(()=>{})</script>`, allow],
      ['websocket', `<script>new WebSocket('ws://127.0.0.1:${P}/ws')</script>`, {}],
      ['popup', `<script>window.open('http://127.0.0.1:${P}/popup')</script>`, {}],
      ['websocket offline', `<script>new WebSocket('ws://127.0.0.1:${P}/ws-off')</script>`, { offline: true }],
      ['popup offline', `<script>window.open('http://127.0.0.1:${P}/popup-off')</script>`, { offline: true }],
      [
        'flow combined',
        `<iframe src="http://127.0.0.1:${A}/flow"></iframe><script>new WebSocket('ws://127.0.0.1:${P}/flow-ws');window.open('http://127.0.0.1:${P}/flow-pop');</script>`,
        { flow: true, ...allow },
      ],
    ];
    for (let i = 0; i < cases.length; i++) {
      const [name, body, opts] = cases[i];
      hits = [];
      const src = path.join(dir, `case-${i}.html`);
      const out = path.join(dir, `case-${i}.pdf`);
      fs.writeFileSync(src, `<!doctype html><html><body><main><h1>probe ${i}</h1>${body}</main></body></html>`);
      await convert(src, { out, ...opts });
      await new Promise((r) => setTimeout(r, 300));
      assert.deepEqual(hits, [], `${name} must not reach internal server`);
      const text = (await extractPages(out)).join(' ');
      assert.equal(text.includes('INTERNAL-SECRET'), false, `${name} must not print INTERNAL-SECRET`);
    }

    // Bundle + replay: zero internal hits during both capture and offline replay.
    hits = [];
    const bSrc = path.join(dir, 'bundle-attack.html');
    const bFile = path.join(dir, 'bundle-attack.colophon.json');
    fs.writeFileSync(
      bSrc,
      `<!doctype html><html><body><main><h1>bundle</h1><iframe src="http://127.0.0.1:${A}/b"></iframe><script>new WebSocket('ws://127.0.0.1:${P}/b-ws');window.open('http://127.0.0.1:${P}/b-pop');</script></main></body></html>`
    );
    await bundle(bSrc, { out: path.join(dir, 'bundle.pdf'), bundleOut: bFile, ...allow });
    assert.deepEqual(hits, [], 'bundle capture must not reach internal server');
    hits = [];
    await replay(bFile, { out: path.join(dir, 'replay.pdf') });
    assert.deepEqual(hits, [], 'bundle replay must not reach internal server');

    // `colophon serve` tenant HTML attempting WS + popup + redirect.
    hits = [];
    const keys = new Map([['k_secgate_1', 'acme']]);
    serve = await createServeServer({ port: 0, keys, workdir: path.join(dir, 'serve'), allowNet: [`127.0.0.1:${A}`] });
    fs.mkdirSync(path.join(dir, 'serve'), { recursive: true });
    const posted = await fetch(`${serve.url}/v1/jobs`, {
      method: 'POST',
      headers: { authorization: 'Bearer k_secgate_1', 'content-type': 'application/json' },
      body: JSON.stringify({
        html: `<!doctype html><html><body><main><h1>tenant</h1><iframe src="http://127.0.0.1:${A}/srv"></iframe><script>new WebSocket('ws://127.0.0.1:${P}/srv-ws');window.open('http://127.0.0.1:${P}/srv-pop');</script></main></body></html>`,
      }),
    });
    assert.equal(posted.status, 202);
    const job = await posted.json();
    const deadline = Date.now() + 60_000;
    let finalJob = null;
    while (Date.now() < deadline) {
      const body = await (await fetch(`${serve.url}/v1/jobs/${job.id}`, { headers: { authorization: 'Bearer k_secgate_1' } })).json();
      if (body.status === 'done' || body.status === 'failed') {
        finalJob = body;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(finalJob, 'serve job finished');
    assert.deepEqual(hits, [], 'colophon serve tenant HTML must not reach internal server');
  } finally {
    if (serve) await serve.close();
    redirector.close();
    internal.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
