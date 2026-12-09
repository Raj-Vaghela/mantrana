<!-- Text art made with chafa, FIGlet, Diagon and boxes. scripts/readme-art.mjs rebuilds it. -->

```text
                                   ██
                                 ▄████▄
                                ▐██████▌
                               ▐██▀  ▀██▌
                               ▐██    ██▌
                               ▐██    ██▌
                                 ▀████▀
                            ▐██████████████▌
                             ▀████████████▀
                                ▀▀▀▀▀▀▀▀

███╗   ███╗ █████╗ ███╗   ██╗████████╗██████╗  █████╗ ███╗   ██╗ █████╗
████╗ ████║██╔══██╗████╗  ██║╚══██╔══╝██╔══██╗██╔══██╗████╗  ██║██╔══██╗
██╔████╔██║███████║██╔██╗ ██║   ██║   ██████╔╝███████║██╔██╗ ██║███████║
██║╚██╔╝██║██╔══██║██║╚██╗██║   ██║   ██╔══██╗██╔══██║██║╚██╗██║██╔══██║
██║ ╚═╝ ██║██║  ██║██║ ╚████║   ██║   ██║  ██║██║  ██║██║ ╚████║██║  ██║
╚═╝     ╚═╝╚═╝  ╚═╝╚═╝  ╚═══╝   ╚═╝   ╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═══╝╚═╝  ╚═╝

                   counsel before your agent commits
```

<p align="center">
  <a href="https://github.com/Raj-Vaghela/mantrana/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Raj-Vaghela/mantrana/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://www.npmjs.com/package/mantrana"><img alt="npm" src="https://img.shields.io/npm/v/mantrana?color=F5A524&labelColor=1B1D4E"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/Raj-Vaghela/mantrana"><img alt="OpenSSF Scorecard" src="https://api.scorecard.dev/projects/github.com/Raj-Vaghela/mantrana/badge"></a>
  <a href="LICENSE"><img alt="MIT licence" src="https://img.shields.io/badge/licence-MIT-F5A524?labelColor=1B1D4E"></a>
  <img alt="Node 18.17 or newer" src="https://img.shields.io/badge/node-%E2%89%A518.17-F5A524?labelColor=1B1D4E">
  <img alt="No runtime dependencies" src="https://img.shields.io/badge/runtime%20deps-0-F5A524?labelColor=1B1D4E">
</p>

mantrana gives your coding agent an **advisor**: a second, usually stronger model that it consults at the moments that decide the outcome. Before it commits to an approach, when an error keeps coming back, and before it says the task is done, the advisor reads the session (every message, tool call and result) and sends back guidance the agent applies before it continues.

It works the way Claude Code's built-in advisor does, but in **Claude Code, Codex, Antigravity, OpenCode, GitHub Copilot CLI, Cursor, Qwen Code and Gemini CLI**. It runs the advisor through your agent's own CLI and login, so you can pick **any model that CLI offers**, or a model from another CLI you have installed.

<!-- Demo: add docs/demo.gif (a 30-second recording of /advisor and one advisor call) and link it here. -->

## Quick start

You need Node.js 18.17 or newer and at least one supported agent.

```bash
npx mantrana setup        # pick your agents; nothing is written until you confirm
```

Restart your agent, then pick an advisor model:

```
/advisor                  → choose from the models your CLI offers
/advisor opus             → Advisor set to opus
/advisor codex:gpt-6.2-sol → use a model from another installed CLI
/advisor off              → turn it off
```

The advisor starts **off**, as Claude Code's does. Once it's on, your agent calls it when it judges a second opinion is worth it, or when you ask: “check this plan with the advisor”.

## What a call looks like

```text
 ┌──────────┐                       ┌────────┐                ┌─────────────┐
 │Your agent│                       │mantrana│                │Advisor model│
 └────┬─────┘                       └───┬────┘                └──────┬──────┘
      │                                 │                            │
      │ advisor("Is this plan sound?")  │                            │
      │────────────────────────────────>│                            │
      │                                 │                            │
      │                                 │question + the whole session│
      │                                 │───────────────────────────>│
      │                                 │                            │
      │                                 │          guidance          │
      │                                 │<───────────────────────────│
      │                                 │                            │
      │Reviewed, Declined or Unavailable│                            │
      │<────────────────────────────────│                            │
 ┌────┴─────┐                       ┌───┴────┐                ┌──────┴──────┐
 │Your agent│                       │mantrana│                │Advisor model│
 └──────────┘                       └────────┘                └─────────────┘
```

An illustrative result, as the agent receives it:

```text
Advisor (opus via Claude Code) reviewed the conversation · 38s · saw: Claude Code session 3f9c…, 214 events

Assessment: the retry wrapper hides the real failure. The 401s start after the
token refresh in src/auth/session.ts, not in the HTTP client.

1. Log the refresh response in refreshToken() before changing the retry logic.
2. The test mocks a 200 for /oauth/token, so it can't catch this. Add a case for a 400.
3. Revert the retry count to 3; raising it to 10 only delays the failure.
```

