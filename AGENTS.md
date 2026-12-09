# Instructions for AI coding agents

This file is for AI agents working in this repository. Humans: see CONTRIBUTING.md.

## Project

mantrana is a zero-dependency Node.js (ESM, Node 18.17+) package. It is an MCP server plus an installer that gives coding agents an "advisor" tool, modelled on Claude Code's advisor.

- `src/mcp.js`: the stdio MCP server (hand-written JSON-RPC; tools `advisor` and `advisor_config`, prompt `advisor`).
- `src/advisor.js`: one consultation: resolve the setting, read the transcript, build the prompt, run the CLI, classify the result.
- `src/adapters/index.js`: one adapter per CLI (headless run, model listing, flag fallbacks).
- `src/transcripts/index.js`: session readers per agent and the transcript renderer.
- `src/install/index.js`: where each agent keeps MCP config, skills and commands; setup and uninstall.
- `src/hosts.js`, `src/config.js`, `src/prompt.js`, `src/util.js`, `src/cli.js`.

## Rules

- Do not add runtime dependencies.
- Keep the MCP server's stdout for JSON-RPC only; log to stderr or `~/.mantrana/logs`.
- Never send transcript content anywhere except the advisor CLI, and never read credentials.
- Any change to an agent's config format needs a test in `test/advisor.test.js` that proves unrelated entries survive.
- Run `npm run check` before you finish. It must pass.
- Follow the AI assistance rules in CONTRIBUTING.md: the human who submits your work must be able to explain it.
