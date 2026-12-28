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
   *Amended in the 0.10.0 line:* a budget now runs a bounded, explicit fit plan
   (readable shrink ladder with a 0.9 floor, flow reflow, optional alternate
   template/slot) before verification; `result.fitPlan` records the chosen
   strategy/scale and per-section overflow reasons, and unbounded shrinking is
   still forbidden. See [PROFILES.md](../PROFILES.md).
7. **PDF 2.0 standards profiles (amended in the 0.10.0 line).** `archive4`
   (`flow` + `pdfa4`) and `accessible2` (`flow` + `tagged2`) are
   validator-gated and fail-closed; the PDF 2.0 pair may combine only when both
   validator runs pass.

## Consequences

- Users get a clear vocabulary and a smaller set of meaningful combinations.
- Profiles are honest: the receipt records tails applied, not external
  validation; the PDF 2.0 profiles add a fail-closed external validator gate
  whose version and exact findings are recorded in the receipt.
- Presets and profiles can evolve independently without turning presets into
  compliance claims.
- The CLI and library share the same composition rules; the CLI validates for
  friendly exit-2 errors before conversion.
