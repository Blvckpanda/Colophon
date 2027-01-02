/**
 * content-loss.test.mjs — regression suite for HTML-vs-PDF content
 * completeness, coverage fallback, lazy-image/scroll capture, scroll
 * containers, RTL Arabic probes, browser discovery, and clean CLI errors.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  compareContentText,
  matchProbe,
  DEFAULT_CONTENT_THRESHOLD,
} from '../src/verify.js';
import { findChromium, pinnedChromiumPath, launchOptions } from '../src/browser.js';
import { chromium } from 'playwright';
import { convert } from '../src/pipeline.js';
import { buildReceipt } from '../src/receipt.js';
import { analyzeFlowPdf } from '../src/flow.js';
import { resolveGeometry } from '../src/pipeline.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'bin', 'colophon.js');
const skipBrowser = findChromium() ? false : 'Chromium not available';

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const PROSE =
  'This sentence fills the page with ordinary prose for measuring. '.repeat(6);

function makeTmp(prefix = 'colophon-content-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function pageShell(body, style = '', script = '') {
  return `<!doctype html><html lang='en'><head><meta charset='utf-8'><title>t</title><style>body{font-family:sans-serif;margin:0}${style}</style></head><body>${body}${script}</body></html>`;
}

// ------------------------------------------------------------------ pure tests

test('compareContentText: passes 100% and ignores extra PDF headers/page numbers', () => {
  const res = compareContentText('Invoice 42 Total Due 500 USD', [
    'Running Header 1 / 2 Invoice 42',
    'Running Header 2 / 2 Total Due 500 USD',
  ]);
  assert.equal(res.ok, true);
  assert.equal(res.ratio, 1);
  assert.equal(res.threshold, DEFAULT_CONTENT_THRESHOLD);
  assert.equal(res.missingChars, 0);
  assert.deepEqual(res.missingWords, []);
});

test('compareContentText: fails partial content loss and reports missing words', () => {
  const res = compareContentText(
    'Part 1 KEEP1 KEEP2 KEEP3 KEEP4 KEEP5 KEEP6',
    ['Part 1 KEEP1 KEEP2']
  );
  assert.equal(res.ok, false);
  assert.ok(res.ratio < 0.99);
  assert.ok(res.missingChars > 0);
  for (const word of ['KEEP3', 'KEEP4', 'KEEP5', 'KEEP6']) {
    assert.ok(res.missingWords.includes(word), `expected missing word ${word}`);
  }
});

test('compareContentText: handles RTL visual-order spaced glyphs and custom threshold', () => {
  const res = compareContentText(
    'تقرير مرحبا بالعالم KEEP1',
    ['ﺮ ﻳ ﺮ ﻘ ﺗ KEEP1 ﻢ ﻟ ﺎ ﻌ ﻟ ﺎ ﺑ ﺎ ﺒ ﺣ ﺮ ﻣ']
  );
  assert.equal(res.ok, true);
  assert.equal(res.ratio, 1);
  assert.deepEqual(res.missingWords, []);

  const loose = compareContentText('alpha beta gamma', ['alpha beta'], { threshold: 0.6 });
  assert.equal(loose.ok, true);
  assert.equal(loose.threshold, 0.6);
});

test('matchProbe: matches logical Arabic and mixed LTR+RTL phrases against visual PDF text', () => {
  const visual = 'ﺮ ﻳ ﺮ ﻘ ﺗ KEEP1 ﻢ ﻟ ﺎ ﻌ ﻟ ﺎ ﺑ ﺎ ﺒ ﺣ ﺮ ﻣ';
  assert.equal(matchProbe(visual, 'تقرير'), true);
  assert.equal(matchProbe(visual, 'مرحبا بالعالم'), true);
  assert.equal(matchProbe(visual, 'مرحبا بالعالم KEEP1'), true);
  assert.equal(matchProbe(visual, 'كلمة غير موجودة'), false);
  assert.equal(matchProbe(visual, 'KEEP1'), true);
  assert.equal(matchProbe(visual, 'MISSING9'), false);
});

test('findChromium: respects PLAYWRIGHT_BROWSERS_PATH and prefers pinned over newer build', () => {
  const dir = makeTmp('colophon-pwpath-');
  try {
    const pinned = pinnedChromiumPath();
    const out = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        [
          "import fs from 'node:fs';",
          "import path from 'node:path';",
          "import { findChromium, pinnedChromiumPath } from './src/browser.js';",
          'const p = pinnedChromiumPath();',
          "const root = process.env.PLAYWRIGHT_BROWSERS_PATH;",
          'fs.mkdirSync(path.dirname(p), { recursive: true });',
          "fs.writeFileSync(p, '');",
          "const newerDir = path.join(root, 'chromium-99999', process.platform === 'win32' ? 'chrome-win64' : process.platform === 'darwin' ? 'chrome-mac64/Chromium.app/Contents/MacOS' : 'chrome-linux64');",
          'fs.mkdirSync(newerDir, { recursive: true });',
          "fs.writeFileSync(path.join(newerDir, process.platform === 'win32' ? 'chrome.exe' : process.platform === 'darwin' ? 'Chromium' : 'chrome'), '');",
          'console.log(JSON.stringify({ pinned: p, found: findChromium() }));',
        ].join(' '),
      ],
      {
        cwd: ROOT,
        env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: dir, COLOPHON_CHROMIUM: '', TYMPAN_CHROMIUM: '' },
        encoding: 'utf8',
      }
    );
    assert.equal(out.status, 0, out.stderr);
    const { pinned: resolvedPinned, found } = JSON.parse(out.stdout.trim());
    assert.ok(resolvedPinned.startsWith(dir), `expected pinned path under ${dir}, got ${resolvedPinned}`);
    assert.equal(found, resolvedPinned, 'must prefer pinned Chromium over newer chromium-99999');
    if (pinned) assert.notEqual(resolvedPinned, pinned);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI: invalid COLOPHON_CHROMIUM exits cleanly without a raw Node stack trace', () => {
  const dir = makeTmp('colophon-cli-err-');
  try {
    const html = path.join(dir, 'doc.html');
    fs.writeFileSync(html, pageShell('<main><p>hello</p></main>'));
    const missing = path.join(dir, 'no-such-chrome.exe');
    const r = spawnSync(process.execPath, [CLI, html, '-o', path.join(dir, 'out.pdf')], {
      cwd: ROOT,
      env: { ...process.env, COLOPHON_CHROMIUM: missing },
      encoding: 'utf8',
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /COLOPHON_CHROMIUM/);
    assert.doesNotMatch(r.stderr, /\n\s+at findChromium\b/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --------------------------------------------------------------- browser suite

const AUDIT_PAGES = [
  {
    name: 'after_main',
    html: pageShell(
      '<main><section><h2>Part 1</h2><p>KEEP1 lorem ipsum dolor sit amet.</p></section>' +
        '<section><h2>Part 2</h2><p>KEEP2 lorem ipsum dolor sit amet.</p></section>' +
        '<section><h2>Part 3</h2><p>KEEP3 lorem ipsum dolor sit amet.</p></section></main>' +
        '<div><h2>Appendix</h2><p>KEEP4 after main.</p><h2>Terms</h2><p>KEEP5 terms.</p></div>'
    ),
  },
  {
    name: 'app_scroller',
    html: pageShell(
      `<div class='app'><h1>Report</h1>${Array.from({ length: 12 }, (_, i) => `<p>KEEP${i + 1} ${PROSE}</p>`).join('')}</div>`,
      'html,body{height:100%;overflow:hidden}.app{height:100vh;overflow:auto}'
    ),
  },
  {
    name: 'aside_nav',
    html: pageShell(
      '<header><p>KEEP1 header</p></header>' +
        '<main><section><h2>Part 2</h2><p>KEEP2 lorem ipsum dolor sit amet.</p></section>' +
        '<section><h2>Part 3</h2><p>KEEP3 lorem ipsum dolor sit amet.</p></section></main>' +
        '<aside><p>KEEP4 sidebar note</p></aside><footer>KEEP5 footer</footer>'
    ),
  },
  {
    name: 'canvas_chart',
    html: pageShell(
      "<main><section><h2>Chart</h2><canvas id='c' width='400' height='200'></canvas><p>KEEP1</p></section></main>",
      '',
      "<script>const x=document.getElementById('c').getContext('2d');x.fillStyle='#c00';x.fillRect(0,0,400,200)</script>"
    ),
  },
  {
    name: 'fixed_header',
    html: pageShell(
      "<header style='position:fixed;top:0;left:0;right:0;height:60px;background:#222;color:#fff'>Acme KEEP1</header>" +
        "<main style='padding-top:70px'><section><h2>Part 2</h2><p>KEEP2 lorem ipsum dolor sit amet.</p></section>" +
        '<section><h2>Part 3</h2><p>KEEP3 lorem ipsum dolor sit amet.</p></section>' +
        '<section><h2>Part 4</h2><p>KEEP4 lorem ipsum dolor sit amet.</p></section></main>'
    ),
  },
  {
    name: 'huge_section',
    html: pageShell(
      `<main><section><h2>Ledger</h2><table>${Array.from({ length: 200 }, (_, i) => `<tr><td>KEEP${i + 1}</td><td>Row description text</td><td>100.00</td></tr>`).join('')}</table></section></main>`
    ),
  },
  {
    name: 'lazy_img',
    html: pageShell(
      `<main><section><h2>Part 1</h2><p>KEEP1 lorem ipsum dolor sit amet.</p><div style='height:4000px'></div></section>` +
        `<section><h2>Part 2</h2><p>KEEP2 lorem ipsum dolor sit amet.</p><img loading='lazy' width='100' height='100' src='${TINY_PNG}'></section></main>`
    ),
  },
  {
    name: 'plain_article',
    html: pageShell(
      `<article><h1>Title</h1>${Array.from({ length: 10 }, (_, i) => `<h2>H${i + 1}</h2><p>KEEP${i + 1} ${PROSE}</p>`).join('')}</article>`
    ),
  },
  {
    name: 'rtl',
    html: pageShell(
      "<main><section dir='rtl' lang='ar'><h2>تقرير</h2><p>مرحبا بالعالم KEEP1</p></section></main>"
    ),
    probe: 'مرحبا بالعالم',
  },
  {
    name: 'scroll_reveal',
    html: pageShell(
      "<main><section><h2>Part 1</h2><p>KEEP1 lorem ipsum dolor sit amet.</p></section>" +
        "<section style='margin-top:1600px' class='r'><h2>Pricing</h2><p>KEEP2 revealed on scroll.</p></section></main>",
      '.r{opacity:0;transform:translateY(30px);transition:.4s}.r.in{opacity:1;transform:none}',
      "<script>const o=new IntersectionObserver(es=>es.forEach(e=>e.isIntersecting&&e.target.classList.add('in')));document.querySelectorAll('.r').forEach(e=>o.observe(e))</script>"
    ),
  },
  {
    name: 'sections_in_one_wrapper',
    html: pageShell(
      '<div><section><h2>Part 1</h2><p>KEEP1 lorem ipsum dolor sit amet.</p></section>' +
        '<section><h2>Part 2</h2><p>KEEP2 lorem ipsum dolor sit amet.</p></section></div>' +
        '<div><section><h2>Part 3</h2><p>KEEP3 lorem ipsum dolor sit amet.</p></section>' +
        '<section><h2>Part 4</h2><p>KEEP4 lorem ipsum dolor sit amet.</p></section></div>'
    ),
  },
  {
    name: 'sibling_of_sections',
    html: pageShell(
      '<main><section><h2>Part 1</h2><p>KEEP1 lorem ipsum dolor sit amet.</p></section>' +
        '<div><p>KEEP2 loose div between sections.</p></div>' +
        '<section><h2>Part 3</h2><p>KEEP3 lorem ipsum dolor sit amet.</p></section>' +
        '<p>KEEP4 loose paragraph.</p></main>'
    ),
  },
  {
    name: 'two_mains_tabs',
    html: pageShell(
      `<div id='root'><div class='content'>${Array.from({ length: 6 }, (_, i) => `<div class='card'><h3>C${i + 1}</h3><p>KEEP${i + 1} ${PROSE}</p></div>`).join('')}</div></div>`
    ),
  },
];

test('content-loss suite: all 13 recoverable audit patterns keep >=99% text in section and flow', { skip: skipBrowser, timeout: 240_000 }, async () => {
  const dir = makeTmp('colophon-audit13-');
  const browser = await chromium.launch(launchOptions({}));
  try {
    for (const item of AUDIT_PAGES) {
      const htmlPath = path.join(dir, `${item.name}.html`);
      fs.writeFileSync(htmlPath, item.html);
      for (const flow of [false, true]) {
        const outPath = path.join(dir, `${item.name}.${flow ? 'flow' : 'sec'}.pdf`);
        const res = await convert(htmlPath, {
          out: outPath,
          browser,
          flow,
          ...(item.probe ? { probe: item.probe } : {}),
        });
        assert.equal(
          res.verification.ok,
          true,
          `${item.name} (${flow ? 'flow' : 'section'}) failed: ${JSON.stringify(res.verification)}`
        );
        assert.ok(
          res.verification.content && res.verification.content.ratio >= 0.99,
          `${item.name} (${flow ? 'flow' : 'section'}) ratio=${res.verification.content?.ratio}`
        );
        if (item.probe) {
          if (flow) assert.equal(res.verification.probeOk, true, `${item.name} flow probe`);
          else assert.equal(res.verification.outputs[0].probeOk, true, `${item.name} section probe`);
        }
      }
    }
  } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('content-loss suite: fixed_height_card fails loudly with missing words and receipt check', { skip: skipBrowser, timeout: 90_000 }, async () => {
  const dir = makeTmp('colophon-clipped-');
  try {
    const htmlPath = path.join(dir, 'fixed_height_card.html');
    fs.writeFileSync(
      htmlPath,
      pageShell(
        "<main><section><h2>Card</h2><div style='height:48px;overflow:hidden'>" +
          Array.from({ length: 10 }, (_, i) => `<p>KEEP${i + 1} line item</p>`).join('') +
          '</div></section><section><h2>Part 11</h2><p>KEEP11 lorem ipsum dolor sit amet.</p></section></main>'
      )
    );
    const outPath = path.join(dir, 'card.pdf');
    const res = await convert(htmlPath, { out: outPath, flow: true });
    assert.equal(res.verification.ok, false);
    assert.equal(res.verification.content.ok, false);
    assert.ok(res.verification.content.ratio < 0.8);
    assert.ok(res.verification.content.missingWords.some((w) => w.includes('KEEP10')));

    const receipt = buildReceipt(res, { input: 'fixed_height_card.html' });
    assert.equal(receipt.status, 'failed');
    const cc = receipt.checks.find((c) => c.id === 'content-completeness');
    assert.ok(cc && cc.ok === false, `expected failed content-completeness check: ${JSON.stringify(receipt.checks)}`);

    const cli = spawnSync(process.execPath, [CLI, htmlPath, '-o', path.join(dir, 'cli.pdf')], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    assert.equal(cli.status, 1);
    assert.match(cli.stderr, /missing text:/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('content-loss suite: redacted hybrid post-</main> tall doc with lazy images auto-flows cleanly', { skip: skipBrowser, timeout: 90_000 }, async () => {
  const dir = makeTmp('colophon-hybrid-');
  try {
    const htmlPath = path.join(dir, 'hybrid.html');
    const extraBlocks = Array.from(
      { length: 9 },
      (_, i) =>
        `<div class='block'><h2>Topic ${i + 1}</h2><p>TOPIC${i + 1} ${PROSE}</p><img loading='lazy' width='200' height='120' src='${TINY_PNG}'></div>`
    ).join('');
    fs.writeFileSync(
      htmlPath,
      pageShell(
        `<main><section><h2>Intro 1</h2><p>INTRO1 ${PROSE}</p></section>` +
          `<section><h2>Intro 2</h2><p>INTRO2 ${PROSE}</p></section>` +
          `<section><h2>Intro 3</h2><p>INTRO3 ${PROSE}</p></section></main>` +
          `<div class='two'>${extraBlocks}</div>`,
        'body{overflow-x:hidden}.block{padding:16px 0}'
      )
    );
    const outPath = path.join(dir, 'hybrid.pdf');
    const res = await convert(htmlPath, { out: outPath });
    assert.equal(res.detection.strategy, 'whole-document');
    assert.equal(res.detection.fallbackFrom, 'semantic-children');
    assert.equal(res.layout, 'flow', 'oversized whole-document fallback should auto-flow');
    assert.equal(res.verification.ok, true, JSON.stringify(res.verification));
    assert.equal(res.verification.content.ok, true);
    assert.ok(res.verification.content.ratio >= 0.99);
    const analysis = await analyzeFlowPdf(outPath, resolveGeometry({}));
    const totalImages = analysis.pages.reduce((sum, p) => sum + p.imageOps, 0);
    assert.ok(totalImages >= 9, `expected all 9 lazy images in PDF, got ${totalImages}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
