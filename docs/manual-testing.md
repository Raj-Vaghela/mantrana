# Manual testing

The automated tests use a fake CLI. Before a release, run this checklist on a computer where the agent CLIs are installed and signed in. Each “consult” step makes one real advisor call on your plan.

## 1. Install the build you're testing

Before the version is on npm, install the tarball globally:

```bash
git clone https://github.com/Raj-Vaghela/mantrana && cd mantrana
```

```bash
git checkout <branch-or-tag>
```

```bash
npm pack && npm install -g ./mantrana-*.tgz
```

Don't run `npx ./mantrana-*.tgz setup`. From the npx cache, setup registers `npx -y mantrana@<version>`, which only works once that version is published.

After publishing, test the real path instead: `npx mantrana@latest setup`.

## 2. Make a scratch project

```bash
mkdir -p ~/mantrana-test && cd ~/mantrana-test && git init -q && printf 'export const add = (a, b) => a - b;\n' > math.js
```

## 3. For each agent

| Agent       | `--host`      | Open the picker            | Check the registration               | `saw:` should name            |
| ----------- | ------------- | -------------------------- | ------------------------------------ | ----------------------------- |
| Claude Code | `claude-code` | `/mcp__mantrana__advisor`¹ | `claude mcp get mantrana`            | `Claude Code session <id>`    |
| Codex       | `codex`       | `$advisor`                 | `/mcp` in Codex                      | `Codex session <file>`        |
| OpenCode    | `opencode`    | `/advisor`                 | `opencode mcp list`                  | `OpenCode session <id>`       |
| Gemini CLI  | `gemini-cli`  | `/advisor`                 | `gemini mcp list`                    | `Gemini CLI session <file>`   |
| Qwen Code   | `qwen-code`   | `/advisor`                 | `qwen mcp list`                      | `Qwen Code session <file>`    |
| Copilot CLI | `copilot`     | `/advisor`                 | `copilot mcp get mantrana`           | `Copilot session <dir/file>`² |
| Cursor      | `cursor`      | `/advisor`                 | `cursor-agent mcp list`²             | `executor brief only`         |
| Antigravity | `antigravity` | `/advisor`                 | the MCP servers list in Antigravity² | `executor brief only`         |

¹ Also try plain `/advisor`. If Claude Code's built-in picker opens, that's expected (see the README); note which one opened.
² Not yet checked against a real signed-in CLI. These rows matter most.

Note one existing entry in the agent's config (another MCP server, say) and the file's permissions (`ls -l`), so you can check they survive.

1. **Setup:** `mantrana setup --host <host> --yes`.
   - Pass: ✓ for the MCP server, the skill and (where the agent has one) the `/advisor` command. Each config that already existed shows a `backup:` path.
   - Running it again shows `already up to date` for each.
2. **Registration:** restart the agent, then check the registration.
   - Pass: `mantrana` shows as connected (Copilot says `Enabled`). In Codex, `/mcp` lists the tools `advisor` and `advisor_config`.
3. **Pick a model:** in `~/mantrana-test`, open the picker with no argument.
   - Pass: a numbered list of the models that agent's CLI offers, ending in “No advisor (off)”.
   - Choosing one replies “Advisor set to <model>”.
4. **Consult:** start a fresh session and send: `The code word is <any new word>. Read math.js and tell me what add(2, 3) returns, then ask the advisor to check your answer and to repeat the code word.`
   - Pass: the tool result starts with `Advisor (<model> via <CLI>) reviewed the conversation · <time> · saw: <what the table says>, <n> events`.
   - The advice says -1 (a - b) and repeats your code word.
   - Cursor and Antigravity say `reviewed your brief` instead. That's expected.
5. **Other project (Codex, OpenCode, Copilot):** repeat step 4 in a second folder with a different code word.
   - Pass: the advisor repeats the new word, never the old one.
6. **Doctor:** `mantrana doctor`.
   - Pass: `registered: yes`, the CLI's path found, `advisor: <model> (saved)`.
   - `transcript:` reads “read automatically” for the first six agents in the table.
7. **Uninstall:** `mantrana uninstall --host <host> --yes`, then restart the agent.
   - Pass: `mantrana` is gone from the agent's MCP list, and the `advisor` skill and command are gone.
   - The entry you noted is still there, and the file's permissions are unchanged.

## 4. If something fails

Send:

- the agent and its CLI version (`<cli> --version`);
- the output of `mantrana doctor`;
- the last line of `~/.mantrana/logs/advisor.jsonl`;
- the tool result text (it holds no transcript).

`~/.mantrana/last-advice.md` has the full advice from the latest call.

## 5. Clean up

```bash
mantrana uninstall --all --yes
```

`mantrana doctor` should now show no agent with `registered: yes`. Then:

```bash
npm rm -g mantrana
```

```bash
rm -rf ~/.mantrana ~/mantrana-test
```
