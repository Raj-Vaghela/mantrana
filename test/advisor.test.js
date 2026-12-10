import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(ROOT, "cli", "mantrana.js");
const FAKE = join(ROOT, "test", "fixtures", "fakecli.mjs");
const CLIS = ["claude", "codex", "opencode", "agy", "gemini", "qwen", "copilot", "cursor-agent"];

const sandbox = (extraEnv = {}) => {
  const home = mkdtempSync(join(tmpdir(), "aa-test-"));
  const bin = join(home, "fakebin");
  const work = join(home, "project");
  mkdirSync(bin, { recursive: true });
  mkdirSync(work, { recursive: true });
  const env = {
    PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
    HOME: home,
    MANTRANA_TEST_HOME: home,
    MANTRANA_HOME: join(home, ".mantrana"),
    FAKE_LOG: join(home, "fake.log"),
    XDG_CONFIG_HOME: join(home, ".config"),
  };
  for (const name of CLIS) {
    const path = join(bin, name);
    writeFileSync(path, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" ${name.replace("-agent", "")} "$@"\n`);
    chmodSync(path, 0o755);
    env[`MANTRANA_CLI_${name.toUpperCase().replace(/-/g, "_")}`] = path;
  }
  return { home, bin, work, env: { ...env, ...extraEnv } };
};

const fakeLog = (sb) =>
  existsSync(sb.env.FAKE_LOG)
    ? readFileSync(sb.env.FAKE_LOG, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];

const runCli = (sb, args, env = {}) =>
  spawnSync(process.execPath, [BIN, ...args], {
    cwd: sb.work,
    env: { ...sb.env, ...env },
    encoding: "utf8",
    timeout: 60_000,
  });

// The stand-in CLIs are POSIX shell scripts; Windows runs the installer tests only.
const posixOnly = process.platform === "win32" ? { skip: "stand-in CLIs are POSIX shell scripts" } : {};

const children = [];
after(() => {
  for (const c of children) c.kill();
});

/** Tiny MCP client over stdio. */
const mcpClient = (sb, env = {}) => {
  const child = spawn(process.execPath, [BIN, "mcp"], { cwd: sb.work, env: { ...sb.env, ...env } });
  children.push(child);
  let buf = "";
  const waiting = new Map();
  const notifications = [];
  child.stdout.on("data", (d) => {
    buf += d;
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && waiting.has(msg.id)) {
        waiting.get(msg.id)(msg);
        waiting.delete(msg.id);
      } else notifications.push(msg);
    }
  });
  let next = 1;
  const request = (method, params) =>
    new Promise((res) => {
      const id = next++;
      waiting.set(id, res);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const notify = (method, params) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  const init = async () => {
    const r = await request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    notify("notifications/initialized");
    return r;
  };
  const call = async (name, args) => (await request("tools/call", { name, arguments: args })).result;
  const close = () => child.stdin.end();
  return { request, notify, init, call, close, notifications, child };
};

const textOf = (result) => result.content.map((c) => c.text).join("\n");

test("handshake: instructions, tools, prompts; advisor is off until set", async () => {
  const sb = sandbox({ MANTRANA_HOST: "codex" });
  const c = mcpClient(sb);
  const init = await c.init();
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.match(init.result.instructions, /before you commit to an approach/);
  const tools = (await c.request("tools/list")).result.tools;
  assert.deepEqual(
    tools.map((t) => t.name),
    ["advisor", "advisor_config"],
  );
  assert.match(tools[0].description, /OFF/);
  const prompts = (await c.request("prompts/list")).result.prompts;
  assert.equal(prompts[0].name, "advisor");
  const got = (await c.request("prompts/get", { name: "advisor", arguments: { model: "opus" } })).result;
  assert.match(got.messages[0].content.text, /action=set and model="opus"/);
  const off = await c.call("advisor", { question: "anything?" });
  assert.match(textOf(off), /advisor is off for Codex/i);
  c.close();
});

test("codex: /advisor set, then the advisor reviews the real session transcript", posixOnly, async () => {
  const sb = sandbox({ MANTRANA_HOST: "codex" });
  const question = "Should I refactor the session store before adding caching?";
  const day = join(sb.home, ".codex", "sessions", "2026", "12", "09");
  mkdirSync(day, { recursive: true });
  const rollout = [
    { type: "session_meta", payload: { id: "t1", cwd: sb.work } },
    {
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "<environment_context>noise</environment_context>" }],
      },
    },
    {
      type: "response_item",
      payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Add caching to the API" }] },
    },
    {
      type: "response_item",
      payload: { type: "function_call", name: "shell", arguments: '{"command":["npm","test"]}', call_id: "c1" },
    },
    {
      type: "response_item",
      payload: { type: "function_call_output", call_id: "c1", output: "MARKER_TOOL_RESULT 2 failing" },
    },
    {
      type: "response_item",
      payload: { type: "function_call", name: "advisor", arguments: JSON.stringify({ question }) },
    },
  ];
  writeFileSync(join(day, "rollout-2026-12-09T10-00-00-t1.jsonl"), rollout.map((r) => JSON.stringify(r)).join("\n"));

  const c = mcpClient(sb);
  await c.init();
  const models = textOf(await c.call("advisor_config", { action: "list_models" }));
  assert.match(models, /1\. gpt-6\.2-sol — GPT-6\.2-Sol/);
  assert.doesNotMatch(models, /gpt-hidden/);
  assert.match(models, /No advisor \(off\)/);
  const set = textOf(await c.call("advisor_config", { action: "set", model: "gpt-6.2-sol", effort: "high" }));
  assert.match(set, /^Advisor set to gpt-6\.2-sol \(effort high\)/);
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(c.notifications.some((n) => n.method === "notifications/tools/list_changed"));
  const tools = (await c.request("tools/list")).result.tools;
  assert.match(tools[0].description, /gpt-6\.2-sol via Codex/);
  assert.match(tools[0].description, /whole conversation/);

  const res = await c.call("advisor", { question, phase: "planning" });
  const t = textOf(res);
  assert.match(t, /^Advisor \(gpt-6\.2-sol via Codex\) reviewed the conversation/);
  assert.match(t, /\[has-transcript=true\]/);
  assert.match(t, /\[saw-marker=true\]/);
  const run = fakeLog(sb).find((l) => l.name === "codex" && l.argv[0] === "exec");
  assert.ok(run.argv.includes("read-only"));
  assert.ok(run.argv.includes('model_reasoning_effort="high"'));
  assert.equal(run.depth, "1");
  assert.doesNotMatch(run.stdin, /environment_context/);
  assert.match(run.stdin, /\[TOOL CALL shell\]/);
  // The advisor runs in mantrana's private folder, never a shared one such as /tmp.
  const runDir = join(sb.env.MANTRANA_HOME, "run");
  assert.equal(run.cwd, runDir);
  assert.equal(statSync(runDir).mode & 0o777, 0o700);
  assert.equal(statSync(sb.env.MANTRANA_HOME).mode & 0o777, 0o700);
  assert.equal(dirname(run.argv[run.argv.indexOf("--output-last-message") + 1]), runDir);
  const lastAdvice = join(sb.home, ".mantrana", "last-advice.md");
  assert.match(readFileSync(lastAdvice, "utf8"), /approach is sound/);
  assert.equal(statSync(lastAdvice).mode & 0o777, 0o600);
  c.close();
});

