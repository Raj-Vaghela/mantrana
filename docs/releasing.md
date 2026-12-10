# Releasing

Only a maintainer can do this: it needs the npm account (with 2FA) and admin rights on the GitHub repo.

The first version, 0.1.0, is published by hand, because npm only lets you add a trusted publisher to a package that already exists. Every later version goes through `release.yml`: release-please, then a staged npm publish that you approve.

## First release (0.1.0)

**Before you start**

- npm 11.15 or newer (`npm -v`). Older versions have no `npm trust`.
- 2FA turned on for your npm account.
- CI green on `main`, and the manual checklist ([manual-testing.md](manual-testing.md)) passed.

**1. Build from a clean clone.**

```bash
git clone https://github.com/Raj-Vaghela/mantrana && cd mantrana
```

```bash
npm ci && npm run check && npm run test:pack
```

**2. Date the changelog.**

In `CHANGELOG.md`, change `## 0.1.0 (unreleased)` to `## 0.1.0 (YYYY-MM-DD)`. Commit that to `main` through a PR, then pull it into the clean clone.

**3. Check what will ship.**

```bash
npm view mantrana
```

Expect a 404, since the name is still free.

```bash
npm publish --dry-run
```

Expect `mantrana@0.1.0` and about 22 files: `cli/`, `src/`, `skill/`, the plugin manifests, `server.json`, `README.md`, `LICENSE`, `package.json` and the icon.

**4. Publish.**

```bash
npm login
```

```bash
npm publish
```

npm asks for your 2FA code.

If you'd rather inspect the exact tarball first: `npm stage publish`, then `npm stage download <id>`, then `npm stage approve <id>`. Staging can create a new package too.

**5. Check it's live.**

```bash
npm view mantrana version
```

```bash
npx -y mantrana@0.1.0 --version
```

**6. Tag the release on GitHub.**

release-please finds the previous version from GitHub _releases_ (a tag alone isn't enough), so create both on the commit you published:

```bash
git tag v0.1.0 && git push origin v0.1.0
```

Then, on GitHub, create a release: Releases → Draft a new release → tag `v0.1.0`, title `v0.1.0`, with the 0.1.0 section of the changelog as the notes.

If release-please opened a release PR before this step, don't merge it. It updates itself on the next push to `main`, once it can see `v0.1.0`.

**7. Set up trusted publishing.**

Create the GitHub environment `release.yml` publishes from: Settings → Environments → New environment → `npm`. Optionally, add yourself as a required reviewer, which gives you a second gate before each publish.

Then link the package to that workflow and environment, allowing staged publishing only:

```bash
npm trust github mantrana --file release.yml --repo Raj-Vaghela/mantrana --env npm --allow-stage-publish
```

```bash
npm trust list mantrana
```

The same setting is on npmjs.com under the package's settings, as a trusted publisher. Once it works, turn off token publishing in the package settings so only the workflow (and you, with 2FA) can publish.

**8. Publish to the MCP Registry.**

Actions → “Publish to MCP Registry” → Run workflow on `main`. It checks that `server.json` matches `package.json`, validates it with the registry, signs in with GitHub OIDC and publishes `io.github.Raj-Vaghela/mantrana`.

Check that it's listed:

```bash
curl -s "https://registry.modelcontextprotocol.io/v0/servers?search=io.github.Raj-Vaghela/mantrana"
```

**9. Try it like a new user.**

On a machine or container that has never had mantrana:

```bash
npx mantrana@latest --version
```

```bash
npx mantrana@latest setup --dry-run
```

Then run [manual-testing.md](manual-testing.md) once with the published package.

## Later releases

1. Merge pull requests into `main` with Conventional Commit titles (`fix: …`, `feat: …`). release-please keeps a release PR open with the next version and changelog.
2. Merge the release PR. That tags `vX.Y.Z`, creates the GitHub release, and runs `release.yml`, which lints, tests and runs `npm stage publish`. The staged version isn't public yet.
3. Approve it. `npm stage list mantrana` shows its id; then run `npm stage approve <id>`, which asks for your 2FA code.
4. Run “Publish to MCP Registry”, as in step 8.
5. Check `npx mantrana@latest --version`.

Before 1.0, `feat:` raises the minor version and `fix:` the patch.
