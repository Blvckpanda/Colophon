# Releasing

Colophon follows [Semantic Versioning](https://semver.org/) for the package and
[Keep a Changelog](https://keepachangelog.com/) for history. Rendering changes
are release-worthy changes even when the API is unchanged.

## What counts as a breaking change

- Removing or renaming a CLI flag, library option, exported function, or JSON
  report field.
- Changing the receipt schema in a non-additive way (requires a
  `RECEIPT_SCHEMA_VERSION` bump and a docs update).
- Changing the output contract of an existing profile (for example changing the
  meaning of `accessible`).
- Changing default output bytes without documenting it. A Playwright/Chromium
  bump, a deterministic-tail change, or a preset/default layout change is a
  **rendering change** and must be called out in the changelog.

Additive fields, new profiles, new docs, and new commands are minor releases
before 1.0 per the project's pre-1.0 practice, but still need tests and docs.

## Release checklist

1. **Working tree clean and current.** Pull the branch you intend to release.
2. **Version bump.** `package.json` (and `package-lock.json` root entry) to the
   new version.
3. **Changelog.** Move/add the release section in `CHANGELOG.md`, with Added /
   Changed / Fixed / Removed and honest notes about rendering changes,
   validator measurements, and migration impact. Entries before 0.10.0 use the
   former Tympan name; do not rewrite them.
4. **Docs.**
   - Update truth labels and any version references in `docs/`.
   - Update [MIGRATION.md](MIGRATION.md) if names/flags/paths changed.
   - Update [ROADMAP.md](ROADMAP.md) and the app roadmap if a milestone moved.
   - Update benchmark reports only from a real run.
5. **Engine pin.** If `playwright` changed: edit `package.json` with the exact
   version, update the Dockerfile base image tag to match, run the full gates,
   and re-evaluate golden baselines deliberately.
6. **Run gates locally or in CI:**

   ```bash
   npm ci
   npx playwright install chromium
   npm test
   npm run docs:check
   npm run smoke
   colophon doctor
   ```

   Run `npm run corpus` when rendering or layout changed and review the diff in
   [BENCHMARKS.md](BENCHMARKS.md). Do not hand-edit generated benchmark files.
7. **Commit and tag.** Commit the release, then push the tag:

   ```bash
   git tag vX.Y.Z
   git push origin main
   git push origin vX.Y.Z
   ```

   The release workflow `.github/workflows/release.yml` runs on `v*` tags.

## Release workflow (automation)

`.github/workflows/release.yml` publishes to npm when a version tag is pushed:

- **Trusted publishing via OIDC** — there is no npm token secret in the
  repository. The job has `id-token: write`; the publish step authenticates
  against the package's Trusted Publisher entry on npm.
- **Runtime requirements (verified from npm docs, 2026-12-26)** — trusted
  publishing needs npm CLI **≥ 11.5.1** and Node **≥ 22.14.0**. The workflow
  runs Node 24 and upgrades to exact `npm@11.21.1` (unpinned `@latest` is a
  supply-chain footgun). Provenance is generated automatically for public
  packages from public repositories; keeping `--provenance` is harmless.
- **Supply-chain pinning** — actions are pinned to full commit SHAs.
- **Pack guard** — `npm pack --dry-run` and `npm pack` run before publish.
- **Artifact promotion** — the same tarball is uploaded and attached to the
  GitHub Release in a separate job without `id-token: write`.
- **No `if:` guard on publish** — failures must be loud. There is no token
  fallback to hide a broken Trusted Publisher configuration.

### Trusted Publisher settings

On npm, the package `colophon-pdf` must have a Trusted Publisher entry for:

- GitHub owner/repository: `Blvckpanda/Colophon` (or the actual repository
  name if it has not been renamed yet);
- workflow filename: `release.yml` (exact, with the extension);
- allowed actions: at least `npm publish` for the direct-publish workflow
  (newer configurations also allow choosing `npm stage publish`; stage-only is
  the most secure but requires maintainer 2FA approval per release).

Verified npm rules (docs checked 2026-12-26):

- **The package must already exist on the npm registry before a Trusted
  Publisher can be configured.** `npm trust` documents this prerequisite, and
  the npmjs package-settings UI is per-package. This is the bootstrap problem
  for a new name like `colophon-pdf`.
- **A newly created Trusted Publisher configuration must complete its first
  successful publish within 2 days.** If it is not validated in that window it
  expires; delete it, create a new one, and publish within 2 days again.
- **Existing trusted publisher connections cannot be edited.** To change
  repository/workflow, delete the connection and create a new one. Renaming the
  GitHub repository changes the OIDC repository claim, so a connection created
  for `Blvckpanda/Tympan` will stop matching after the rename to
  `Blvckpanda/Colophon`.
- **`package.json` `repository.url` must exactly match the GitHub repository**
  or OIDC publish authentication fails.
- Up to 10 trusted publishers per package. After OIDC is verified, npm
  recommends Settings → Publishing access → “Require two-factor authentication
  and disallow tokens” so traditional tokens cannot publish.
- `npm trust` CLI needs npm ≥ 11.15.0, account 2FA, a package that exists, and
  a normal interactive login (granular tokens with bypass-2FA are not accepted
  for trust commands). The website package settings are the alternative.

### First publish of a new package name (`colophon-pdf`)

Because `colophon-pdf` is new, OIDC alone cannot create it before a Trusted
Publisher exists. Choose one bootstrap path; all end with an OIDC publish
validating the Trusted Publisher within 2 days.

**Path A — recommended if you can use a terminal with 2FA (no long-lived token):**

1. Publish a tiny bootstrap version from a clean checkout using an interactive
   `npm login` + `npm publish --access public` (2FA prompt), e.g. version
   `0.0.1` with minimal/placeholder contents. This creates the package on npm.
   (Or use `npm stage publish` from a machine with write access and approve it
   with 2FA; staging a non-existent package creates a public `0.0.0-stage`
   placeholder.)
2. On npmjs.com → `colophon-pdf` → Settings → Trusted publishing, add the
   GitHub Actions publisher for the **actual** repo (`Blvckpanda/Colophon`, or
   `Tympan` until renamed), workflow `release.yml`, allowing `npm publish`.
3. Push the `v0.10.0` tag immediately. The release workflow publishes the real
   0.10.0 via OIDC, which validates the Trusted Publisher. Complete this within
   2 days of creating the configuration.
4. Verify `npm view colophon-pdf version` shows `0.10.0`, run a clean-directory
   `npx -y colophon-pdf@latest doctor`, then enable “disallow tokens”.

**Path B — if the expiring `aipdf_npm_token` is still valid and needed:**

1. Today (before it expires 2026-12-27), use the token once to publish the
   bootstrap or `0.10.0` itself (prefer a fresh least-privilege granular token
   with access to the package/all packages and bypass-2FA only if doing a
   direct publish; staging does not require bypass-2FA). Do not wire it into
   the release workflow.
2. If 0.10.0 was published directly by token, still configure the Trusted
   Publisher and publish the next patch (for example 0.10.1) via a tag within
   2 days so OIDC is validated; if you only published a bootstrap version,
   publish 0.10.0 via tag instead.
3. Verify, then revoke or let the old token expire.

**Path C — staged-only bootstrap:** stage a placeholder version with
`npm stage publish` and approve the placeholder with maintainer 2FA; then
configure the Trusted Publisher and publish 0.10.0 via tag within 2 days.
Avoid leaving a staged 0.10.0 conflicting with the tagged publish.

Do not re-add a long-lived npm token secret to the workflow as a shortcut. It
undermines the OIDC guarantee and bypass-2FA direct publishing with granular
tokens is being removed in January 2027.

### The expiring `aipdf_npm_token` (email reminder, 2026-12-26)

The npm reminder says granular token **`aipdf_npm_token`** expires
**2026-12-27**. Verified facts:

- This repository does **not** reference it: `.github/workflows/release.yml`
  has no `NPM_TOKEN`/`NODE_AUTH_TOKEN` secret and publishes via OIDC. Letting
  it expire cannot break the release workflow.
- If any other workflow, other repository, local `~/.npmrc`, or script uses
  it, any publish/login with that token will fail after expiry
  (`E401`/`ENEEDAUTH`). Check GitHub repository/organization secrets and local
  npm config before deleting it.
- If it is unused, **let it expire or revoke it** at npmjs.com → Access Tokens.
  There is no reason to extend a legacy name token. Since August 2026,
  creating/managing tokens itself requires an interactive 2FA login on npmjs.com.
- If you need a token for the one-time `colophon-pdf` bootstrap today, prefer
  creating a fresh granular token scoped to the minimum needed package(s),
  with the shortest practical expiry; use it once and revoke it. Direct
  publish with bypass-2FA tokens still works through 2026 but is deprecated
  and slated for removal in January 2027.

### Tympan package and repo rename

If you rename `Blvckpanda/Tympan` → `Blvckpanda/Colophon`, the existing
`tympan` package's Trusted Publisher connection (created for the old repo
name) no longer matches. Delete and recreate that connection with the new
repository name if you intend to publish a deprecation release of `tympan`
from CI. Optionally deprecate the old package with a pointer to
`colophon-pdf` (`npm deprecate tympan "Renamed to colophon-pdf"`).

## What not to do

- Do not publish from an unformatted local working tree with untested changes.
- Do not force-push tags or move a published version.
- Do not commit secrets, npm tokens, or `.env` files. (Trusted publishing means
  there should be no npm token to leak.)
- Do not rewrite historical changelog entries to erase the Tympan lineage; the
  rename is documented in [MIGRATION.md](MIGRATION.md).
- Do not regenerate goldens just to make a failing suite green without
  reviewing the visual diff.

## Release notes

The GitHub Release uses generated notes from commits; the durable human record
is `CHANGELOG.md`. For rendering or standards releases, add a short summary
section to the changelog that names:

- the Playwright/Chromium pin;
- what output bytes or profile behavior changed and why;
- validator measurements (name/version and results);
- migration instructions, if any.

## Post-release checks

- CI, docs check, and release workflow are green.
- `npm view colophon-pdf version` shows the new version.
- A clean-directory `npx -y colophon-pdf@latest <fixture> --receipt ...` works.
- The Docker image built from the repository runs `colophon serve` and passes
  `/healthz`.
- Docs site/repository pages reflect the new version and links.

## Related documents

- [DEPLOYMENT.md](DEPLOYMENT.md) — runtime environments and container notes.
- [TESTING.md](TESTING.md) — gates and test expectations.
- [DETERMINISM.md](DETERMINISM.md) — what an engine bump means.
- [CHANGELOG.md](../CHANGELOG.md) — history.
