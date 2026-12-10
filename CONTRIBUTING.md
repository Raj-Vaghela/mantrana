# Contributing to mantrana

Thanks for helping. mantrana is small on purpose: one zero-dependency Node package, one adapter per agent CLI, and tests that run without network access. Changes that keep it that way are the easiest to merge.

## Ways to help

- **Report a bug** with the bug template, including `mantrana doctor` output. Never paste session transcripts, tokens or private code.
- **Confirm an agent works.** A comment like “Copilot CLI 1.4 on macOS: setup, `/advisor` and a call all worked” is useful.
- **Add or fix an agent adapter.** See [docs/adding-an-agent.md](docs/adding-an-agent.md). Each CLI's flags change often, and adapters are where most fixes land.
- **Improve the docs**, especially troubleshooting for a specific agent.

For anything bigger than a fix, open an issue first so we can agree on the approach before you spend time on it.

## Development

```bash
git clone https://github.com/Raj-Vaghela/mantrana && cd mantrana
npm ci
npm run check        # lint + tests + package preview
node cli/mantrana.js help
```

- Node.js 18.17 or newer. No runtime dependencies: please don't add any without discussing it first.
- `npm test` runs unit tests plus integration tests that drive the real MCP server against stand-in CLIs (`test/fixtures/fakecli.mjs`). They need no network or login.
- `npm run test:pack` packs the package and runs the tarball through `npx` (setup, status, doctor, MCP, uninstall) in a throwaway home. CI runs it on every OS.
- `npm run format` applies the house style (Biome).
- To try a change in a real agent, run `npm install -g .` from your checkout, then `mantrana setup --host <agent>`, and restart the agent.

## Pull requests

- Keep each PR to one change, with a test where behaviour changes.
- Say which agent and CLI version you tried it with if it touches adapters, transcripts or setup.
- Use [Conventional Commits](https://www.conventionalcommits.org/) for PR titles (`fix(codex): …`, `feat(adapters): add Kiro`). Releases and the changelog are generated from them.
- CI must pass on Linux and macOS. Windows runs too but doesn't block merges yet.

## AI assistance

AI coding tools are welcome here (mantrana is one), on these terms:

1. **Disclose it** in the PR template: which tool, and what it did.
2. **Own it.** You have read every line, run it, and can explain it in review. PRs whose author can't answer questions about their own change will be closed.
3. **Keep it small and tied to an issue.** Large unrequested AI-generated PRs, drive-by refactors and AI-written issue reports that haven't been checked against the code will be closed without review.
4. **No automated agents opening PRs or issues** on their own. A human submits every contribution.

This keeps review time spent on real work. Maintainers follow the same rules.

## Code of conduct

Everyone taking part agrees to the [Code of Conduct](CODE_OF_CONDUCT.md).

## Licence

By contributing, you agree that your contributions are licensed under the [MIT licence](LICENSE).
