/**
 * paper-fidelity.test.mjs — what a screen page does that paper cannot, and the
 * completeness check that has to catch the difference. Every fixture is
 * synthetic and built from a pattern seen in a real document.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compareContentText } from '../src/verify.js';
import { findChromium } from '../src/browser.js';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { markArtifacts } from '../src/artifacts.js';
import { analyzeFlowPdf } from '../src/flow.js';
import { convert, resolveGeometry } from '../src/pipeline.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'bin', 'colophon.js');
const skip = findChromium() ? false : 'Chromium not available';

const PROSE = 'Ordinary prose that takes up room on the sheet. '.repeat(8);

async function run(body, { style = '', args = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-paper-'));
  const input = path.join(dir, 'in.html');
  const out = path.join(dir, 'out.pdf');
  fs.writeFileSync(
    input,
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title><style>body{font-family:sans-serif;margin:0}${style}</style></head><body>${body}</body></html>`
  );
  const r = spawnSync(process.execPath, [CLI, input, '-o', out, ...args], {
    encoding: 'utf8',
    timeout: 120000,
  });
  const pdf = fs.existsSync(out) ? await analyzeFlowPdf(out, resolveGeometry({})) : null;
  fs.rmSync(dir, { recursive: true, force: true });
  return {
    status: r.status,
    log: r.stderr + r.stdout,
    pages: pdf ? pdf.pages : [],
    text: pdf ? pdf.pages.map((p) => p.text).join(' ') : '',
  };
}

test('completeness: a short run cannot take text out of a longer one', () => {
  const res = compareContentText(
    ['Port Harcourt, Rivers State, Nigeria', 'Rivers'],
    ['Rivers', 'Port Harcourt, Rivers State, Nigeria']
  );
  assert.deepEqual(res.missingWords, []);
});

test('completeness: one copy of a repeated line does not excuse a lost copy', () => {
  const res = compareContentText(['Unaffected', 'Unaffected'], ['Unaffected']);
  assert.equal(res.ok, false);
});

test('a stylesheet that is not there fails the run', { skip }, async () => {
  const r = await run('<link rel="stylesheet" href="gone.css"><h1>Invoice</h1>');
  assert.equal(r.status, 1);
  assert.match(r.log, /missing stylesheet: gone\.css/);
});

test('lines cropped by a scroll box or a fixed-height card are printed', { skip }, async () => {
  const lines = (tag) => Array.from({ length: 30 }, (_, i) => `<p>${tag}${i} entry</p>`).join('');
  const r = await run(
    `<div style="height:150px;overflow:auto">${lines('SCROLL')}</div>` +
      `<div style="height:150px;overflow:hidden">${lines('CROP')}</div>`
  );
  assert.equal(r.status, 0, r.log);
  assert.match(r.text, /SCROLL29/);
  assert.match(r.text, /CROP29/);
});

test('print-only hiding is honoured, screen chrome and spacers are dropped', { skip }, async () => {
  const r = await run(
    '<div class="bar">PRINTBUTTON</div><a href="#top" style="position:fixed;right:9px;bottom:9px">Top</a>' +
      `<p>${PROSE}</p><div style="height:90vh"></div>`,
    { style: '@media print{.bar{display:none}}' }
  );
  assert.equal(r.status, 0, r.log);
  assert.doesNotMatch(r.text, /PRINTBUTTON|\bTop\b/);
  assert.equal(r.pages.length, 1);
});

test('a file that swaps in print-only content keeps its screen version', { skip }, async () => {
  const r = await run('<p class="screen">SCREENVERSION</p><p class="paper">PAPERVERSION</p>', {
    style: '.paper{display:none}@media print{.screen{display:none}.paper{display:block}}',
  });
  assert.equal(r.status, 0, r.log);
  assert.match(r.text, /SCREENVERSION/);
});

test('a widget that rewrites itself is captured in one state', { skip }, async () => {
  const r = await run(
    '<div id="w">STATEONE</div><script>let n=0;setInterval(()=>{document.getElementById("w").textContent=++n%2?"STATETWO":"STATEONE"},30)</script>'
  );
  assert.equal(r.status, 0, r.log);
});

test('a long page flows at a readable size instead of shrinking to one sheet', { skip }, async () => {
  const r = await run(Array.from({ length: 40 }, (_, i) => `<p>ROW${i} ${PROSE}</p>`).join(''));
  assert.equal(r.status, 0, r.log);
  assert.ok(r.pages.length > 2, `expected several sheets, got ${r.pages.length}`);
});

test('an oversized decorative numeral near the edge is not called clipped', { skip }, async () => {
  const r = await run(
    `<div style="position:relative;height:220px;overflow:hidden"><span style="position:absolute;right:0;top:-20px;font-size:260px;opacity:.1">2</span><h1>Title</h1></div><p>${PROSE}</p>`,
    { args: ['--flow'] }
  );
  assert.equal(r.status, 0, r.log);
});

test('the browser itself contacts nobody during a conversion', { skip }, async () => {
  const seen = [];
  const proxy = http.createServer((req, res) => {
    seen.push(req.url);
    res.writeHead(403).end();
  });
  proxy.on('connect', (req, socket) => {
    seen.push(req.url);
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${proxy.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-quiet-'));
  fs.writeFileSync(path.join(dir, 'in.html'), '<h1>Quiet</h1>');
  try {
    // Asynchronous spawn: the proxy has to be able to answer while it runs.
    const code = await new Promise((resolve) => {
      spawn(process.execPath, [CLI, path.join(dir, 'in.html'), '-o', path.join(dir, 'out.pdf')], {
        stdio: 'ignore',
        env: { ...process.env, HTTP_PROXY: url, HTTPS_PROXY: url, http_proxy: url, https_proxy: url, NO_PROXY: '', no_proxy: '' },
      }).on('close', resolve);
    });
    assert.equal(code, 0);
    assert.deepEqual(seen, []);
  } finally {
    proxy.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('unmarked painting is declared an artifact, tagged painting is not', () => {
  const out = markArtifacts(Buffer.from('0 0 9 9 re f /P <</MCID 0>> BDC BT (f S) Tj ET EMC 1 1 m 2 2 l S q /X1 Do Q'))
    .toString()
    .replace(/\s+/g, ' ');
  assert.match(out, /\/Artifact BMC 0 0 9 9 re f EMC/);
  assert.match(out, /BDC BT \(f S\) Tj ET EMC/);
  assert.match(out, /\/Artifact BMC 1 1 m 2 2 l S EMC/);
  assert.match(out, /\/Artifact BMC \/X1 Do EMC/);
});

test('the accessible profile wraps list bodies and refuses an image with no alt', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-ua-'));
  const input = path.join(dir, 'in.html');
  const out = path.join(dir, 'out.pdf');
  fs.writeFileSync(input, '<!doctype html><html lang="en"><head><title>t</title></head><body><main><h1>T</h1><ul><li>one <b>two</b></li></ul></main></body></html>');
  const ok = spawnSync(process.execPath, [CLI, input, '-o', out, '--profile', 'accessible'], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  const doc = await PDFDocument.load(fs.readFileSync(out));
  const types = doc.context
    .enumerateIndirectObjects()
    .map(([, o]) => (o instanceof PDFDict ? String(o.get(PDFName.of('S'))) : ''));
  assert.ok(types.includes('/LBody'));

  fs.writeFileSync(input, '<!doctype html><html lang="en"><head><title>t</title></head><body><main><h1>T</h1><img width="9" height="9" src="data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw=="></main></body></html>');
  const bad = spawnSync(process.execPath, [CLI, input, '-o', out, '--profile', 'accessible'], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /no alt attribute/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a script that loops forever is abandoned, not waited on', { skip }, async () => {
  const started = Date.now();
  const r = await run('<h1>x</h1><script>addEventListener("load",()=>setTimeout(()=>{for(;;){}},5))</script>', {
    args: ['--page-timeout', '6000'],
  });
  assert.equal(r.status, 1);
  assert.match(r.log, /did not settle within 6s/);
  assert.ok(Date.now() - started < 60000);
});

test('text removed by a print rule is listed, and --show-hidden keeps it', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colophon-printhidden-'));
  try {
    const file = path.join(dir, 'a.html');
    fs.writeFileSync(file, '<html><head><style>@media print{.t{display:none}}</style></head><body><main><h1>Report</h1><p>Body text here.</p><p class="t">Total billed 184,300</p><button class="t">Print</button></main></body></html>');
    const left = await convert(file, { flow: true, out: path.join(dir, 'a.pdf') });
    assert.equal(left.verification.ok, true);
    assert.deepEqual(left.verification.printHidden, ['Total billed 184,300']);
    const kept = await convert(file, { flow: true, showHidden: true, out: path.join(dir, 'b.pdf') });
    assert.equal(kept.verification.printHidden, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
