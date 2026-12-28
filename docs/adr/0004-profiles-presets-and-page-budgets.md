# ADR-0004: Profiles, presets, explicit flags, and page budgets

- **Status:** Accepted (2026-12-26, Colophon 0.10.0)

## Context

The option surface mixed document shape (presets, layout) with standards claims
(`--tagged`, `--pdfa`). Users had to remember which flags produced an
accessible-looking or archival-looking PDF. Yet "accessible" and "archival" are
contracts, not decoration, and the pinned validator model cannot express both
claims in one XMP packet.

## Decision

1. **Profiles are contracts.** Add `PROFILES` in `src/profiles.js`:
   - `web` — no extra flags;
   - `document` — `flow` + `pageNumbers`;
   - `accessible` — `flow` + `tagged`;
   - `archive` — `flow` + `pdfa`.
2. **Presets remain document furniture** (`deck`, `report`, `book`, `invoice`,
   `contract`) and do not set standards flags.
3. **Explicit flags win.** Preset defaults fold first, profile defaults second,
   and explicit values win through a nullish merge. In the CLI, profile
   defaults are only applied to flags the user did not name.
4. **Profiles compose with presets**: `--preset book --profile accessible`.
5. **Conflicts fail loudly.** `accessible` and `archive` cannot combine;
   profiles requiring flow refuse deck mode; email remains section-only;
   `auto` cannot be combined with a flow-forcing profile.
6. **Page budgets are assertions, not auto-fit.** `maxPages` / `--max-pages`
   requires verification and fails the render when actual pages exceed N.
   Bounded fit strategies are a separate roadmap feature.

## Consequences

- Users get a clear vocabulary and a smaller set of meaningful combinations.
- Profiles are honest: the receipt records tails applied, not external
  validation; validator-gated next-generation profiles are roadmap work.
- Presets and profiles can evolve independently without turning presets into
  compliance claims.
- The CLI and library share the same composition rules; the CLI validates for
  friendly exit-2 errors before conversion.
