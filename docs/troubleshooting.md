# Troubleshooting

Start with `mantrana doctor`. It shows, for each agent found on this computer, whether mantrana is registered, which CLI it found, the advisor setting, and whether the session can be read.

| Symptom                                                 | Likely cause                                                                                        | Fix                                                                                                                             |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `/advisor` does nothing or isn't listed                 | The agent wasn't restarted after setup                                                              | Restart it. In Codex, use `$advisor`.                                                                                           |
| Claude Code runs its own `/advisor`                     | Your plan has the built-in command, which takes precedence                                          | Use `/mcp__mantrana__advisor`, or ask “set the advisor to opus”.                                                                |
| The agent has no `advisor` tool                         | Registration missing or the server failed to start                                                  | `mantrana setup --host <agent>`, then check the agent's MCP list (`claude mcp list`, `codex mcp list`, `opencode mcp list`).    |
| `Unavailable (cli_not_found)`                           | The advisor CLI isn't on the PATH the agent gives MCP servers (common for IDEs started from a dock) | Run `mantrana setup` again from a terminal where the CLI works (it records that PATH), or set `MANTRANA_CLI_<NAME>=/full/path`. |
| `Unavailable (auth)`                                    | That CLI isn't signed in                                                                            | Open the CLI once and sign in, then retry.                                                                                      |
| `Unavailable (invalid_model)`                           | The CLI doesn't know the model                                                                      | `mantrana models --host <agent>` shows what it offers.                                                                          |
| `Unavailable (timeout)`                                 | The call took longer than 600 seconds                                                               | Use a faster model or a lower effort, or raise `MANTRANA_TIMEOUT_SEC`.                                                          |
| `Unavailable (flags_rejected)`                          | A CLI update changed its headless flags                                                             | Update mantrana; if it's still failing, open an issue with the CLI's version.                                                   |
| The advisor “reviewed your brief”, not the conversation | That agent's sessions aren't readable, or the reader couldn't find the current one                  | Expected for Antigravity and Cursor. Elsewhere, open an issue with `mantrana doctor` output.                                    |
| Setup refuses to change a file                          | An entry named `mantrana` exists that mantrana didn't write                                         | Remove it, or rerun with `--force`.                                                                                             |

On Windows, mantrana runs each CLI's npm shim (`claude.cmd`, `codex.cmd`, …) without cmd.exe, so newlines and quotes reach the CLI intact. One gap remains: when `agy` prints nothing to a pipe, macOS and Linux re-run it in a pseudo-terminal, but Windows has no fallback.

Logs: `~/.mantrana/logs/advisor.jsonl` (one line per call), and the latest advice in `~/.mantrana/last-advice.md`.

Still stuck? [Open an issue](https://github.com/Raj-Vaghela/mantrana/issues/new/choose) and include `mantrana doctor` output.
