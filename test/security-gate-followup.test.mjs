/**
 * security-gate-followup.test.mjs: routes that stayed open after 84b73e5.
 * The attack cases need Chromium and skip without it. Everything stays on 127.0.0.1.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import { isPrivateAddress } from '../src/security.js';
import { convert } from '../src/index.js';
import { findChromium } from '../src/browser.js';

const noChromium = !findChromium() && 'no Chromium';
const listen = async (server) => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  server.unref();
  return server.address().port;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('NAT64 addresses are judged on the IPv4 address they carry', () => {
  assert.equal(isPrivateAddress('64:ff9b::a9fe:a9fe'), true);
  assert.equal(isPrivateAddress('64:ff9b::7f00:1'), true);
  assert.equal(isPrivateAddress('64:ff9b::808:808'), false);
  assert.equal(isPrivateAddress('64:ff9b:1::1'), true);
});

/** An internal service that records everything reaching it, over TCP or UDP. */
async function victim() {
  const hits = [];
  const server = http.createServer((q, r) => {
    hits.push(q.url);
    r.writeHead(200, { 'content-type': 'text/html' });
    r.end('<h1>INTERNAL</h1>');
  });
  server.on('upgrade', (q, s) => { hits.push('ws ' + q.url); s.destroy(); });
  server.on('connection', () => hits.push('tcp'));
  const port = await listen(server);
  const udp = dgram.createSocket('udp4');
  udp.on('message', () => hits.push('udp'));
  await new Promise((r) => udp.bind(0, '127.0.0.1', r));
  udp.unref();
  return { hits, port, udpPort: udp.address().port };
}

async function render(body, options = {}, input) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'netguard-'));
  const file = path.join(dir, 'd.html');
  fs.writeFileSync(file, `<!doctype html><html><body><main><h1>probe</h1>${body}</main></body></html>`);
  const result = await convert(input || file, { out: path.join(dir, 'd.pdf'), ...options });
  await sleep(500);
  return result;
}

test('a page cannot reach a local service by any route', { skip: noChromium }, async (t) => {
  const v = await victim();
  const redirector = await listen(
    http.createServer((q, r) => {
      r.writeHead(302, { location: `http://127.0.0.1:${v.port}/after-redirect` });
      r.end();
    })
  );
  const allow = { allowNet: [`127.0.0.1:${redirector}`] };
  const ws = `new WebSocket('ws://127.0.0.1:${v.port}/ws')`;
  const cases = {
    'redirected image': [`<img src="http://127.0.0.1:${redirector}/a">`, allow],
    'redirected iframe': [`<iframe src="http://127.0.0.1:${redirector}/b"></iframe>`, allow],
    websocket: [`<script>${ws}</script>`, {}],
    'websocket, offline': [`<script>${ws}</script>`, { offline: true }],
    'websocket in a worker': [`<script>new Worker(URL.createObjectURL(new Blob([${JSON.stringify(ws)}])))</script>`, {}],
    popup: [`<script>window.open('http://127.0.0.1:${v.port}/popup')</script>`, {}],
    'popup, offline': [`<script>window.open('http://127.0.0.1:${v.port}/popup')</script>`, { offline: true }],
    preconnect: [`<link rel="preconnect" href="http://127.0.0.1:${v.port}">`, {}],
    'webrtc, offline': [
      `<script>try { const pc = new RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:${v.udpPort}'}]});
        pc.createDataChannel('x'); pc.createOffer().then((o) => pc.setLocalDescription(o)); } catch {}</script>`,
      { offline: true },
    ],
    'webrtc in an iframe': [
      `<iframe srcdoc="<script>const pc = new RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:${v.udpPort}'}]});pc.createDataChannel('x');pc.createOffer().then((o)=>pc.setLocalDescription(o));</script>"></iframe>`,
      {},
    ],
    webrtc: [
      `<script>try { const pc = new RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:${v.udpPort}'}]});
        pc.createDataChannel('x'); pc.createOffer().then((o) => pc.setLocalDescription(o)); } catch {}</script>`,
      {},
    ],
  };
  for (const [name, [body, options]] of Object.entries(cases)) {
    await t.test(name, async () => {
      v.hits.length = 0;
      await render(body, options).catch(() => {});
      assert.deepEqual(v.hits, []);
    });
  }
});

test('a source URL that redirects to a blocked address fails instead of printing blank', { skip: noChromium }, async () => {
  const v = await victim();
  const redirector = await listen(
    http.createServer((q, r) => {
      r.writeHead(302, { location: `http://127.0.0.1:${v.port}/admin` });
      r.end();
    })
  );
  await assert.rejects(
    render('', { allowNet: [`127.0.0.1:${redirector}`] }, `http://127.0.0.1:${redirector}/`),
    /blocked/
  );
  assert.deepEqual(v.hits, []);
});

test('allowed traffic still gets through, and a plain document reports no blocks', { skip: noChromium }, async () => {
  const v = await victim();
  await render(`<img src="http://127.0.0.1:${v.port}/logo"><script>new WebSocket('ws://127.0.0.1:${v.port}/live')</script>`, {
    allowNet: [`127.0.0.1:${v.port}`],
  });
  assert.ok(v.hits.includes('/logo'), 'allowlisted image loaded');
  assert.ok(v.hits.includes('ws /live'), 'allowlisted websocket connected');
  const plain = await render('<p>nothing remote</p>');
  assert.equal(plain.blockedRequests, 0);
});

test('a redirect to a private address is not followed while bundling', { skip: noChromium }, async () => {
  const v = await victim();
  const redirector = await listen(
    http.createServer((q, r) => {
      r.writeHead(302, { location: `http://127.0.0.1:${v.port}/secret.png` });
      r.end();
    })
  );
  const { bundle } = await import('../src/index.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'netguard-'));
  const file = path.join(dir, 'd.html');
  fs.writeFileSync(file, `<!doctype html><html><body><main><h1>b</h1><img src="http://127.0.0.1:${redirector}/a.png"></main></body></html>`);
  await bundle(file, { out: path.join(dir, 'a.pdf'), bundleOut: path.join(dir, 'b.json'), allowNet: [`127.0.0.1:${redirector}`] });
  assert.deepEqual(v.hits, []);
});

test('a bundle with a redirected asset replays offline to the same bytes', { skip: noChromium }, async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const hits = [];
  const port = await listen(
    http.createServer((q, r) => {
      hits.push(q.url);
      if (q.url === '/moved.png') { r.writeHead(302, { location: '/real.png' }); return r.end(); }
      r.writeHead(200, { 'content-type': 'image/png' });
      r.end(png);
    })
  );
  const { bundle, replay } = await import('../src/index.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'netguard-'));
  const file = path.join(dir, 'd.html');
  fs.writeFileSync(file, `<!doctype html><html><body><main><h1>b</h1><img src="http://127.0.0.1:${port}/moved.png" width="80" height="80"></main></body></html>`);
  const captured = await bundle(file, { out: path.join(dir, 'a.pdf'), bundleOut: path.join(dir, 'b.json'), allowNet: [`127.0.0.1:${port}`] });
  hits.length = 0;
  await replay(path.join(dir, 'b.json'), { out: path.join(dir, 'r.pdf') });
  const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  assert.deepEqual(hits, []);
  assert.equal(sha(path.join(dir, 'r.pdf')), sha(path.join(dir, 'a.pdf')));
  assert.ok(captured);
});
