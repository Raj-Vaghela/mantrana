# Adding an agent

Supporting a new agent takes up to four pieces. Each is optional except the first, and each has a counterpart for an existing agent to copy.

| Piece             | File                       | Needed when                                                                             |
| ----------------- | -------------------------- | --------------------------------------------------------------------------------------- |
| Adapter           | `src/adapters/index.js`    | The agent has a CLI that can run one prompt headless. This lets its models be advisors. |
| Host entry        | `src/hosts.js`             | The agent can call MCP tools. This lets it consult the advisor.                         |
| Install target    | `src/install/index.js`     | You want `mantrana setup` to register the server, skill and command.                    |
| Transcript reader | `src/transcripts/index.js` | The agent stores sessions somewhere readable. Without one, the agent sends a brief.     |

## 1. Find the facts

Before writing code, answer these from the CLI's `--help` and docs, and put the answers in your PR description:

- The headless command that runs one prompt with a chosen model, and whether it reads the prompt from stdin.
- Its output format (prefer JSON), and how errors look.
- How to make it read-only or tool-free, and how to stop it loading MCP servers.
- A command that lists models, and its output.
- Where it reads MCP servers, skills and slash commands, and their formats.
- Where it writes session transcripts, and how to tell which one is current.

## 2. Adapter

Copy the closest adapter (`claude` for JSON on stdin, `agy` or `copilot` for a prompt argument). Implement:

- `listModels({ bin })` → `{ models: [{ id, label? }], note? }`. Reuse `parseModelLines` for plain-text lists.
- `build({ model, effort, system, prompt, timeoutSec })` → `{ stdin?, variants: [args…], parse, cleanup? }`. Put the strictest flag set first, then fallbacks.
- `parse({ stdout, stderr, code })` → `{ text }` or `fail(code, detail)`.

Add a branch to `test/fixtures/fakecli.mjs` that mimics the CLI's real output, and a test in `test/advisor.test.js`.

## 3. Host, install target and reader

- Add the host to `HOSTS` with its CLI, reader and how users run `/advisor`.
- Add a `TARGETS` entry with the MCP config path and entry shape, skill folders and command files. Respect the agent's own environment variables for its config folder.
- Add a reader that returns `{ events, source, path }`. Use `pickSession` so the question-matching heuristic applies, and add a unit test with a small fixture.

## 4. Prove it

- `npm run check` passes.
- In the PR, paste the output of `mantrana doctor`, a `/advisor` model list, and one real advisor result from the new agent (with anything private removed).
