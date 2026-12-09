# How mantrana works

mantrana is an MCP server that every supported agent starts over stdio. It gives the agent two tools, `advisor` and `advisor_config`, and an `advisor` prompt. A skill or slash command in each agent turns `/advisor` into calls to `advisor_config`.

```mermaid
sequenceDiagram
    participant U as You
    participant A as Your agent (executor)
    participant C as mantrana MCP server
    participant T as Session files
    participant X as Advisor CLI (claude, codex, agy, …)
    U->>A: /advisor opus
    A->>C: advisor_config(action=set, model=opus)
    C-->>A: Advisor set to opus
    Note over A: Later, at a key moment
    A->>C: advisor(question, phase)
    C->>T: read this session
    C->>X: headless run, read-only, empty folder
    X-->>C: guidance
    C-->>A: Reviewed / Declined / Unavailable (code)
```

## One consultation

1. **Setting.** `MANTRANA_MODEL` wins for the session; otherwise the model saved for this agent in `~/.mantrana/config.json`. A bare model runs on the agent's own CLI. `cli:model` runs on another CLI.
2. **Transcript.** The agent's reader finds the current session. It tries, in order: the session ID the agent exposes (for example `CLAUDE_CODE_SESSION_ID`), the session that already contains this call's question, then the newest session for the project. It turns the records into user, executor, tool call, tool result and summary events.
3. **Budget.** The renderer keeps the opening request and the newest events, shortens long tool output in the middle, and marks what it left out. CLIs that take the prompt as a command-line argument get a smaller budget, because Linux limits a single argument to 128 KiB.
4. **Run.** The adapter builds the command line. It tries a full set of flags first, then smaller sets if the CLI rejects a flag, so a renamed flag degrades the call instead of breaking it. The child runs from an empty temporary folder with `MANTRANA_DEPTH=1`, which makes any mantrana server inside it expose no tools.
5. **Result.** An answer that starts with `DECLINE:` becomes _Declined_. CLI failures are classified as `auth`, `invalid_model`, `rate_limited`, `context_too_long`, `timeout`, `cli_not_found`, `flags_rejected` or `exit_<n>`.

## Why the official CLIs

Running the advisor through each vendor's own CLI means mantrana needs no API keys, never handles credentials, uses whatever plan you already pay for under its own terms, and gets each CLI's model list for free. The cost is start-up time per call (a few seconds) and dependence on each CLI's headless flags, which the adapters' fallbacks soften.

## Setup

`src/install/index.js` holds every agent's file locations and formats. JSON configs are edited in place (JSONC is parsed but written back as JSON). Codex's TOML gets a marked block. Every edit is preceded by a backup, and an existing entry that mantrana didn't write is left alone unless you pass `--force`.
