# Security policy

## Reporting a vulnerability

Please report security problems privately through [GitHub's private vulnerability reporting](https://github.com/Raj-Vaghela/mantrana/security/advisories/new), not in a public issue. You'll get an acknowledgement within 3 working days and a plan within 10.

Please include the mantrana version, your agent and its version, and the steps to reproduce. Don't include real session transcripts or credentials.

## Supported versions

Only the latest release receives security fixes while mantrana is below 1.0.

## What mantrana touches

These are the places a security problem would matter most:

| Area                | What mantrana does                                                                                                                                                                                                      |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Session transcripts | Reads the calling agent's session files (for example `~/.claude/projects`, `~/.codex/sessions`) and sends them to the advisor model you chose, through that model's own CLI. It never sends them anywhere else.         |
| Credentials         | Never reads, copies or stores them. Each CLI authenticates itself.                                                                                                                                                      |
| Agent configuration | `mantrana setup` edits each agent's MCP configuration. It backs up every file first, keeps unrelated entries, and won't replace an entry it didn't write without `--force`.                                             |
| Child processes     | Runs agent CLIs with fixed arguments (no shell on macOS and Linux), from an empty temporary folder, in a read-only or no-tools mode where the CLI offers one, and with mantrana disabled inside them to stop recursion. |
| Local files         | Writes only `~/.mantrana/` (settings, a one-line-per-call log, the latest advice) and the agent config, skill and command files listed in the README.                                                                   |
| Network             | None of its own. No telemetry.                                                                                                                                                                                          |

## Supply chain

- mantrana has no runtime dependencies.
- Releases are published from GitHub Actions with npm trusted publishing, so each version carries a provenance attestation linking it to the commit and workflow that built it. Check it with `npm audit signatures`.
- Every release is staged and approved by a maintainer with two-factor authentication before it becomes public.
