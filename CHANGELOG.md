# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/). From 0.1.0 on, release-please writes this file from commit messages.

## 0.1.0 (unreleased)

### Features

- `advisor` MCP tool: the agent consults a second model before committing to an approach, when stuck, and before declaring a task done, with Reviewed, Declined and Unavailable outcomes.
- `/advisor` in every supported agent: pick from the models the agent's CLI offers, set a model, or turn it off; plus a per-session `MANTRANA_MODEL` override.
- Advisor runs through Claude Code, Codex, Antigravity, OpenCode, Copilot CLI, Cursor Agent, Qwen Code and Gemini CLI, and can use another installed CLI's models with `<cli>:<model>`.
- The advisor reads the full session from Claude Code, Codex and OpenCode, reads Copilot CLI, Qwen Code and Gemini CLI sessions on a best-effort basis, and falls back to a brief from the agent elsewhere.
- `mantrana setup`, `uninstall` and `doctor` for all eight agents, with backups and protection for entries mantrana didn't write.
