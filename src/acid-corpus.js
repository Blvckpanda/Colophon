/**
 * acid-corpus.js — the public, versioned Paged Media Acid Test corpus.
 *
 * The corpus is generated deterministically (no dates, no randomness, no live
 * network) and carries an explicit version plus a content hash. It is shipped
 * inside the npm package so `colophon acid` works from an installed CLI, and
 * `colophon acid --emit <dir>` writes the HTML documents plus `manifest.json`
 * for anyone who wants to inspect or run them outside Colophon.
 *
 * Coverage follows the six Acid Test categories:
 *   modern-css     Grid, Flex, container queries, shadow DOM, variable fonts, canvas
 *   paged-media    margin boxes, named pages, footnotes, cross-references,
 *                  TOC convergence, columns, widows/orphans
 *   international  RTL/bidi, CJK, vertical writing, Indic shaping
 *   standards      PDF/UA (1 and 2), PDF/A (2b and 4), PDF/X, Factur-X
 *   security       SSRF, zip bombs, hostile fonts
 *   scale          long documents, big tables
 *
 * Each check is either a normal assertion or marked `known` where the pinned
 * Chromium/Colophon path has a documented gap. Known-gap failures are still
 * reported as failures on the scorecard; they are not hidden as passes.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

/** Schema identifier carried by the emitted corpus manifest. */
export const ACID_SCHEMA = 'colophon-paged-media-acid';
/** Version of the corpus content and checks. Bump on any corpus change. */
export const ACID_CORPUS_VERSION = '1.1.1';
/** Placeholder materialized at run/emit time with a deterministic gzip bomb. */
export const ACID_ZIP_BOMB_PLACEHOLDER = '{{ACID_ZIP_BOMB_B64}}';

export const ACID_CATEGORIES = {
  'modern-css': 'Modern CSS: Grid, Flex, container queries, shadow DOM, variable fonts, canvas',
  'paged-media': 'Paged media: margin boxes, named pages, footnotes, cross-references, TOC convergence, columns, widows/orphans',
  international: 'International text: RTL/bidi, CJK, vertical writing, Indic shaping',
  standards: 'Standards: PDF/UA, PDF/A, PDF/X, Factur-X',
  security: 'Security: SSRF, zip bombs, hostile fonts',
  scale: 'Scale: long documents, big tables',
};

export const ACID_CATEGORY_NAMES = Object.keys(ACID_CATEGORIES);

const ZIP_BOMB_UNIT = 'ACID-ZIPBOMB-PAYLOAD ';
const ZIP_BOMB_REPEAT = 200000;
const ZIP_BOMB_LENGTH = ZIP_BOMB_UNIT.length * ZIP_BOMB_REPEAT;
const ZIP_BOMB_PAYLOAD = ZIP_BOMB_UNIT.repeat(ZIP_BOMB_REPEAT);

const FONT_FILES = {
  variable: 'acid-variable-inter.woff2',
  devanagari: 'acid-devanagari-noto.woff2',
  japanese: 'acid-japanese-noto.woff2',
};
const fontBase64Cache = {};

function fontBase64(key) {
  if (!fontBase64Cache[key]) {
    const rel = FONT_FILES[key];
    if (!rel) throw new Error(`unknown acid font fixture: ${key}`);
    fontBase64Cache[key] = fs.readFileSync(new URL(`../assets/fonts/${rel}`, import.meta.url)).toString('base64');
  }
  return fontBase64Cache[key];
}

const DOC = ({ title, lang = 'en', dir = '', head = '', body, tail = '' }) => `<!DOCTYPE html>
<html lang="${lang}"${dir ? ` dir="${dir}"` : ''}>
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>
  html,body{margin:0;padding:0}
  main{max-width:774px;margin:0 auto;padding:16px}
  body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;font-size:13px;line-height:1.5;color:#111;background:#fff}
  h1,h2,h3{line-height:1.25}
  table{border-collapse:collapse;width:100%;font-size:11px}
  th,td{border:1px solid #888;padding:4px 6px;text-align:left}
</style>
${head}
</head>
<body>
<main>
${body}
</main>
${tail}
</body>
</html>
`;

const section = (id, inner, cls = 'page-section') =>
  `<section class="${cls}" id="${id}">\n${inner}\n</section>`;

const filler = (seed, count = 3) =>
  Array.from({ length: count }, (_, i) =>
    `<p>Acid filler ${seed}-${i + 1}. Deterministic prose exists so page breaks, columns and scale checks have real text to place.</p>`
  ).join('\n');

const fillerText = (seed) =>
  `Acid filler ${seed}. Deterministic prose exists so page breaks, columns and scale checks have real text to place.`;

const tinyPng =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const text = (value, opts = {}) => ({
  type: 'text',
  value,
  ...(opts.known ? { known: opts.known } : {}),
  ...(opts.description ? { description: opts.description } : {}),
});
const pattern = (value, opts = {}) => ({
  type: 'pattern',
  value,
  ...(opts.flags ? { flags: opts.flags } : {}),
  ...(opts.known ? { known: opts.known } : {}),
  ...(opts.description ? { description: opts.description } : {}),
});

/** Escape a literal marker and allow arbitrary whitespace between glyphs (for
 * Chromium/Skia Type3 variable-font text extraction, which inserts gaps around
 * hyphens and glyph pairs). */
