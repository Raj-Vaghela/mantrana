---

name: advisor
description: Consult or configure the advisor, a second (usually stronger) model that reviews your work like Claude Code's advisor. Use when the user runs /advisor, asks to set, change or turn off the advisor model, or asks you to consult the advisor. When the advisor is on, also consult it before committing to an approach on a non-trivial multi-step task, when an error keeps recurring, and before declaring such a task complete.
argument-hint: "[model | <cli>:<model> | off]"
---

# Advisor

The advisor is a second model that reviews your work at key moments and returns guidance. It is provided by the `mantrana` MCP server through two tools: `advisor` (consult) and `advisor_config` (settings). The model is chosen per agent and runs through that agent's own CLI and login, so any model the CLI offers can be the advisor.

## /advisor: choose, change or turn off the model

Argument, if your agent fills it in: `$ARGUMENTS`. Otherwise the argument is whatever the user typed after `/advisor`.

- **No argument**: call `advisor_config` with `action: "list_models"`. Show the numbered list as a picker (use your ask-the-user or choice tool if you have one; otherwise show the list and wait for the reply). When the user picks, call `advisor_config` with `action: "set"` and that model, or `action: "off"` for “No advisor”.
- **A model** (e.g. `opus`, `gpt-6.2-sol`, `anthropic/claude-opus-5-5`, or `<cli>:<model>` such as `claude:opus` to run the advisor on another installed CLI): call `advisor_config` with `action: "set"` and `model`. Pass `effort` too if the user gave one.
- **`off`**: call `advisor_config` with `action: "off"`.

Confirm in one line with the tool's answer, for example “Advisor set to opus”. Use `action: "status"` when the user asks which advisor is on.

## When to consult the advisor

Only when the advisor is on (the `advisor` tool's description says so). Call the `advisor` tool:

- before you commit to an approach on a non-trivial, multi-step task;
- when an error keeps recurring or you are stuck;
- before you declare a multi-step task complete;
- whenever the user asks you to consult the advisor.

Skip it for short or routine steps: each call uses extra tokens and can take a few minutes.

Pass `question` (what you want advice on) and `phase` (`planning`, `stuck`, `completion` or `other`). If the tool description says the advisor cannot see your conversation, also pass `context`: a self-contained brief of the user's goal, what you did, the current state, and the relevant code, errors and outputs.

## Using the guidance

Apply the advisor's guidance before continuing. If your own evidence contradicts a specific claim (a recommended step fails, or file contents disagree), tell the user about the conflict instead of following the advice blindly. If the result says the advisor declined or is unavailable, continue on your own and mention it briefly.

## If the tools are missing

If `advisor` and `advisor_config` are not available, the MCP server is not registered or the agent was not restarted. The same actions work from a shell:

```bash
mantrana status --host <agent>      # agent: claude-code, codex, antigravity, opencode, gemini-cli, qwen-code, copilot, cursor
mantrana models --host <agent>
mantrana set <model> --host <agent>
mantrana off --host <agent>
mantrana setup                      # register the MCP server again
```

<!-- mantrana managed file -->