test("claude: session from CLAUDE_CODE_SESSION_ID, flag fallback, per-session MANTRANA_MODEL", posixOnly, () => {
  const sb = sandbox();
  const slug = resolve(sb.work).replace(/[^a-zA-Z0-9]/g, "-");
  const dir = join(sb.home, ".claude", "projects", slug);
  mkdirSync(dir, { recursive: true });
  const lines = [
    { type: "user", message: { role: "user", content: "Make the build pass" } },
    {
      type: "assistant",
      message: {
        role: "assistant",
        content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "npm run build" } }],
      },
    },
    {
      type: "user",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "t1", content: "MARKER_TOOL_RESULT error TS2304" }],
      },
    },
    { type: "assistant", isSidechain: true, message: { role: "assistant", content: "SIDECHAIN_SHOULD_NOT_APPEAR" } },
  ];
  writeFileSync(join(dir, "sess-1.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n"));
  const r = runCli(sb, ["ask", "Why does the build fail?", "--host", "claude-code"], {
    MANTRANA_MODEL: "opus",
    CLAUDE_CODE_SESSION_ID: "sess-1",
    FAKE_MODE: "reject-flag",
  });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /reviewed the conversation/);
  assert.match(r.stdout, /\[saw-marker=true\]/);
  const calls = fakeLog(sb).filter((l) => l.name === "claude");
  assert.equal(calls.length, 2, "first flag set rejected, second accepted");
  assert.ok(calls[0].argv.includes("--tools"));
  assert.ok(!calls[1].argv.includes("--tools"));
  assert.ok(calls[1].argv.includes("--strict-mcp-config"));
  assert.doesNotMatch(calls[1].stdin, /SIDECHAIN_SHOULD_NOT_APPEAR/);
});

