# Profiles

A **profile** is a contract about the PDF you want. A **preset** is document
furniture. They are separate on purpose:

- `--profile accessible` says "give me the tagged output contract".
- `--preset book` says "lay this out like a book: Contents, running footer,
  wider margins".

They compose: `--preset book --profile accessible`. Explicit flags always win
over both, via a nullish merge.

## Shipped profiles (0.10.0)

| Profile | Flags it adds | Layout | Standards tail | What it is for |
|---|---|---|---|---|
| `web` | none | Default (section, or auto if requested) | None | Ordinary conversion; no standards claim |
| `document` | `flow`, `pageNumbers` | Flow | None | Prose with page numbers |
| `accessible` | `flow`, `tagged` | Flow | Tagged tail: structure tree (from Chromium), `/Lang`, window-title preference, deterministic XMP, PDF/UA-1 identifier, link alt descriptions | Tagged, accessibility-oriented output |
| `archive` | `flow`, `pdfa` | Flow | PDF/A-2b-shaped tail: sRGB OutputIntent + pdfaid XMP | Archival-oriented output |

Contract profile names are exported as `PROFILE_NAMES` from the library. Use
`applyProfile()` / `applyPreset()` in code; see [API.md](API.md).

## What "contract" means today — and what it does not

The word "guarantee" is only as strong as the checks behind it. In 0.10.0:

- **Source-level flags are enforced.** A profile that needs flow refuses deck
  mode. `accessible` and `archive` are separate because the pinned validator
  model rejects a single XMP packet carrying both identifications. `--pdfa`
  with `--tagged` exits with a usage error.
- **Self-verification is enforced when enabled (the default).** A conversion
  only succeeds if its own verification passes. With `--max-pages`, an
  over-budget render fails. `--no-verify` opts out and is reflected as an
  `unverified` receipt status.
- **Standards validation is measured, not run in-process.** Colophon does not
  call veraPDF during conversion. The tagged and PDF/A tails are applied and
  recorded in the receipt as applied; running a validator on the actual artifact
  is the user's step for high-stakes claims. Measured validator results and the
  known residue are in [STANDARDS.md](STANDARDS.md).
- **The receipt records truth, not marketing.** It reports `tagged` / `pdfa`
  as output tails applied. It does not claim "PDF/UA-2 certified" or "PDF/A-4
  compliant". The proof sheet repeats that the checks are Colophon's own, not a
  third-party certificate.
- **External validator-gated profiles are planned.** The roadmap includes
  validator-backed next-generation profiles, PDF/UA-2 and PDF/A-4, and combined
  claims. See [ROADMAP.md](ROADMAP.md).

## Composition and conflict rules

| Combination | Result |
|---|---|
| `--profile accessible --preset book` | Flow + page numbers + TOC + footer + tagged |
| `--profile archive --preset contract` | Flow + page numbers + footer + PDF/A-2b tail |
| `--profile web --preset invoice` | Preset only; default section layout |
| `--profile document --email` | Usage error: email is section-mode only |
| `--profile accessible --layout deck` | Usage error: tagged output needs flow |
| `--profile archive --tagged` | Usage error: two claims cannot share the XMP packet |
| `--profile accessible --pdfa` | Usage error: same conflict |
| `--profile archive --layout auto` | Usage error: the profile requires flow; auto could pick section |
| `--max-pages 3 --no-verify` | Usage error: no page count exists to enforce |

Explicit flags win: `--profile web --pdfa --flow` is allowed (equivalent to
the archive tail, with profile label `web` and explicit flags). If a caller
sets `flow: false` explicitly in the library, `applyProfile` preserves it and
the later flow-only validation applies.

## Presets, for contrast

| Preset | Defaults |
|---|---|
| `deck` | none (section layout) |
| `report` | `flow`, `pageNumbers` |
| `book` | `flow`, `pageNumbers`, `toc`, running footer from document title, top/bottom margins 0.6in |
| `invoice` | section layout, side margins 0.4in |
| `contract` | `flow`, `pageNumbers`, running footer from document title |

A preset never sets `tagged`, `pdfa`, or `maxPages`.

## Page budgets

`--max-pages N` (library: `maxPages`) is a verification contract, not a layout
strategy:

- If the finished master exceeds N pages, verification fails and the CLI exits 1.
- The result records `verification.pageBudget = { max, pages, ok }`.
- The receipt gets a `page-budget` check and a failed status.
- Combined with `--profile document --fill tight`, a flow document can try the
  bounded 1 / 0.98 / 0.97 ladder before the budget is checked. There is no
  automatic shrink-to-fit or alternate template yet; that is roadmap work.
- `--max-pages` requires verification; `--no-verify` is rejected.

## Planned profiles (not shipped)

The following are on the roadmap and must not be described as current features:

| Planned profile | Target |
|---|---|
| PDF/UA-2 | Tagged PDF 2.0 accessibility profile with the 2024 structure requirements, MathML, notes, structure destinations |
| PDF/A-4 (and 4f/4e) | Archival PDF 2.0; 4f for embedded attachments |
| PDF/X-4 / PDF/X-6 | Print production: CMYK, output intent, bleed, marks |
| Factur-X / ZUGFeRD | Hybrid e-invoice: PDF/A-3-style archive with embedded XML on the current path, movable to PDF/A-4f later |
| Combined accessible + archive | One artifact that truthfully satisfies both claims |

See [ROADMAP.md](ROADMAP.md) for acceptance criteria and
[STANDARDS.md](STANDARDS.md) for the current measurements.
