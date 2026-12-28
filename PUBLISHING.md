# Publishing Colophon

The canonical release playbook is **[docs/RELEASING.md](docs/RELEASING.md)**.
This file is the short maintainer pointer, including verified npm facts
checked 2026-12-26.

## Quick reference

- npm package: **`colophon-pdf`** (bare `colophon` is owned by an unrelated
  package).
- Publish trigger: pushing a `v*` tag runs
  [.github/workflows/release.yml](.github/workflows/release.yml).
- Authentication: **npm trusted publishing (OIDC)**. There is no npm token
  secret in this repository. A separate `verify` job runs tests, docs check, and
  smoke first; the publish step stays unconditional, runs Node 24 with exact
  `npm@11.21.1` (trusted publishing requires Node ≥ 22.14.0 and npm ≥ 11.5.1),
  and uses `id-token: write` plus read-only checkout.
- The Trusted Publisher entry on npm must match the **actual** GitHub
  repository name and workflow `release.yml`. Docs target
  `Blvckpanda/Colophon`; if the repository is still named `Tympan`, use that
  name (or rename first). `package.json` `repository.url` must match exactly.
- Supply-chain guards: actions pinned to commit SHAs; pinned npm upgrade;
  `npm pack` guard; same tarball promoted to the GitHub Release from a separate
  job without `id-token: write`.

## The bootstrap rule people miss

1. **The package must exist on npm before a Trusted Publisher can be
   configured.**
2. **A newly created Trusted Publisher must complete its first successful
   publish within 2 days**, or it expires and must be recreated.
3. **Existing Trusted Publisher connections cannot be edited** — delete and
   recreate after a repo rename.

So `colophon-pdf` needs one one-time bootstrap publish (interactive 2FA,
staged placeholder, or a short-lived granular token), then configure the
Trusted Publisher, then publish `0.10.0` (or the next patch) via a `v*` tag
within 2 days. Full paths A/B/C are in
[docs/RELEASING.md](docs/RELEASING.md#first-publish-of-a-new-package-name-colophon-pdf).

## Expired or expiring npm tokens

An expiring granular token is not referenced by this repository's workflow
(OIDC only). If nothing else uses it, let it expire or revoke it. Use
interactive `npm login` + 2FA for the one-time bootstrap (or a fresh,
least-privilege short-lived token) and revoke it after use. See the detailed
note in [docs/RELEASING.md](docs/RELEASING.md).

## Before tagging

1. `package.json` + `package-lock.json` version and CHANGELOG updated.
2. Docs updated and `npm run docs:check` passing.
3. CI green on Node 20/22; `npm run smoke` green; `colophon doctor` clean.
4. If rendering changed: corpus re-run and reviewed; goldens reviewed; engine
   pin/Dockerfile tag aligned; rendering change described in the changelog.
5. Migrations recorded in [docs/MIGRATION.md](docs/MIGRATION.md).

## After the tag

1. Read the release workflow run, including per-step conclusions.
2. Verify `npm view colophon-pdf version` and a clean-directory
   `npx -y colophon-pdf@latest <fixture> --receipt ...`.
3. Enable “Require two-factor authentication and disallow tokens” on the
   package once OIDC publishing is verified.
4. Optionally deprecate the old `tympan` package with a pointer to
   `colophon-pdf`.

Do not add an npm token or an `if:` guard to the publish step to work around a
configuration failure; fix the Trusted Publisher entry or repository naming.