test("antigravity: prompt as argument, brief-only context, cross-CLI spec", posixOnly, async () => {
  const sb = sandbox({ MANTRANA_HOST: "antigravity" });
  const c = mcpClient(sb);
  await c.init();
  const list = textOf(await c.call("advisor_config", { action: "list_models" }));
  assert.match(list, /gemini-4-pro-high — Gemini 4 Pro \(High\)/);
  await c.call("advisor_config", { action: "set", model: "gemini-4-pro-high" });
  const tools = (await c.request("tools/list")).result.tools;
  assert.deepEqual(tools[0].inputSchema.required, ["context"]);
  const r = textOf(
    await c.call("advisor", {
      question: "Is this done?",
      context: "Goal: X. MARKER_TOOL_RESULT tests pass.",
      phase: "completion",
    }),
  );
  assert.match(r, /reviewed your brief/);
  assert.match(r, /\[saw-marker=true\]/);
  const agyCall = fakeLog(sb).find((l) => l.name === "agy" && l.argv[0] === "-p");
  assert.ok(agyCall.argv.includes("plan"));
  assert.match(agyCall.argv[1], /executor_brief/);

  const cross = textOf(await c.call("advisor_config", { action: "set", model: "claude:opus" }));
  assert.match(cross, /Advisor set to claude:opus/);
  const r2 = textOf(await c.call("advisor", { question: "again", context: "brief" }));
  assert.match(r2, /Advisor \(claude:opus via Claude Code\)/);
  c.close();
});

test("opencode: transcript via `opencode export`, reasoning excluded", posixOnly, async () => {
  const sb = sandbox({ MANTRANA_HOST: "opencode" });
  const c = mcpClient(sb);
  await c.init();
  await c.call("advisor_config", { action: "set", model: "anthropic/claude-opus-5-5" });
  const r = textOf(await c.call("advisor", { question: "Why are tests failing?" }));
  assert.match(r, /OpenCode session ses_abc/);
  assert.match(r, /\[saw-marker=true\]/);
  const run = fakeLog(sb).find((l) => l.name === "opencode" && l.argv[0] === "run");
  assert.doesNotMatch(run.stdin, /secret thoughts/);
  assert.ok(run.argv.includes("plan"));
  c.close();
});

test("gemini: trusts mantrana's run folder and reads this project's chat log", posixOnly, async () => {
  const sb = sandbox({ MANTRANA_HOST: "gemini-cli" });
  const gemini = join(sb.home, ".gemini");
  mkdirSync(join(gemini, "tmp", "project", "chats"), { recursive: true });
  writeFileSync(join(gemini, "projects.json"), JSON.stringify({ projects: { [sb.work]: "project" } }));
  const records = [
    { sessionId: "s1", projectHash: "h", kind: "main" },
    { id: "u1", type: "user", content: [{ text: "Fix the login bug" }] },
    {
      id: "g1",
      type: "gemini",
      content: [{ text: "Running the tests" }],
      toolCalls: [{ id: "c1", name: "run_shell_command", args: { command: "npm test" } }],
    },
    {
      $patch: {
        id: "g1",
        toolCalls: [{ id: "c1", result: [{ functionResponse: { response: { output: "MARKER_TOOL_RESULT" } } }] }],
      },
    },
    { id: "u2", type: "user", content: "REWOUND_SECRET" },
    { $rewindTo: "u2" },
  ];
  writeFileSync(
    join(gemini, "tmp", "project", "chats", "session-2026-12-10T10-00-abcd1234.jsonl"),
    records.map((r) => JSON.stringify(r)).join("\n"),
  );
  const c = mcpClient(sb);
  await c.init();
  await c.call("advisor_config", { action: "set", model: "gemini-3.5-pro" });
  const r = textOf(await c.call("advisor", { question: "Is the fix right?", context: "brief" }));
  assert.match(r, /reviewed the conversation/);
  assert.match(r, /Gemini CLI session session-2026-12-10T10-00-abcd1234/);
  assert.match(r, /\[saw-marker=true\]/);
  const run = fakeLog(sb).find((l) => l.name === "gemini" && l.argv.includes("-p"));
  assert.doesNotMatch(run.stdin, /REWOUND_SECRET/);
  c.close();
});

