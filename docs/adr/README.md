# Architecture decision records

ADRs capture decisions that future maintainers would otherwise have to
reverse-engineer. They are historical records: when a decision changes, add a
new ADR that supersedes the old one rather than rewriting it. ADRs are
allowlisted to mention the former Tympan name where the decision is about the
rename or its consequences.

| ADR | Decision | Status |
|---|---|---|
| [0001](0001-colophon-name-and-print-compiler.md) | Rename the product to Colophon and frame it as a print compiler, with a compatibility window | Accepted |
| [0002](0002-two-layout-engines-over-chromium.md) | Keep two explicit layout engines over pinned Chromium instead of building a layout engine | Accepted |
| [0003](0003-determinism-contract.md) | Make deterministic output a pinned-runtime contract with a fixed metadata tail | Accepted |
| [0004](0004-profiles-presets-and-page-budgets.md) | Separate profiles (contracts), presets (furniture), flags (explicit), and page budgets (verification) | Accepted |
| [0005](0005-receipts-and-proof-sheets.md) | Render receipts and proof sheets are separate deterministic artifacts, never modifications of the master | Accepted |
| [0006](0006-default-network-policy.md) | Block private networks and non-top-level files by default; explicit allowlisting loosens | Accepted |
