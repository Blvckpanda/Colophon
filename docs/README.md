# Colophon documentation

Colophon is a **print compiler for the web**: HTML/CSS in, verified PDF out.
It keeps the two layout engines and instruments built as Tympan, then adds
contract profiles, page budgets, deterministic render receipts, proof sheets,
and a documentation system that is checked for drift.

> **New here?** Read [SETUP.md](SETUP.md), then [CONCEPTS.md](CONCEPTS.md),
> then run `colophon doctor` and convert one file.

## Truth labels

Every document uses the same labels so a reader can tell what is real today:

| Label | Meaning |
|---|---|
| **Shipped (0.10.0)** | Implemented in this repository and covered by tests or measured runs. |
| **Experimental** | Implemented, but its interface or output may change without a major version. |
| **Planned** | On the roadmap; not implemented yet. See [ROADMAP.md](ROADMAP.md). |
| **Non-goal** | Deliberately out of scope for the current architecture. |

If a document describes a feature without a label, it is **Shipped**.
[ROADMAP.md](ROADMAP.md) lists everything else. When code and prose disagree,
the code is the source of truth — fix the prose and add a test or a docs check.

## Map

### Start here

| Document | What it answers |
|---|---|
| [SETUP.md](SETUP.md) | How do I install, run from source, and verify my environment? |
| [CLI.md](CLI.md) | Every command, flag (including preview `--trace`), exit code, and environment variable. |
| [API.md](API.md) | How do I call Colophon from JavaScript, TypeScript, or HTTP? |
| [PROFILES.md](PROFILES.md) | What do the profiles (`web`, `document`, `accessible`, `archive`, `archive4`, `archive4e`, `accessible2`, `print`, `einvoice`) promise? |
| [RECEIPT.md](RECEIPT.md) | What is in a render receipt, and what does the proof sheet prove? |
| [BUNDLE.md](BUNDLE.md) | What is in a capture bundle, how does replay work, and what does it guarantee? |

### Understand the system

| Document | What it answers |
|---|---|
| [VISION.md](VISION.md) | Why does Colophon exist, who is it for, and what does "best" mean? |
| [COMPETITORS.md](COMPETITORS.md) | What do competitors actually offer (sourced, dated), and where are we ahead or behind? |
| [CONCEPTS.md](CONCEPTS.md) | What is a print compiler, and how do the pieces fit together? |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Which module owns what, and what invariants must never break? |
| [DETERMINISM.md](DETERMINISM.md) | Exactly what does "same input, same bytes" mean, and where does it stop? |
| [STANDARDS.md](STANDARDS.md) | Which PDF claims are made today, how were they measured, and what is planned? |
| [ACCESSIBILITY.md](ACCESSIBILITY.md) | What do `lint --a11y`, tagged PDF/UA-1 output, and PDF/UA-2 check, and what still needs a human? |
| [SECURITY.md](SECURITY.md) | What is the threat model for untrusted HTML, URLs, and hosted jobs? |

### Build, test, operate

| Document | What it answers |
|---|---|
| [TESTING.md](TESTING.md) | How is the project tested, and how do I add a fixture or a gate? |
| [DEPLOYMENT.md](DEPLOYMENT.md) | How do I run Colophon locally, in Docker, or as an HTTP service? |
| [TROUBLESHOOTING.md](TROUBLESHOOTING.md) | What does this error mean and how do I fix it? |
| [BENCHMARKS.md](BENCHMARKS.md) | What do the corpus measurements say, and what can't they say? |
| [ACID.md](ACID.md) | What does the Paged Media Acid Test corpus cover, how do I read a scorecard, and which gaps are known? |
| [SERVE.md](SERVE.md) | What is real in the HTTP service, and what is still a spike? |

### Maintain and evolve

| Document | What it answers |
|---|---|
| [ROADMAP.md](ROADMAP.md) | What shipped, what is next, and what is explicitly later? |
| [PROGRESS.md](PROGRESS.md) | Where does the project stand right now: shipped, in progress, blockers, release readiness? |
| [RELEASING.md](RELEASING.md) | How are versions, renderer pins, and releases managed? |
| [MIGRATION.md](MIGRATION.md) | How do I move from Tympan to Colophon? |
| [FAQ.md](FAQ.md) | Short answers to common product and technical questions. |
| [GLOSSARY.md](GLOSSARY.md) | Precise meanings for the terms this project uses. |
| [adr/README.md](adr/README.md) | Architecture decision records — why things are the way they are. |
| [../SPEC.md](../SPEC.md) | The product charter: positioning, principles, non-goals, adoption decisions. |
| [../CHANGELOG.md](../CHANGELOG.md) | Release history. Entries before 0.10.0 use the former Tympan name. |
| [../CONTRIBUTING.md](../CONTRIBUTING.md) | How to contribute, the non-negotiable rules, and the pre-commit gates. |

## Reading paths

- **Evaluator:** [VISION.md](VISION.md) → [COMPETITORS.md](COMPETITORS.md) → [CONCEPTS.md](CONCEPTS.md) → [PROFILES.md](PROFILES.md) → [RECEIPT.md](RECEIPT.md) → [PROGRESS.md](PROGRESS.md) → [ROADMAP.md](ROADMAP.md).
- **Application developer:** [SETUP.md](SETUP.md) → [CLI.md](CLI.md) or [API.md](API.md) → [RECEIPT.md](RECEIPT.md) → [TROUBLESHOOTING.md](TROUBLESHOOTING.md).
- **Platform/operator:** [DEPLOYMENT.md](DEPLOYMENT.md) → [SECURITY.md](SECURITY.md) → [SERVE.md](SERVE.md) → [DETERMINISM.md](DETERMINISM.md).
- **Compliance/accessibility reviewer:** [STANDARDS.md](STANDARDS.md) → [ACCESSIBILITY.md](ACCESSIBILITY.md) → [RECEIPT.md](RECEIPT.md).
- **Maintainer:** [PROGRESS.md](PROGRESS.md) → [ARCHITECTURE.md](ARCHITECTURE.md) → [TESTING.md](TESTING.md) → [RELEASING.md](RELEASING.md) → [adr/README.md](adr/README.md).

## Documentation contract

1. **One canonical home per fact.** CLI syntax lives in [CLI.md](CLI.md);
   library signatures in [API.md](API.md) and `types/index.d.ts`; standards
   measurements in [STANDARDS.md](STANDARDS.md); roadmap in
   [ROADMAP.md](ROADMAP.md). Other pages link instead of copying.
2. **No future tense for unshipped features.** Label planned work explicitly
   and link to its roadmap item.
3. **Numbers carry provenance.** A performance or validator number names its
   engine pin, corpus/version, and date, or links to the document that does.
4. **Links must resolve.** Internal Markdown links are checked mechanically.
5. **The rename is over in current-facing docs.** "Tympan" appears only where
   historical context is required: [MIGRATION.md](MIGRATION.md),
   [../CHANGELOG.md](../CHANGELOG.md), and the ADRs.
6. **Docs change with code.** Any user-visible change updates the relevant
   doc and, where appropriate, the docs check's expectations.

Run the check with:

```bash
npm run docs:check
```

The same check runs inside `npm test` via `test/docs.test.mjs`, and CI runs it
as its own step after `npm test`.

## Version

This documentation describes **Colophon 0.10.0** (`colophon-pdf` on npm). The
receipt schema is version **1.0**. Earlier releases used the name Tympan; see
[MIGRATION.md](MIGRATION.md).