test("qwen: reads this project's chat (active branch only); the instruction isn't swallowed", posixOnly, async () => {
  const sb = sandbox({ MANTRANA_HOST: "qwen-code" });
  const slug = sb.work.replace(/[^a-zA-Z0-9]/g, "-");
  const chats = join(sb.home, ".qwen", "projects", slug, "chats");
  mkdirSync(chats, { recursive: true });
  const rec = (uuid, parentUuid, type, parts, role = "user") => ({
    uuid,
    parentUuid,
    sessionId: "q1",
    cwd: sb.work,
    type,
    message: { role, parts },
  });
  const records = [
    rec("1", null, "user", [{ text: "Fix the login bug" }]),
    rec(
      "2",
      "1",
      "assistant",
      [{ functionCall: { name: "run_shell_command", args: { command: "npm test" } } }],
      "model",
    ),
    rec("3", "2", "tool_result", [
      { functionResponse: { name: "run_shell_command", response: { output: "MARKER_TOOL_RESULT" } } },
    ]),
    rec("4", "3", "user", [{ text: "ABANDONED_BRANCH" }]),
    rec("5", "3", "user", [{ text: "Is the fix right?" }]),
  ];
  writeFileSync(join(chats, "q1.jsonl"), records.map((r) => JSON.stringify(r)).join("\n"));
  const c = mcpClient(sb);
  await c.init();
  await c.call("advisor_config", { action: "set", model: "qwen3-coder-plus" });
  const r = textOf(await c.call("advisor", { question: "Is the fix right?", context: "brief" }));
  assert.match(r, /Qwen Code session q1/);
  assert.match(r, /\[saw-marker=true\]/);
  const run = fakeLog(sb).find((l) => l.name === "qwen");
  assert.doesNotMatch(run.stdin, /ABANDONED_BRANCH/);
  // Qwen's --allowed-mcp-server-names takes a list, so a prompt placed after it would be swallowed.
  const instruction = run.argv.findIndex((a) => a.startsWith("Act as the advisor"));
  assert.ok(instruction >= 0 && instruction < run.argv.indexOf("--allowed-mcp-server-names"));
  c.close();
});

test("statuses: declined, timeout, auth error; nested runs expose no tools", posixOnly, async () => {
  const sb = sandbox({ MANTRANA_HOST: "gemini-cli" });
  runCli(sb, ["set", "gemini-3.5-pro", "--host", "gemini-cli"]);
  const declined = runCli(sb, ["ask", "q", "--host", "gemini-cli"], { FAKE_MODE: "decline" });
  assert.match(declined.stdout, /^Advisor declined to advise on this request: nothing to add/);
  const timeout = runCli(sb, ["ask", "q", "--host", "gemini-cli"], { FAKE_MODE: "sleep", MANTRANA_TIMEOUT_SEC: "2" });
  assert.match(timeout.stdout, /Advisor unavailable \(timeout\)/);
  const auth = runCli(sb, ["ask", "q", "--host", "gemini-cli"], { FAKE_MODE: "auth" });
  assert.match(auth.stdout, /Advisor unavailable \(auth\)/);
  const nested = mcpClient(sb, { MANTRANA_DEPTH: "1" });
  await nested.init();
  assert.deepEqual((await nested.request("tools/list")).result.tools, []);
  nested.close();
});