The agent applies the guidance, and it says so when its own evidence disagrees with a point. If the advisor has nothing to add, it **declines**. If it can't run (not signed in, timed out, unknown model), the agent sees **Unavailable** with a reason code and carries on.

## Supported agents

| Agent                              | Run `/advisor` with     | Advisor runs on   | Advisor sees              |
| ---------------------------------- | ----------------------- | ----------------- | ------------------------- |
| Claude Code                        | `/advisor`              | `claude -p`       | The full session          |
| Codex                              | `$advisor` or `/skills` | `codex exec`      | The full session          |
| Antigravity (agy CLI and IDE)      | `/advisor`              | `agy -p`          | A brief from the agent    |
| OpenCode                           | `/advisor`              | `opencode run`    | The full session          |
| GitHub Copilot CLI                 | `/advisor`              | `copilot -p`      | The session (best effort) |
| Cursor                             | `/advisor`              | `cursor-agent -p` | A brief from the agent    |
| Qwen Code                          | `/advisor`              | `qwen`            | The session (best effort) |
| Gemini CLI (API key or Enterprise) | `/advisor`              | `gemini -p`       | The session (best effort) |

Where the session can't be read, the agent writes the advisor a self-contained brief instead: the goal, what it tried, the current state, and the relevant code and errors. “Best effort” means mantrana reads those session files with a general-purpose parser and falls back to the brief if it finds nothing.

In Claude Code, the built-in `/advisor` takes precedence where your plan has it. Use `/mcp__mantrana__advisor`, or just ask “set the advisor to opus”.

## Picking a model

`/advisor` lists what your agent's CLI reports:

| Agent       | Where the list comes from                                                                              |
| ----------- | ------------------------------------------------------------------------------------------------------ |
| Claude Code | Aliases (`fable`, `opus`, `sonnet`, `haiku`) and current model IDs, or `availableModels` if you set it |
| Codex       | `codex debug models`                                                                                   |
| OpenCode    | `opencode models` (every `provider/model` you can use)                                                 |
| Antigravity | `agy models`                                                                                           |
| Copilot CLI | `copilot help config`                                                                                  |
| Cursor      | `cursor-agent models`                                                                                  |
| Gemini CLI  | `gemini models`                                                                                        |

Any ID the CLI accepts works, even if it isn't listed. Add an effort level with `/advisor gpt-6.2-sol high` or `mantrana set gpt-6.2-sol --effort high --host codex`. Prefix a model with another CLI's name (`claude:`, `codex:`, `opencode:`, `agy:`, `copilot:`, `cursor-agent:`, `qwen:`, `gemini:`) to run the advisor there.

## Privacy, cost and safety

- **No telemetry.** mantrana sends nothing anywhere except to the model you picked, through that model's own CLI.
- **Your login, your plan.** The advisor runs through the official CLI you already use. mantrana never reads, copies or forwards credentials, so usage counts against that CLI's plan or API key, under its terms.
- **Read-only advisor.** Each call runs the CLI headless from an empty folder, with tools off or a read-only mode where the CLI has one, and with mantrana disabled inside it, so the advisor can't edit files or call itself.
- **Local records.** A one-line log of each call is kept in `~/.mantrana/logs/advisor.jsonl`, and the latest advice in `~/.mantrana/last-advice.md`. Delete them whenever you like.
- **Long sessions are trimmed** to fit the advisor's context: the opening request and the most recent events are kept, and long tool outputs are shortened in the middle.

## Compared with Claude Code's built-in advisor

|                             | Claude Code `/advisor`               | mantrana                                                                              |
| --------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------- |
| Agents                      | Claude Code                          | Claude Code, Codex, Antigravity, OpenCode, Copilot CLI, Cursor, Qwen Code, Gemini CLI |
| Advisor models              | Claude models                        | Any model any installed CLI offers                                                    |
| Where it runs               | Anthropic's servers                  | Your machine, through the agent's CLI                                                 |
| Sees the full session       | Always                               | Claude Code, Codex, OpenCode; best effort or a brief elsewhere                        |
| Requires a stronger advisor | Yes                                  | No: there is no common ranking across vendors                                         |
| Per-session override        | `--advisor`                          | `MANTRANA_MODEL=…`                                                                    |
| Turn off                    | `CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1` | `MANTRANA_DISABLE=1`                                                                  |

## Configuration

