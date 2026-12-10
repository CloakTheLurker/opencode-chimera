# Publishing opencode-chimera to npm

The package is published by GitHub Actions trusted publishing (OIDC): the
`publish.yml` workflow runs on a `v<version>` tag, checks the tag against
`package.json`, and runs `npm publish --provenance`. No npm token is stored
anywhere. Releases after the first need nothing but a version bump, a
changelog entry, and a tag.

## One-time setup

Done on 2026-12-10: `0.1.0` published by hand, trusted publisher registered
on npmjs.com, and `0.1.1` published by the workflow on tag `v0.1.1` with a
provenance attestation (check: `npm view opencode-chimera@0.1.1
dist.attestations`). The first tag attempt failed on the runner's bundled
npm 10.9.9 (see below); the tag was moved to the fixed commit before
re-pushing, since `0.1.1` had never reached the registry.

Trusted publishing has to be registered against the package on npmjs.com,
and a package must exist before its trusted publisher can be configured.
So the first release goes by hand, once:

1. Push `main` to `CloakTheLurker/opencode-chimera` and check the `test`
   workflow is green.
2. Log in on a machine with 2FA: `npm login` (WebAuthn if offered).
3. First publish, by hand, from this folder:

   ```bash
   npm publish --access public
   ```

   `prepack` runs the typecheck and the whole test suite first, so a red
   suite cannot ship.
4. On npmjs.com, open the `opencode-chimera` package page → Access →
   Trusted Publisher, and register:

   - Provider: GitHub Actions
   - Organization/user: `CloakTheLurker`
   - Repository: `opencode-chimera`
   - Workflow filename: `publish.yml`
   - Environment: *(leave empty)*

   Also enable "require 2FA / disallow tokens" on the package if npm offers
   it: from now on only the workflow can publish, which is the point.

   The workflow installs `npm@latest` before publishing: trusted
   publishing's OIDC token exchange needs npm >= 11.5.1, and Node 22's
   bundled npm (10.9.x) instead PUTs unauthenticated and gets a 404 from
   the registry — while provenance signing still succeeds, which makes it
   look like a trusted-publisher misconfiguration. It is not one.
5. Optionally land the tokenless flow with a throwaway patch: bump to
   `0.1.1`, tag `v0.1.1`, and watch the `publish` workflow. If it goes green
   unattended, publishing is set up.

## Every release after that

1. Bump `version` in `package.json` (and `package-lock.json` follows with
   `npm install --package-lock-only`).
2. Add the release to `CHANGELOG.md`.
3. Commit, then tag and push the tag: `git tag v<version> && git push origin v<version>`.
4. The `publish` workflow tests, checks the tag matches `package.json`,
   and publishes with provenance. npm versions are immutable — a bad
   release is superseded by a new version, never overwritten.

## Local checks before any of this

```bash
npm run typecheck
npm test
npm pack --dry-run   # the tarball must list src/, skills/ and LICENSE
```

The tarball carries `src/` and `skills/` (the skill file is read at plugin
load, so a tarball without it installs a plugin that crashes on startup —
`test/` never ships).
