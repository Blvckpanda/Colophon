# ADR-0002: Two layout engines over Chromium

- **Status:** Accepted (carried from Tympan; reaffirmed for Colophon 0.10.0)

## Context

HTML documents arrive in two shapes:

- designed pages where a semantic block is already a sheet (slide decks,
  briefs, proposals, cover pages);
- prose where sections are topics and pages should fill by flowing.

No single pagination rule serves both. A custom browser-grade layout engine is
a multi-year effort, while Chromium already implements the modern web platform
and a print pipeline that paginates.

## Decision

1. Use Chromium through the exact-pinned Playwright engine.
2. Keep two explicit layout engines in the pipeline:
   - **section layout** (flag value `deck`): one detected semantic section per
     sheet, with a closed loop that prints, counts pages, and shrinks only as
     needed; the prelude becomes a cover; a footer band merges into the last
     sheet;
   - **flow layout**: print the whole clean body once, let Chromium paginate,
     and measure the resulting PDF for blank/clipped/overflow pages.
3. Offer `--layout auto` as a measurement-based picker, not a third engine.
4. Verify different invariants per engine and never flatten one engine's proof
   into the other's. Report unmeasured facts as unmeasured (for example
   keep-together page mapping in flow).
5. Keep capture, verification, standards tails, security, and receipts
   independent of the layout choice so a future engine can replace one layer
   without rewriting the others.

## Consequences

- Section mode gives strong closed-loop guarantees for designed pages; flow
  gives good page fill for prose.
- Chromium's paged-media limits (no footnotes/running strings/cross-references,
  limited tag-tree control) are inherited and must be stated honestly.
- Standards tails are flow-only because section mode merges separate prints.
- The roadmap can add paged-media features later without committing to a
  from-scratch layout engine.