| Setting                          | Effect                                                                 |
| -------------------------------- | ---------------------------------------------------------------------- |
| `/advisor …` or `mantrana set …` | The default advisor for that agent, saved in `~/.mantrana/config.json` |
| `MANTRANA_MODEL`                 | The advisor for this session only                                      |
| `MANTRANA_EFFORT`                | Reasoning effort for this session                                      |
| `MANTRANA_TIMEOUT_SEC`           | Per-call limit (default 600)                                           |
| `MANTRANA_DISABLE=1`             | Turns the advisor off everywhere                                       |
| `MANTRANA_CLI_<NAME>`            | Path to a CLI, e.g. `MANTRANA_CLI_CODEX=/opt/bin/codex`                |

## Commands

```bash
mantrana setup [--host codex,opencode] [--all] [--yes] [--dry-run]
mantrana status  --host codex
mantrana models  --host opencode --filter anthropic
mantrana set opus --host claude-code
mantrana off     --host claude-code
mantrana ask "Is this migration plan sound?" --host codex --context-file brief.md
mantrana doctor
mantrana uninstall --host codex
mantrana print-config      # MCP JSON for any other MCP client
```

## What setup changes

Setup shows the plan and asks first, backs up every file it edits, keeps unrelated entries, and never replaces an entry it didn't write unless you pass `--force`. It raises the agent's tool timeout to 15 minutes where the agent has one. `mantrana uninstall` reverses it.

<details>
<summary>Files setup edits, by agent</summary>
<br>

| Agent       | MCP registration                                                   | Skill or command                                              |
| ----------- | ------------------------------------------------------------------ | ------------------------------------------------------------- |
| Claude Code | `~/.claude.json` → `mcpServers.mantrana`                           | `~/.claude/skills/advisor`                                    |
| Codex       | `~/.codex/config.toml` → `[mcp_servers.mantrana]` (a marked block) | `~/.agents/skills/advisor`                                    |
| Antigravity | `~/.gemini/config/mcp_config.json`                                 | `~/.gemini/config/skills/advisor`                             |
| OpenCode    | `~/.config/opencode/opencode.json(c)` → `mcp.mantrana`             | `commands/advisor.md`, `skills/advisor`                       |
| Copilot CLI | `~/.copilot/mcp-config.json`                                       | `~/.copilot/skills/advisor`, `~/.agents/skills/advisor`       |
| Cursor      | `~/.cursor/mcp.json`                                               | `~/.cursor/commands/advisor.md`, `~/.agents/skills/advisor`   |
| Qwen Code   | `~/.qwen/settings.json`                                            | `~/.qwen/commands/advisor.toml`, `~/.qwen/skills/advisor`     |
| Gemini CLI  | `~/.gemini/settings.json`                                          | `~/.gemini/commands/advisor.toml`, `~/.agents/skills/advisor` |

</details>

Prefer plugins? The repo is also a Claude Code plugin and a Codex plugin (`.claude-plugin/`, `.codex-plugin/`). Use either the plugin or `mantrana setup` for an agent, not both. In Claude Code:

```
/plugin install mantrana --marketplace Raj-Vaghela/mantrana
```

As a Claude Code plugin, the command is `/mantrana:advisor`.

## Troubleshooting

Run `mantrana doctor` first. Common fixes are in [docs/troubleshooting.md](docs/troubleshooting.md).

## Contributing

Bug reports, new agent adapters and fixes are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md); [docs/adding-an-agent.md](docs/adding-an-agent.md) walks through supporting a new CLI. Please read the [AI assistance policy](CONTRIBUTING.md#ai-assistance) before opening a pull request.

## Acknowledgements

The idea comes from Claude Code's advisor tool. The multi-agent setup approach (config locations, backups, and preserving unrelated entries) follows [REA](https://github.com/morluto/rea) (MIT).

mantrana is an independent project. It is not affiliated with or endorsed by Anthropic, OpenAI, Google, GitHub, Anysphere, Alibaba or the OpenCode project. Product names are used only to say what mantrana works with.

The text art in this README is made with [chafa](https://hpjansson.org/chafa/), [FIGlet](https://github.com/patorjk/figlet.js), [Diagon](https://github.com/ArthurSonzogni/Diagon) and [boxes](https://boxes.thomasjensen.com). [scripts/readme-art.mjs](scripts/readme-art.mjs) rebuilds it.

## The name

```text
 / ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~ \
|  /~~\                                                         /~~\  |
|\ \   |            mantraṇā  (Sanskrit and Hindi)             |   / /|
| \   /|                                                       |\   / |
|  ~~  |      deliberation: the closed-door counsel where      |  ~~  |
|      |   a decision is thought through before anyone acts.   |      |
|      |                                                       |      |
 \     |~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~|     /
  \   /                                                         \   /
   ~~~                                                           ~~~
```

_Mantrana_ (मंत्रणा) is the counsel a ruler held behind closed doors before acting. mantrana brings that step to your coding agent.

## Licence

[MIT](LICENSE)

<!-- mcp-name: io.github.Raj-Vaghela/mantrana -->