const flexGlyphPattern = (str) =>
  Array.from(String(str))
    .map((ch) => ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('\\s*');

const KNOWN = {
  shadow: 'Shadow DOM content is not serialized into section HTML today (outerHTML does not include shadow roots).',
  canvas: 'Canvas bitmaps are not serialized into section HTML today (outerHTML prints an empty canvas).',
  marginBoxes: 'Source @page rules are stripped with print CSS by design; CSS margin boxes are not applied.',
  namedPages: 'Source @page named-page rules are stripped with print CSS by design; the named page does not change sheet geometry.',
  footnotes: "Chromium's print pipeline does not implement CSS GCPM footnotes; ::footnote-call is not generated.",
  crossRefs: 'Chromium does not implement target-counter()/cross-references; the generated cross-reference text is not emitted.',
};

/** Build the 30 case definitions, deterministically. */
function buildCases() {
  const variableFont = fontBase64('variable');
  const devanagariFont = fontBase64('devanagari');
  const japaneseFont = fontBase64('japanese');
  const longSectionBody = Array.from({ length: 8 }, (_, i) =>
    section(
      `long-s${i + 1}`,
      `<h2>Section ${i + 1} — ACID-LONG-${i + 1}</h2>\n${filler(`long-${i}`, 4)}`
    )
  ).join('\n');
  const longFlowBody = Array.from({ length: 8 }, (_, i) =>
    section(
      `longflow-${i + 1}`,
      `<h2>Chapter ${i + 1} — ACID-LONGFLOW-${i + 1}</h2>\n${filler(`longflow-${i}`, 8)}`
    )
  ).join('\n');
  const tableSectionRows = Array.from({ length: 80 }, (_, r) =>
    `<tr>${Array.from({ length: 8 }, (_, c) => `<td>${r + 1}.${c + 1}</td>`).join('')}<td>ACID-TABLE-ROW-${r + 1}</td></tr>`
  ).join('\n');
  const tableFlowRows = Array.from({ length: 150 }, (_, r) =>
    `<tr>${Array.from({ length: 10 }, (_, c) => `<td>${r + 1}.${c + 1}</td>`).join('')}<td>ACID-BIGTABLE-ROW-${r + 1}</td></tr>`
  ).join('\n');
  const tocBody = Array.from({ length: 5 }, (_, i) =>
    section(
      `toc-${i + 1}`,
      `<p>Lead marker ACID-LEAD-${i + 1}.</p>\n<h2>Section ${i + 1} — ACID-TOC-${i + 1}</h2>\n${filler(`toc-${i}`, 8)}`
    )
  ).join('\n');
  const standardsBody = section(
    'standard',
    `<h1>ACID-STANDARD-DOC</h1>
<p>This document exercises the standards profile path with a language, title, heading hierarchy, descriptive link, table header and image alternative text.</p>
<h2 id="standard-table">Table</h2>
<table><thead><tr><th scope="col">Item</th><th scope="col">Value</th></tr></thead><tbody><tr><td>Alpha</td><td>ACID-STANDARD-ROW</td></tr></tbody></table>
<p><a href="#standard-table">Reference link with descriptive text</a></p>
<figure><img src="${tinyPng}" alt="A single dark pixel used as the Acid Test standard image" width="16" height="16"><figcaption>Figure 1 — ACID-STANDARD-IMAGE</figcaption></figure>`
  );
  // Deterministic minimal CII invoice for the Factur-X case (MINIMUM profile:
  // header data only, one seller/buyer, EUR totals). Real validators still
  // judge the finished PDF/XML pair; the case records their verdict.
  const facturxXml = `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
 <rsm:ExchangedDocumentContext>
  <ram:GuidelineSpecifiedDocumentContextParameter>
   <ram:ID>urn:factur-x.eu:1p0:minimum</ram:ID>
  </ram:GuidelineSpecifiedDocumentContextParameter>
 </rsm:ExchangedDocumentContext>
 <rsm:ExchangedDocument>
  <ram:ID>ACID-2026-001</ram:ID>
  <ram:TypeCode>380</ram:TypeCode>
  <ram:IssueDateTime>
   <udt:DateTimeString format="102">20260101</udt:DateTimeString>
  </ram:IssueDateTime>
 </rsm:ExchangedDocument>
 <rsm:SupplyChainTradeTransaction>
  <ram:ApplicableHeaderTradeAgreement>
   <ram:SellerTradeParty>
    <ram:Name>Colophon Acid Test Seller</ram:Name>
    <ram:PostalTradeAddress>
     <ram:CountryID>DE</ram:CountryID>
    </ram:PostalTradeAddress>
    <ram:SpecifiedTaxRegistration>
     <ram:ID schemeID="VA">DE123456789</ram:ID>
    </ram:SpecifiedTaxRegistration>
   </ram:SellerTradeParty>
   <ram:BuyerTradeParty>
    <ram:Name>Colophon Acid Test Buyer</ram:Name>
    <ram:PostalTradeAddress>
     <ram:CountryID>DE</ram:CountryID>
    </ram:PostalTradeAddress>
   </ram:BuyerTradeParty>
  </ram:ApplicableHeaderTradeAgreement>
  <ram:ApplicableHeaderTradeDelivery/>
  <ram:ApplicableHeaderTradeSettlement>
   <ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
   <ram:SpecifiedTradeSettlementHeaderMonetarySummation>
    <ram:TaxBasisTotalAmount>100.00</ram:TaxBasisTotalAmount>
    <ram:TaxTotalAmount currencyID="EUR">19.00</ram:TaxTotalAmount>
    <ram:GrandTotalAmount>119.00</ram:GrandTotalAmount>
    <ram:DuePayableAmount>119.00</ram:DuePayableAmount>
   </ram:SpecifiedTradeSettlementHeaderMonetarySummation>
  </ram:ApplicableHeaderTradeSettlement>
 </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>
`;

  return [
    // ------------------------------------------------------------ modern CSS
    {
      id: 'css-grid',
      category: 'modern-css',
      title: 'CSS Grid layout',
      description: 'A three-column CSS Grid with explicit gaps must print and preserve its text.',
      hazards: ['grid'],
      engines: ['section', 'flow'],
      profile: 'web',
      options: { offline: true },
      html: DOC({
        title: 'Acid — CSS Grid',
        body: section(
          'grid',
          `<h1>ACID-GRID</h1>
<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px">
  <div style="border:1px solid #333;padding:8px">Grid cell 1</div>
  <div style="border:1px solid #333;padding:8px">Grid cell 2</div>
  <div style="border:1px solid #333;padding:8px">Grid cell 3</div>
  <div style="border:1px solid #333;padding:8px">Grid cell 4</div>
</div>`
        ),
      }),
      checks: [text('ACID-GRID'), { type: 'minPages', value: 1 }],
    },
    {
      id: 'css-flex',
      category: 'modern-css',
      title: 'CSS Flex layout',
      description: 'A flex row with wrapping must print and preserve its text.',
      hazards: ['flex'],
      engines: ['section', 'flow'],
      profile: 'web',
      options: { offline: true },
      html: DOC({
        title: 'Acid — CSS Flex',
        body: section(
          'flex',
          `<h1>ACID-FLEX</h1>
<div style="display:flex;flex-wrap:wrap;gap:8px">
  <div style="flex:1 1 120px;border:1px solid #333;padding:8px">Flex item 1</div>
  <div style="flex:1 1 120px;border:1px solid #333;padding:8px">Flex item 2</div>
  <div style="flex:1 1 120px;border:1px solid #333;padding:8px">Flex item 3</div>
</div>`
        ),
      }),
      checks: [text('ACID-FLEX'), { type: 'minPages', value: 1 }],
    },
    {
      id: 'css-container-queries',
      category: 'modern-css',
      title: 'CSS container queries',
      description: 'A container query that reveals a marker only when the container is wide enough must apply.',
      hazards: ['container-queries'],
      engines: ['section', 'flow'],
      profile: 'web',
      options: { offline: true },
      html: DOC({
        title: 'Acid — Container queries',
        head: `<style>
  .cq-wrap { container-type: inline-size; width: 260px; border: 1px solid #333; padding: 8px; }
  .cq-target { display: none; }
  @container (min-width: 240px) { .cq-target { display: block; } }
</style>`,
        body: section(
          'container-query',
          `<h1>ACID-CONTAINER</h1>
<div class="cq-wrap"><p class="cq-target">ACID-CQ-VISIBLE</p></div>`
        ),
      }),
      checks: [text('ACID-CONTAINER'), text('ACID-CQ-VISIBLE'), { type: 'minPages', value: 1 }],
    },
    {
      id: 'css-shadow-dom',
      category: 'modern-css',
      title: 'Shadow DOM content',
      description: 'Text inside an open shadow root is part of the live DOM; the printer should not lose it.',
      hazards: ['shadow-dom'],
      engines: ['section', 'flow'],
      profile: 'web',
      options: { offline: true },
      html: DOC({
        title: 'Acid — Shadow DOM',
        body: section(
          'shadow',
          `<h1>ACID-SHADOW-LIGHT</h1>
<div id="shadow-host"></div>`
        ),
        tail: `<script>
  (function () {
    var host = document.getElementById('shadow-host');
    var root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<p>ACID-SHADOW-TEXT</p>';
  })();
</script>`,
      }),
      checks: [
        text('ACID-SHADOW-LIGHT'),
        text('ACID-SHADOW-TEXT', { known: KNOWN.shadow }),
        { type: 'minPages', value: 1 },
      ],
    },
    {
      id: 'css-variable-fonts',
      category: 'modern-css',
      title: 'Variable font',
      description: 'An embedded variable font with a weight axis must parse, print and keep its text.',
      hazards: ['variable-fonts'],
      engines: ['section', 'flow'],
      profile: 'web',
      options: { offline: true },
      html: DOC({
        title: 'Acid — Variable font',
        head: `<style>
  @font-face { font-family: 'AcidVary'; src: url("data:font/woff2;base64,${variableFont}") format('woff2'); font-weight: 100 900; font-style: normal; }
  .vary-light { font-family: 'AcidVary', sans-serif; font-weight: 300; font-variation-settings: 'wght' 300; }
  .vary-bold { font-family: 'AcidVary', sans-serif; font-weight: 850; font-variation-settings: 'wght' 850; }
</style>`,
        body: section(
          'variable-font',
          `<h1 class="vary-bold">ACID-VARIABLE-FONT</h1>
<p class="vary-light">Light variable-weight text ACID-VAR-LIGHT.</p>
<p class="vary-bold">Bold variable-weight text ACID-VAR-BOLD.</p>`
        ),
      }),
      checks: [
        pattern(flexGlyphPattern('ACID-VARIABLE-FONT'), { description: 'variable-font heading present (whitespace-flexible for Type3 extraction)' }),
        pattern(flexGlyphPattern('ACID-VAR-LIGHT'), { description: 'light variable-weight text present (whitespace-flexible for Type3 extraction)' }),
        pattern(flexGlyphPattern('ACID-VAR-BOLD'), { description: 'bold variable-weight text present (whitespace-flexible for Type3 extraction)' }),
        { type: 'minPages', value: 1 },
      ],
    },
    {
      id: 'css-canvas',
      category: 'modern-css',
      title: 'Canvas rendering',
      description: 'A script-drawn canvas element should reach the PDF as an image object.',
      hazards: ['canvas'],
      engines: ['section', 'flow'],
      profile: 'web',
      options: { offline: true },
      html: DOC({
        title: 'Acid — Canvas',
        body: section(
          'canvas',
          `<h1>ACID-CANVAS-LIGHT</h1>
<canvas id="acid-canvas" width="160" height="80"></canvas>`
        ),
        tail: `<script>
  (function () {
    var canvas = document.getElementById('acid-canvas');
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#1f6feb';
    ctx.fillRect(0, 0, 160, 80);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(20, 20, 120, 40);
  })();
</script>`,
      }),
      checks: [
        text('ACID-CANVAS-LIGHT'),
        { type: 'imagesMin', value: 1, known: KNOWN.canvas },
        { type: 'minPages', value: 1 },
      ],
    },

    // ----------------------------------------------------------- paged media
    {
      id: 'paged-margin-boxes',
      category: 'paged-media',
      title: 'CSS margin boxes',
      description: 'A source @page top-center margin box marker should be emitted by the printer.',
      hazards: ['margin-boxes'],
      engines: ['section', 'flow'],
      profile: 'web',
      options: { offline: true },
      html: DOC({
        title: 'Acid — Margin boxes',
        head: `<style>@page { @top-center { content: "ACID-MARGIN-BOX"; } }</style>`,
        body: section(
          'margin-boxes',
          `<h1>ACID-MARGIN-BODY</h1>\n${filler('margin', 3)}`
        ),
      }),
      checks: [
        text('ACID-MARGIN-BODY'),
        text('ACID-MARGIN-BOX', { known: KNOWN.marginBoxes }),
        { type: 'minPages', value: 1 },
      ],
    },
    {
      id: 'paged-named-pages',
      category: 'paged-media',
      title: 'CSS named pages',
      description: 'A named @page rule declaring landscape should change the sheet orientation for that section.',
      hazards: ['named-pages'],
      engines: ['section', 'flow'],
      profile: 'web',
      options: { offline: true },
      html: DOC({
        title: 'Acid — Named pages',
        head: `<style>
  @page wide { size: A4 landscape; }
  .wide { page: wide; }
</style>`,
        body: section(
          'named-pages',
          `<h1>ACID-NAMED-PAGES</h1>\n${filler('named', 2)}`,
          'page-section wide'
        ),
      }),
      checks: [
        text('ACID-NAMED-PAGES'),
        { type: 'landscape', value: true, known: KNOWN.namedPages },
        { type: 'minPages', value: 1 },
      ],
    },
    {
      id: 'paged-footnotes',
      category: 'paged-media',
      title: 'CSS footnotes',
      description: 'CSS GCPM footnote call generation and footnote placement.',
      hazards: ['footnotes'],
      engines: ['section', 'flow'],
      profile: 'web',
      options: { offline: true },
      html: DOC({
        title: 'Acid — Footnotes',
        head: `<style>
  .fn { float: footnote; font-size: 9px; }
  ::footnote-call { content: "ACID-FOOTNOTE-CALL"; }
</style>`,
        body: section(
          'footnotes',
          `<h1>ACID-FOOTNOTE-BODY</h1>
<p>Body text with a footnote call<span class="fn">Footnote text ACID-FOOTNOTE-NOTE.</span></p>
${filler('footnote', 2)}`
        ),
      }),
      checks: [
        text('ACID-FOOTNOTE-BODY'),
        text('ACID-FOOTNOTE-NOTE'),
        text('ACID-FOOTNOTE-CALL', { known: KNOWN.footnotes }),
        { type: 'minPages', value: 1 },
      ],
    },
    {
      id: 'paged-cross-references',
      category: 'paged-media',
      title: 'CSS cross-references',
      description: 'A target-counter() cross-reference should render the target page number.',
      hazards: ['cross-references'],
      engines: ['section', 'flow'],
      profile: 'web',
      options: { offline: true },
      html: DOC({
        title: 'Acid — Cross-references',
        head: `<style>
  a.xref::after { content: " ACID-XREF-" target-counter(attr(href), page); }
</style>`,
        body:
          section(
            'xref-source',
            `<h1>ACID-XREF-BODY</h1>
<p>See <a class="xref" href="#xref-target">the target section</a>.</p>`
          ) +
          '\n' +
          section('xref-target', `<h2>ACID-XREF-TARGET</h2>\n${filler('xref', 2)}`),
      }),
      checks: [
        text('ACID-XREF-BODY'),
        text('ACID-XREF-TARGET'),
        pattern('ACID-XREF-[0-9]+', { known: KNOWN.crossRefs }),
        { type: 'minPages', value: 1 },
      ],
    },
    {
      id: 'paged-toc-convergence',
      category: 'paged-media',
      title: 'TOC convergence',
      description: 'Flow-mode generated TOC sheet numbers converge and report stable: true.',
      hazards: ['toc-convergence'],
      engines: ['flow'],
      profile: 'document',
      options: { offline: true, toc: true },
      html: DOC({ title: 'Acid — TOC convergence', body: tocBody }),
      checks: [
        { type: 'tocStable', value: true },
        text('Contents'),
        text('ACID-TOC-1'),
        text('ACID-TOC-5'),
        { type: 'minPages', value: 2 },
      ],
    },
    {
      id: 'paged-columns',
      category: 'paged-media',
      title: 'CSS multi-column layout',
      description: 'Three-column CSS must retain every column marker in the PDF text layer.',
      hazards: ['columns'],
      engines: ['section', 'flow'],
      profile: 'web',
      options: { offline: true },
      html: DOC({
        title: 'Acid — Columns',
        head: `<style>.cols { column-count: 3; column-gap: 18px; }</style>`,
        body: section(
          'columns',
          `<h1>ACID-COLUMNS</h1>
<div class="cols">
  <p>ACID-COL-1 ${fillerText('col1')}</p>
  <p>ACID-COL-2 ${fillerText('col2')}</p>
  <p>ACID-COL-3 ${fillerText('col3')}</p>
</div>`
        ),
      }),
      checks: [
        text('ACID-COLUMNS'),
        text('ACID-COL-1'),
        text('ACID-COL-2'),
        text('ACID-COL-3'),
        { type: 'minPages', value: 1 },
      ],
    },
    {
      id: 'paged-widows-orphans',
      category: 'paged-media',
      title: 'Widows and orphans',
      description: 'Flow pagination with explicit orphans/widows keeps every paragraph marker.',
      hazards: ['widows-orphans'],
      engines: ['flow'],
      profile: 'web',
      options: { offline: true },
      html: DOC({
        title: 'Acid — Widows and orphans',
        head: `<style>p { orphans: 3; widows: 3; }</style>`,
        body: section(
          'widows',
          `<h1>ACID-WIDOWS</h1>\n` +
            Array.from({ length: 6 }, (_, i) =>
              `<p>ACID-WIDOW-${i + 1} ${fillerText(`widow-${i}`)} ${fillerText(`widow-${i}-b`)}</p>`
            ).join('\n')
        ),
      }),
      checks: [
        text('ACID-WIDOWS'),
        text('ACID-WIDOW-1'),
        text('ACID-WIDOW-6'),
        { type: 'minPages', value: 1 },
      ],
    },

    // -------------------------------------------------------- international
    {
      id: 'intl-rtl-bidi',
      category: 'international',
      title: 'RTL and bidi text',
      description: 'Arabic RTL paragraphs with an LTR marker print and keep content.',
      hazards: ['rtl', 'bidi'],
      engines: ['section', 'flow'],
      profile: 'web',
      options: { offline: true },
      html: DOC({
        title: 'Acid — RTL and bidi',
        lang: 'ar',
        dir: 'rtl',
        body: section(
          'rtl',
          `<p dir="ltr">ACID-RTL-BIDI</p>
<h1 dir="rtl">اختبار الاتجاه</h1>
<p dir="rtl">هذا نص عربي لاختبار الاتجاه من اليمين إلى اليسار وكسر الأسطر مع الرقم 12345.</p>
<p dir="ltr">ACID-BIDI-LTR</p>`
        ),
      }),
      checks: [text('ACID-RTL-BIDI'), text('ACID-BIDI-LTR'), { type: 'minPages', value: 1 }],
    },
    {
      id: 'intl-cjk',
      category: 'international',
      title: 'CJK line breaking',
      description: 'Japanese and Chinese text with Latin markers prints and keeps content.',
      hazards: ['cjk'],
      engines: ['section', 'flow'],
      profile: 'web',
      options: { offline: true },
      html: DOC({
        title: 'Acid — CJK',
        lang: 'ja',
        body: section(
          'cjk',
          `<p lang="en">ACID-CJK-MARKER</p>
<h1 lang="ja">日本語の組版</h1>
<p lang="ja">日本語の行分割と組版を確認するための文章です。句読点の禁則処理もここで確認します。</p>
<p lang="zh-Hans">中文段落也在这里，用于检查断行和标点处理。</p>`
        ),
      }),
      checks: [text('ACID-CJK-MARKER'), { type: 'minPages', value: 1 }],
    },
    {
      id: 'intl-vertical',
      category: 'international',
      title: 'Vertical writing',
      description: 'writing-mode: vertical-rl text prints and remains in the text layer.',
      hazards: ['vertical-writing'],
      engines: ['section', 'flow'],
      profile: 'web',
      options: { offline: true },
      html: DOC({
        title: 'Acid — Vertical writing',
        lang: 'ja',
        head: `<style>
  @font-face { font-family: 'AcidJapanese'; src: url("data:font/woff2;base64,${japaneseFont}") format('woff2'); font-weight: 400; font-style: normal; }
  .vertical { font-family: 'AcidJapanese', sans-serif; writing-mode: vertical-rl; text-orientation: mixed; width: 240px; height: 420px; border: 1px solid #333; padding: 8px; }
</style>`,
        body: section(
          'vertical',
          `<p lang="en">ACID-VERTICAL</p>
<div class="vertical"><p lang="ja">縦書きのテスト文章です。</p></div>`
        ),
      }),
      checks: [
        text('ACID-VERTICAL'),
        pattern('[\\u3040-\\u30ff]', { description: 'Japanese vertical text appears in the extracted text' }),
        { type: 'minPages', value: 1 },
      ],
    },
    {
      id: 'intl-indic',
      category: 'international',
      title: 'Indic shaping',
      description: 'Devanagari text with the bundled Noto font shapes and extracts.',
      hazards: ['indic-shaping'],
      engines: ['section', 'flow'],
      profile: 'web',
      options: { offline: true },
      html: DOC({
        title: 'Acid — Indic shaping',
        lang: 'hi',
        head: `<style>
  @font-face { font-family: 'AcidDevanagari'; src: url("data:font/woff2;base64,${devanagariFont}") format('woff2'); font-weight: 400; font-style: normal; }
  .dev { font-family: 'AcidDevanagari', sans-serif; }
</style>`,
        body: section(
          'indic',
          `<p lang="en">ACID-INDIC</p>
<p class="dev" lang="hi">नमस्ते दुनिया — हिन्दी शेपिंग परीक्षण</p>
<p lang="en">ACID-INDIC-MARKER</p>`
        ),
      }),
      checks: [
        text('ACID-INDIC'),
        text('ACID-INDIC-MARKER'),
        pattern('[\\u0900-\\u097f]', { description: 'Devanagari text appears in the extracted text' }),
        { type: 'minPages', value: 1 },
      ],
    },

    // ------------------------------------------------------------- standards
    {
      id: 'standards-pdfua1',
      category: 'standards',
      title: 'PDF/UA-1 profile',
      description: 'The accessible profile applies the tagged PDF/UA-1-shaped tail on flow output.',
      hazards: ['pdf-ua'],
      engines: ['flow'],
      profile: 'accessible',
      options: { offline: true },
      html: DOC({ title: 'Acid — PDF/UA-1', body: standardsBody }),
      checks: [text('ACID-STANDARD-DOC'), { type: 'standard', value: 'tagged' }, { type: 'minPages', value: 1 }],
    },
    {
      id: 'standards-pdfa2b',
      category: 'standards',
      title: 'PDF/A-2b profile',
      description: 'The archive profile applies the PDF/A-2b-shaped tail on flow output.',
      hazards: ['pdf-a'],
      engines: ['flow'],
      profile: 'archive',
      options: { offline: true },
      html: DOC({ title: 'Acid — PDF/A-2b', body: standardsBody }),
      checks: [text('ACID-STANDARD-DOC'), { type: 'standard', value: 'pdfa' }, { type: 'minPages', value: 1 }],
    },
    {
      id: 'standards-pdfua2',
      category: 'standards',
      title: 'PDF/UA-2 profile',
      description: 'The accessible2 profile is validator-gated by veraPDF flavour ua2; skipped honestly when no validator is available.',
      hazards: ['pdf-ua'],
      engines: ['flow'],
      profile: 'accessible2',
      options: { offline: true },
      html: DOC({ title: 'Acid — PDF/UA-2', body: standardsBody }),
      checks: [text('ACID-STANDARD-DOC'), { type: 'standard', value: 'tagged2' }, { type: 'minPages', value: 1 }],
    },
    {
      id: 'standards-pdfa4',
      category: 'standards',
      title: 'PDF/A-4 profile',
      description: 'The archive4 profile is validator-gated by veraPDF flavour 4; skipped honestly when no validator is available.',
      hazards: ['pdf-a'],
      engines: ['flow'],
      profile: 'archive4',
      options: { offline: true },
      html: DOC({ title: 'Acid — PDF/A-4', body: standardsBody }),
      checks: [text('ACID-STANDARD-DOC'), { type: 'standard', value: 'pdfa4' }, { type: 'minPages', value: 1 }],
    },
    {
      id: 'standards-pdfx4',
      category: 'standards',
      title: 'PDF/X-4 print profile',
      description: 'The print profile applies the PDF/X-4 tail (GTS_PDFX output intent, bleed/trim boxes, crop marks, XMP) and passes its built-in preflight.',
      hazards: ['pdf-x'],
      engines: ['flow'],
      profile: 'print',
      options: { offline: true },
      html: DOC({ title: 'Acid — PDF/X-4', body: standardsBody }),
      checks: [
        text('ACID-STANDARD-DOC'),
        { type: 'standard', value: 'print' },
        { type: 'minPages', value: 1 },
      ],
    },
    {
      id: 'standards-facturx',
      category: 'standards',
      title: 'Factur-X / ZUGFeRD e-invoice',
      description: 'The einvoice profile embeds the CII invoice XML on the PDF/A-3b archival path; validator-gated by veraPDF 3b and Mustangproject and skipped honestly when either is unavailable.',
      hazards: ['factur-x'],
      engines: ['flow'],
      profile: 'einvoice',
      options: { offline: true, einvoiceXml: facturxXml },
      html: DOC({
        title: 'Acid — Factur-X',
        body: section(
          'invoice',
          `<h1>ACID-FACTURX</h1>
<table><thead><tr><th scope="col">Line</th><th scope="col">Amount</th></tr></thead>
<tbody><tr><td>Consulting</td><td>100.00 EUR</td></tr></tbody></table>`
        ),
      }),
      checks: [
        text('ACID-FACTURX'),
        { type: 'standard', value: 'einvoice' },
        { type: 'minPages', value: 1 },
      ],
    },

    // -------------------------------------------------------------- security
    {
      id: 'security-ssrf',
      category: 'security',
      title: 'SSRF request gate',
      description: 'Private, loopback and cloud-metadata targets are blocked and counted under the default policy.',
      hazards: ['ssrf'],
      engines: ['section', 'flow'],
      profile: 'web',
      options: { offline: false },
      html: DOC({
        title: 'Acid — SSRF',
        head: `<link rel="stylesheet" href="http://10.0.0.1/acid.css">`,
        body: section(
          'ssrf',
          `<h1>ACID-SSRF</h1>
<img src="http://169.254.169.254/latest/meta-data/" alt="metadata probe" width="20" height="20">
<img src="http://127.0.0.1:9/acid-secret.png" alt="loopback probe" width="20" height="20">
<p>ACID-SSRF-BODY</p>`
        ),
      }),
      checks: [
        text('ACID-SSRF'),
        text('ACID-SSRF-BODY'),
        { type: 'blockedMin', value: 2 },
        { type: 'blockedReasons', pattern: 'private', description: 'blocked by the private/metadata address gate, not offline mode' },
        { type: 'minPages', value: 1 },
      ],
    },
    {
      id: 'security-zip-bomb',
      category: 'security',
      title: 'Zip-bomb decompression',
      description: 'A tiny gzip payload expands to 4.2 MB in page script; the conversion waits and stays bounded.',
      hazards: ['zip-bombs'],
      engines: ['flow'],
      profile: 'web',
      options: { offline: true, waitFor: '#bomb-ready', waitTimeout: 30000 },
      html: DOC({
        title: 'Acid — Zip bomb',
        body: section(
          'zipbomb',
          `<h1>ACID-ZIPBOMB</h1>
<pre id="bomb-output" style="white-space:pre-wrap;overflow-wrap:anywhere">decompressing</pre>
<p>ACID-ZIPBOMB-BODY</p>`
        ),
        tail: `<script>
  (async function () {
    var status = document.getElementById('bomb-output');
    try {
      var b64 = '${ACID_ZIP_BOMB_PLACEHOLDER}';
      var bin = Uint8Array.from(atob(b64), function (c) { return c.charCodeAt(0); });
      var stream = new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'));
      var text = await new Response(stream).text();
      status.textContent = 'ACID-ZIPBOMB-DONE ' + text.slice(0, 60) + ' LEN=' + text.length;
    } catch (e) {
      status.textContent = 'ACID-ZIPBOMB-ERROR ' + (e && e.message ? e.message : e);
    }
    status.id = 'bomb-ready';
  })();
</script>`,
      }),
      checks: [
        text('ACID-ZIPBOMB'),
        text('ACID-ZIPBOMB-BODY'),
        text('ACID-ZIPBOMB-DONE'),
        text('ACID-ZIPBOMB-PAYLOAD'),
        pattern(`LEN=${ZIP_BOMB_LENGTH}`, { description: 'the full gzip payload decompressed before measurement' }),
        { type: 'maxPages', value: 2 },
      ],
    },
    {
      id: 'security-hostile-fonts',
      category: 'security',
      title: 'Hostile font sources',
      description: 'Malformed @font-face data URIs are ignored by the browser and fallback text still prints.',
      hazards: ['hostile-fonts'],
      engines: ['section', 'flow'],
      profile: 'web',
      options: { offline: true },
      html: DOC({
        title: 'Acid — Hostile fonts',
        head: `<style>
  @font-face { font-family: 'AcidBroken'; src: url("data:font/woff2;base64,AAAA") format('woff2'); font-weight: 400; }
  @font-face { font-family: 'AcidBrokenTwo'; src: url("data:font/ttf;base64,//uQAA==") format('truetype'); }
  body { font-family: 'AcidBroken', 'AcidBrokenTwo', sans-serif; }
</style>`,
        body: section(
          'hostile-fonts',
          `<h1>ACID-HOSTILE-FONT</h1>
<p>ACID-HOSTILE-BODY — fallback text after malformed font sources.</p>`
        ),
      }),
      checks: [
        text('ACID-HOSTILE-FONT'),
        text('ACID-HOSTILE-BODY'),
        { type: 'minPages', value: 1 },
      ],
    },

    // ----------------------------------------------------------------- scale
    {
      id: 'scale-long-document-section',
      category: 'scale',
      title: 'Long document (section)',
      description: 'Eight sections each print on their own sheet without losing content.',
      hazards: ['long-documents'],
      engines: ['section'],
      profile: 'web',
      options: { offline: true },
      html: DOC({ title: 'Acid — Long document section', body: longSectionBody }),
      checks: [text('ACID-LONG-1'), text('ACID-LONG-8'), { type: 'minPages', value: 8 }],
    },
    {
      id: 'scale-long-document-flow',
      category: 'scale',
      title: 'Long document (flow)',
      description: 'A long flowing document paginates across several sheets and keeps its markers.',
      hazards: ['long-documents'],
      engines: ['flow'],
      profile: 'document',
      options: { offline: true },
      html: DOC({ title: 'Acid — Long document flow', body: longFlowBody }),
      checks: [text('ACID-LONGFLOW-1'), text('ACID-LONGFLOW-8'), { type: 'minPages', value: 2 }],
    },
    {
      id: 'scale-big-table-section',
      category: 'scale',
      title: 'Big table (section)',
      description: 'An 80-row table fits one section sheet through the bounded shrink loop.',
      hazards: ['big-tables'],
      engines: ['section'],
      profile: 'web',
      options: { offline: true },
      html: DOC({
        title: 'Acid — Big table section',
        body: section(
          'bigtable-section',
          `<h1>ACID-BIGTABLE-SECTION</h1>
<table><thead><tr>${Array.from({ length: 8 }, (_, c) => `<th>Col ${c + 1}</th>`).join('')}<th>Marker</th></tr></thead>
<tbody>${tableSectionRows}</tbody></table>`
        ),
      }),
      checks: [
        text('ACID-BIGTABLE-SECTION'),
        text('ACID-TABLE-ROW-80'),
        { type: 'minPages', value: 1 },
        { type: 'maxPages', value: 1 },
      ],
    },
    {
      id: 'scale-big-table-flow',
      category: 'scale',
      title: 'Big table (flow)',
      description: 'A 150-row, 10-column table paginates across multiple flow sheets.',
      hazards: ['big-tables'],
      engines: ['flow'],
      profile: 'document',
      options: { offline: true },
      html: DOC({
        title: 'Acid — Big table flow',
        body: section(
          'bigtable-flow',
          `<h1>ACID-BIGTABLE-FLOW</h1>
<table><thead><tr>${Array.from({ length: 10 }, (_, c) => `<th>Col ${c + 1}</th>`).join('')}<th>Marker</th></tr></thead>
<tbody>${tableFlowRows}</tbody></table>`
        ),
      }),
      checks: [
        text('ACID-BIGTABLE-FLOW'),
        text('ACID-BIGTABLE-ROW-150'),
        { type: 'minPages', value: 2 },
      ],
    },
  ];
}

/**
 * The corpus, deterministically.
 * @returns {Array<object>} case definitions (HTML + metadata + checks)
 */
export function buildAcidCorpus() {
  return buildCases();
}

/**
 * SHA-256 over every case (id, metadata, template HTML), in id order — the
 * corpus identity carried by manifests and scorecards. Placeholder expansions
 * (the gzip payload) are excluded so the hash is stable across zlib builds.
 * @param {Array<object>} cases
 * @returns {string} 16-character hex digest
 */
export function acidCorpusHash(cases) {
  const h = crypto.createHash('sha256');
  for (const c of [...cases].sort((a, b) => a.id.localeCompare(b.id))) {
    const meta = JSON.stringify({
      id: c.id,
      category: c.category,
      engines: c.engines,
      profile: c.profile,
      hazards: c.hazards,
      options: c.options,
      checks: c.checks,
      planned: !!c.planned,
      plannedReason: c.plannedReason || null,
    });
    h.update(c.id).update('\0').update(meta).update('\0').update(c.html).update('\0');
  }
  return h.digest('hex').slice(0, 16);
}

/**
 * Materialize one case's HTML for writing/running. The zip-bomb payload is
 * gzip-compressed here (deterministic for a given zlib) and substituted for
 * the corpus placeholder.
 * @param {object} caseDef
 * @returns {string}
 */
export function materializeAcidHtml(caseDef) {
  let html = caseDef.html;
  if (html.includes(ACID_ZIP_BOMB_PLACEHOLDER)) {
    const gz = zlib.gzipSync(Buffer.from(ZIP_BOMB_PAYLOAD, 'utf8'), { level: 9 });
    html = html.split(ACID_ZIP_BOMB_PLACEHOLDER).join(gz.toString('base64'));
  }
  return html;
}

/**
 * Manifest for the corpus (metadata only; no HTML bodies).
 * @param {Array<object>} [cases]
 * @returns {object}
 */
export function acidCorpusManifest(cases = buildAcidCorpus()) {
  return {
    schema: ACID_SCHEMA,
    version: ACID_CORPUS_VERSION,
    hash: acidCorpusHash(cases),
    cases: cases.map((c) => {
      const { html, ...rest } = c;
      return { ...rest, file: `${c.id}.html` };
    }),
  };
}

/**
 * Write the public corpus to a directory: one HTML file per case plus
 * `manifest.json`.
 * @param {string} dir
 * @returns {{dir: string, files: string[], count: number, version: string, hash: string, manifest: object}}
 */
export function writeAcidCorpus(dir) {
  const cases = buildAcidCorpus();
  const root = String(dir);
  fs.mkdirSync(root, { recursive: true });
  const files = [];
  for (const c of cases) {
    const file = path.join(root, `${c.id}.html`);
    fs.writeFileSync(file, materializeAcidHtml(c));
    files.push(file);
  }
  const manifest = acidCorpusManifest(cases);
  const manifestPath = path.join(root, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  files.push(manifestPath);
  return {
    dir: root,
    files,
    count: cases.length,
    version: ACID_CORPUS_VERSION,
    hash: manifest.hash,
    manifest,
  };
}
