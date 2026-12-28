/**
 * fit.js — bounded page-budget fitting plans for `--max-pages` / `maxPages`.
 *
 * A page budget is a document contract ("this statement must fit two sheets").
 * When the first render exceeds it, Colophon tries an explicit, ordered,
 * bounded plan and reports what it chose:
 *
 *   1. the baseline (no change) — chosen when it already fits;
 *   2. `shrink` — a readable ladder of whole-document scales down to the
 *      readable floor (0.9, the same threshold lint warns below);
 *   3. `reflow` — section layout re-rendered in flow layout so Chromium can
 *      paginate across sheets instead of one section per sheet;
 *   4. `alternate-template` — a caller-supplied HTML template with a slot,
 *      when one is supplied.
 *
 * The plan never shrinks unboundedly: the ladder is fixed, the floor is
 * enforced (flow.js printFlow/verifyFlow), and the attempts list is capped at
 * FIT_LADDER.length + 1. Everything here is pure arithmetic so the contract is
 * testable without Chromium.
 */

/** Readable floor: nothing in a fit plan shrinks below 90%. */
export const FIT_FLOOR = 0.9;

/**
 * The readable shrink ladder, whole-document scale per candidate. Scale 1 is
 * the baseline; each later rung is a 2% step down, never past FIT_FLOOR.
 */
export const FIT_LADDER = Object.freeze([1, 0.98, 0.96, 0.94, 0.92, 0.9]);

/** Strategy names recorded in result.fitPlan.chosen.strategy. */
export const FIT_STRATEGIES = Object.freeze(['none', 'shrink', 'reflow', 'alternate-template']);

/** Default marker an alternate template carries for the document content. */
export const DEFAULT_FIT_SLOT = '<!-- colophon-slot -->';

/** Hard cap on candidates tried for one document (ladder + one alternate). */
export const MAX_FIT_ATTEMPTS = FIT_LADDER.length + 1;

/**
 * Validate and normalize `options.fit`. Pure; throws on a malformed plan so a
 * conversion fails before launching a browser.
 *
 * `fit.alternateTemplate` is a complete HTML document string containing the
 * `fit.slot` marker (default DEFAULT_FIT_SLOT) exactly once. The marker is
 * replaced by the clean template's content slot (`<main></main>`), and the
 * flow builder appends Colophon's flow CSS. The template owns its own styling.
 *
 * @param {{alternateTemplate?: string, slot?: string}|null|undefined} fit
 * @param {number|null|undefined} maxPages
 * @returns {{alternateTemplate: string|null, slot: string, template: string|null}}
 */
export function prepareFit(fit, maxPages) {
  if (fit == null) return { alternateTemplate: null, slot: DEFAULT_FIT_SLOT, template: null };
  if (typeof fit !== 'object' || Array.isArray(fit)) {
    throw new Error('fit must be an object with alternateTemplate/slot');
  }
  if (maxPages == null) {
    throw new Error('fit options require maxPages: fit strategies only run against a page budget');
  }
  const slot = fit.slot == null ? DEFAULT_FIT_SLOT : String(fit.slot);
  if (!slot) throw new Error('fit.slot must be a non-empty slot marker');
  if (fit.alternateTemplate == null) {
    return { alternateTemplate: null, slot, template: null };
  }
  if (typeof fit.alternateTemplate !== 'string' || !fit.alternateTemplate.trim()) {
    throw new Error('fit.alternateTemplate must be a non-empty HTML string');
  }
  const parts = fit.alternateTemplate.split(slot);
  if (parts.length !== 2) {
    const count = parts.length - 1;
    throw new Error(
      `fit.alternateTemplate must contain the slot marker exactly once (found ${count}; marker: ${JSON.stringify(slot)})`
    );
  }
  return {
    alternateTemplate: fit.alternateTemplate,
    slot,
    template: parts.join('<main></main>'),
  };
}

/**
 * Build the ordered, bounded candidate list for one run. Pure.
 * @param {{initialLayout: 'section'|'flow', hasAlternate?: boolean}} spec
 * @returns {Array<{strategy: string, scale: number, layout: 'flow', template: 'primary'|'alternate'}>}
 */
export function buildCandidates({ initialLayout, hasAlternate = false }) {
  const out = [];
  if (initialLayout === 'flow') {
    out.push({ strategy: 'none', scale: 1, layout: 'flow', template: 'primary' });
    for (const scale of FIT_LADDER.slice(1)) {
      out.push({ strategy: 'shrink', scale, layout: 'flow', template: 'primary' });
    }
  } else {
    for (const scale of FIT_LADDER) {
      out.push({ strategy: 'reflow', scale, layout: 'flow', template: 'primary' });
    }
  }
  if (hasAlternate) {
    out.push({ strategy: 'alternate-template', scale: 1, layout: 'flow', template: 'alternate' });
  }
  return out;
}