test("setup writes every agent's config, keeps existing entries, is idempotent, and uninstalls cleanly", () => {
  const sb = sandbox();
  const h = sb.home;
  writeFileSync(join(h, ".claude.json"), JSON.stringify({ numStartups: 5, mcpServers: { other: { command: "x" } } }));
  chmodSync(join(h, ".claude.json"), 0o600);
  const modeOf = (p) => statSync(join(h, p)).mode & 0o777;
  const posix = process.platform !== "win32";
  mkdirSync(join(h, ".codex"), { recursive: true });
  writeFileSync(join(h, ".codex", "config.toml"), 'model = "gpt-6.2-sol"\n\n[mcp_servers.other]\ncommand = "x"\n');
  mkdirSync(join(h, ".config", "opencode"), { recursive: true });
  writeFileSync(
    join(h, ".config", "opencode", "opencode.jsonc"),
    '{\n  // my settings\n  "$schema": "https://opencode.ai/config.json",\n  "theme": "dark",\n}\n',
  );
  const all = "claude-code,codex,antigravity,opencode,gemini-cli,qwen-code,copilot,cursor";

  const first = runCli(sb, ["setup", "--host", all, "--yes"]);
  assert.equal(first.status, 0, first.stdout + first.stderr);

  const claude = JSON.parse(readFileSync(join(h, ".claude.json"), "utf8"));
  assert.equal(claude.numStartups, 5);
  assert.ok(claude.mcpServers.other);
  assert.equal(claude.mcpServers.mantrana.env.MANTRANA_HOST, "claude-code");
  assert.equal(claude.mcpServers.mantrana.timeout, 900000);
  assert.ok(existsSync(join(h, ".claude.json.mantrana.backup")));
  if (posix) assert.equal(modeOf(".claude.json"), 0o600, "setup keeps ~/.claude.json private");

  const toml = readFileSync(join(h, ".codex", "config.toml"), "utf8");
  assert.match(toml, /model = "gpt-6\.2-sol"/);
  assert.match(toml, /\[mcp_servers\.other\]/);
  assert.match(toml, /\[mcp_servers\.mantrana\][\s\S]*tool_timeout_sec = 900/);

  const oc = JSON.parse(readFileSync(join(h, ".config", "opencode", "opencode.jsonc"), "utf8"));
  assert.equal(oc.theme, "dark");
  assert.equal(oc.mcp.mantrana.type, "local");
  assert.equal(oc.mcp.mantrana.environment.MANTRANA_HOST, "opencode");

  const agy = JSON.parse(readFileSync(join(h, ".gemini", "config", "mcp_config.json"), "utf8"));
  assert.equal(agy.mcpServers.mantrana.timeoutSeconds, 900);
  assert.equal(
    JSON.parse(readFileSync(join(h, ".copilot", "mcp-config.json"), "utf8")).mcpServers.mantrana.type,
    "stdio",
  );
  for (const p of [
    ".claude/skills/advisor/SKILL.md",
    ".agents/skills/advisor/SKILL.md",
    ".gemini/config/skills/advisor/SKILL.md",
    ".config/opencode/commands/advisor.md",
    ".gemini/commands/advisor.toml",
    ".qwen/commands/advisor.toml",
    ".cursor/commands/advisor.md",
    ".cursor/mcp.json",
    ".qwen/settings.json",
  ]) {
    assert.ok(existsSync(join(h, p)), `missing ${p}`);
  }

  const second = runCli(sb, ["setup", "--host", all, "--yes"]);
  assert.equal(second.status, 0);
  assert.doesNotMatch(second.stdout, /✓/, "second run changes nothing");

  const removed = runCli(sb, ["uninstall", "--host", all, "--yes"]);
  assert.equal(removed.status, 0, removed.stdout + removed.stderr);
  const claudeAfter = JSON.parse(readFileSync(join(h, ".claude.json"), "utf8"));
  assert.ok(claudeAfter.mcpServers.other);
  assert.equal(claudeAfter.mcpServers.mantrana, undefined);
  if (posix) assert.equal(modeOf(".claude.json"), 0o600, "uninstall keeps ~/.claude.json private");
  const tomlAfter = readFileSync(join(h, ".codex", "config.toml"), "utf8");
  assert.doesNotMatch(tomlAfter, /advisor/);
  assert.match(tomlAfter, /\[mcp_servers\.other\]/);
  assert.ok(!existsSync(join(h, ".claude", "skills", "advisor")));
  assert.ok(!existsSync(join(h, ".agents", "skills", "advisor")));
});

test("setup refuses to overwrite someone else's advisor server unless forced", () => {
  const sb = sandbox();
  mkdirSync(join(sb.home, ".codex"), { recursive: true });
  writeFileSync(join(sb.home, ".codex", "config.toml"), '[mcp_servers.mantrana]\ncommand = "something-else"\n');
  const r = runCli(sb, ["setup", "--host", "codex", "--yes", "--no-skill"]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /different \[mcp_servers\.mantrana\] table/);
  const forced = runCli(sb, ["setup", "--host", "codex", "--yes", "--no-skill", "--force"]);
  assert.equal(forced.status, 0);
  const toml = readFileSync(join(sb.home, ".codex", "config.toml"), "utf8");
  assert.doesNotMatch(toml, /something-else/);
  assert.equal(toml.match(/\[mcp_servers\.mantrana\]/g).length, 1);
});