/**
 * Deterministic selection when no candidate fits: fewest pages wins, ties keep
 * the earlier (larger-scale, primary-template) candidate.
 * @param {Array<{pages: number, fits?: boolean}>} attempts
 * @returns {number} index, -1 for an empty list
 */
export function pickBestAttempt(attempts) {
  if (!Array.isArray(attempts) || !attempts.length) return -1;
  let best = 0;
  for (let i = 1; i < attempts.length; i++) {
    if ((Number(attempts[i].pages) || 0) < (Number(attempts[best].pages) || 0)) best = i;
  }
  return best;
}

/**
 * Per-section overflow reasons for a plan that could not meet its budget.
 * Pure: the caller maps sections to pages when it has a flow analysis, or
 * passes the section-mode sequence. Every reason names the section and the
 * page arithmetic that missed the budget.
 *
 * @param {object} spec { layout, sections, maxPages, floorReached?, analysis?, mapped?, tocPages? }
 * @returns {Array<object>}
 */
export function overflowReasons(spec) {
  const {
    layout,
    sections = [],
    maxPages,
    floorReached = false,
    analysis = null,
    mapped = null,
    tocPages = 0,
  } = spec || {};
  const out = [];
  const list = Array.isArray(sections) ? sections : [];
  if (layout !== 'flow') {
    if (tocPages > 0 && tocPages > maxPages) {
      out.push({
        sectionId: 'colophon-toc',
        title: 'Contents',
        page: 1,
        pages: tocPages,
        reason: 'contents-exceeds-budget',
        detail: `Contents needs ${tocPages} page(s); budget is ${maxPages}`,
        floorReached,
      });
    }
    for (let i = 0; i < list.length; i++) {
      const page = tocPages + i + 1;
      if (page <= maxPages) continue;
      out.push({
        sectionId: list[i].id ?? null,
        title: list[i].title ?? null,
        page,
        pages: 1,
        reason: 'one-page-per-section',
        detail: `section prints on page ${page} of a ${maxPages}-page budget (section layout prints one page per section)`,
        floorReached,
      });
    }
    return out;
  }
  const total = analysis && Array.isArray(analysis.pages) ? analysis.pages.length : 0;
  const starts = Array.isArray(mapped) ? mapped : [];
  let last = 1;
  for (let i = 0; i < list.length; i++) {
    const rawStart = starts[i];
    const mappedStart = Number.isInteger(rawStart) && rawStart > 0;
    const start = mappedStart ? Math.max(last, rawStart) : last;
    last = start;
    const rawNext = starts[i + 1];
    const nextMapped = Number.isInteger(rawNext) && rawNext > 0;
    const nextStart = nextMapped ? Math.max(start, rawNext) : null;
    const end = nextStart != null ? Math.max(start, nextStart - 1) : Math.max(start, total || start);
    if (end <= maxPages) continue;
    const startsAfter = start > maxPages;
    const pages = Math.max(1, end - start + 1);
    const where = startsAfter
      ? `starts on page ${start}, past the ${maxPages}-page budget`
      : `spans pages ${start}-${end}, past the ${maxPages}-page budget`;
    out.push({
      sectionId: list[i].id ?? null,
      title: list[i].title ?? null,
      page: start,
      endPage: end,
      pages,
      reason: startsAfter ? 'starts-after-budget' : 'spans-past-budget',
      detail: `${where}${mappedStart ? '' : ' (heading not located in the text layer; page estimated from run order)'}${floorReached ? '; readable shrink floor reached' : ''}`,
      floorReached,
    });
  }
  return out;
}

/**
 * Assemble the recorded fit plan from measured attempts. Pure.
 * @param {object} spec { budget, initialLayout, attempts, chosen, skipped?, overflow? }
 * @returns {object}
 */
export function buildFitRecord(spec) {
  const {
    budget,
    initialLayout,
    attempts = [],
    chosen = null,
    skipped = [],
    overflow = [],
  } = spec || {};
  const clean = attempts.map((a) => ({
    strategy: a.strategy,
    scale: a.scale,
    layout: a.layout,
    pages: a.pages,
    fits: a.fits === true,
  }));
  const picked = chosen
    ? {
        strategy: chosen.strategy,
        scale: chosen.scale,
        layout: chosen.layout,
        pages: chosen.pages,
        fits: chosen.fits === true,
      }
    : null;
  const floorReached = clean.some((a) => a.scale <= FIT_FLOOR + 1e-9) || overflow.some((o) => o.floorReached === true);
  return {
    budget,
    initialLayout: initialLayout === 'flow' ? 'flow' : 'section',
    floor: FIT_FLOOR,
    ladder: [...FIT_LADDER],
    maxAttempts: MAX_FIT_ATTEMPTS,
    stopped: picked && picked.fits ? 'fits' : 'exhausted',
    floorReached,
    chosen: picked,
    attempts: clean,
    skipped: [...skipped],
    overflow: overflow.map((o) => ({ ...o })),
  };
}
