import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ADAPTER_IDS, parseCopilotConfigModels, parseModelLines } from "../src/adapters/index.js";
import { parseModelSpec } from "../src/config.js";
import { detectHost, normalizeHost } from "../src/hosts.js";
import { codexBlock, stripCodexBlock } from "../src/install/index.js";
import { buildAdvisorPrompt } from "../src/prompt.js";
import {
  flattenGeneric,
  parseClaudeRecords,
  parseCodexRecords,
  parseGeminiRecords,
  parseQwenRecords,
  readTranscript,
  renderTranscript,
} from "../src/transcripts/index.js";
import { parseJsonc, truncateMiddle, writeFileAtomic } from "../src/util.js";

test("parseModelSpec: bare models use the agent's CLI; a known CLI prefix switches CLI", () => {
  assert.deepEqual(parseModelSpec("opus", "claude", ADAPTER_IDS), { cli: "claude", model: "opus", explicitCli: false });
  assert.deepEqual(parseModelSpec("codex:gpt-6.2-sol", "agy", ADAPTER_IDS), {
    cli: "codex",
    model: "gpt-6.2-sol",
    explicitCli: true,
  });
  assert.equal(parseModelSpec("claude-code:opus", null, ADAPTER_IDS).cli, "claude");
  assert.equal(parseModelSpec("antigravity:gemini-4-pro", null, ADAPTER_IDS).cli, "agy");
  // OpenCode ids may contain a colon; an unknown prefix is part of the model id.
  assert.deepEqual(parseModelSpec("amazon-bedrock/nova-pro:0", "opencode", ADAPTER_IDS), {
    cli: "opencode",
    model: "amazon-bedrock/nova-pro:0",
    explicitCli: false,
  });
  assert.equal(parseModelSpec("  ", "claude", ADAPTER_IDS), null);
});

test("parseModelLines: reads `models` output in common shapes", () => {
  const ids = parseModelLines(
    [
      "Available models:",
      "",
      "  gemini-4-pro-high    Gemini 4 Pro (High)",
      "* auto - Auto",
      "1. claude-opus-5-5 (Claude Opus 5.5)",
      "anthropic/claude-sonnet-5-5",
      "MODEL   NAME",
      "─────────────",
    ].join("\n"),
  );
  assert.deepEqual(
    ids.map((m) => m.id),
    ["gemini-4-pro-high", "auto", "claude-opus-5-5", "anthropic/claude-sonnet-5-5"],
  );
  assert.equal(ids[0].label, "Gemini 4 Pro (High)");
  assert.equal(ids[2].label, "Claude Opus 5.5");
});

test("parseCopilotConfigModels: reads the `model` list from `copilot help config`", () => {
  const text =
    '  `theme`: x\n  `model`: AI model to use\n    - "claude-sonnet-5.5"\n    - "gpt-6.2-sol"\n\n  `other`: y\n';
  assert.deepEqual(
    parseCopilotConfigModels(text).map((m) => m.id),
    ["claude-sonnet-5.5", "gpt-6.2-sol"],
  );
});

test("codex config: managed block is replaceable; a foreign table is protected", () => {
  const block = codexBlock({ command: "node", args: ["/x/cli/mantrana.js", "mcp"] }, { MANTRANA_HOST: "codex" });
  assert.match(block, /^# >>> mantrana \(managed\) >>>/);
  assert.match(block, /args = \["\/x\/cli\/mantrana.js", "mcp"\]/);
  const withOurs = `model = "x"\n\n${block}\n`;
  assert.equal(stripCodexBlock(withOurs, false).text, 'model = "x"');
  const foreign =
    'model = "x"\n[mcp_servers.mantrana]\ncommand = "other"\n[mcp_servers.mantrana.env]\nA = "1"\n[profiles.fast]\nmodel = "y"\n';
  assert.equal(stripCodexBlock(foreign, false).foreign, true);
  const forced = stripCodexBlock(foreign, true).text;
  assert.doesNotMatch(forced, /mantrana/);
  assert.match(forced, /\[profiles\.fast\]/);
});

test("parseClaudeRecords: keeps text, tool calls and results; drops sidechains and meta", () => {
  const events = parseClaudeRecords([
    { type: "summary", summary: "Earlier: set up the repo" },
    { type: "user", message: { content: "Fix the bug" } },
    { type: "user", isMeta: true, message: { content: "caveat" } },
    {
      type: "assistant",
      message: {
        content: [
          { type: "thinking", thinking: "hidden" },
          { type: "text", text: "Running tests" },
          { type: "tool_use", name: "Bash", input: { command: "npm test" } },
        ],
      },
    },
    {
      type: "user",
      message: { content: [{ type: "tool_result", is_error: true, content: [{ type: "text", text: "1 failing" }] }] },
    },
    { type: "assistant", isSidechain: true, message: { content: "subagent chatter" } },
  ]);
  assert.deepEqual(
    events.map((e) => e.role),
    ["summary", "user", "assistant", "tool_call", "tool_result"],
  );
  assert.equal(events[3].name, "Bash");
  assert.equal(events[4].text, "1 failing");
  assert.equal(events[4].name, "error");
});

test("parseCodexRecords: skips environment boilerplate and keeps calls with outputs", () => {
  const events = parseCodexRecords([
    {
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "<environment_context>x</environment_context>" }],
      },
    },
    {
      type: "response_item",
      payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Add caching" }] },
    },
    { type: "response_item", payload: { type: "reasoning", summary: [] } },
    { type: "response_item", payload: { type: "function_call", name: "shell", arguments: "{}" } },
    { type: "response_item", payload: { type: "function_call_output", output: "ok" } },
    { type: "compacted", payload: { message: "summary of earlier work" } },
  ]);
  assert.deepEqual(
    events.map((e) => e.role),
    ["user", "tool_call", "tool_result", "summary"],
  );
});

test("flattenGeneric: OpenCode parts, Copilot events and Gemini sessions", () => {
  const opencode = flattenGeneric([
    { info: { role: "user" }, parts: [{ type: "text", text: "Fix login" }] },
    {
      info: { role: "assistant" },
      parts: [
        { type: "reasoning", text: "secret" },
        { type: "tool", tool: "bash", state: { input: { command: "ls" }, output: "a.txt" } },
      ],
    },
  ]);
  assert.deepEqual(
    opencode.map((e) => e.role),
    ["user", "tool_call", "tool_result"],
  );
  const copilot = flattenGeneric([
    { type: "session.start", data: { version: 1 } },
    { type: "user.message", data: { content: "hi" } },
    { type: "tool.execution_start", data: { toolName: "view", arguments: { path: "a" } } },
    { type: "tool.execution_complete", data: { result: { content: "file body" } } },
    { type: "assistant.message", data: { content: "done" } },
  ]);
  assert.deepEqual(
    copilot.map((e) => e.role),
    ["user", "tool_call", "tool_result", "assistant"],
  );
  const gemini = flattenGeneric([
    { type: "user", content: "q" },
    { type: "gemini", content: "a", toolCalls: [{ name: "read_file", args: { p: 1 }, result: "body" }] },
    { type: "info", content: "noise" },
  ]);
  assert.deepEqual(
    gemini.map((e) => e.role),
    ["user", "assistant", "tool_call", "tool_result"],
  );
});

test("renderTranscript: keeps the opening request and the latest events within budget", () => {
  const events = [{ role: "user", text: "THE TASK" }];
  for (let i = 0; i < 200; i++) events.push({ role: "tool_result", text: `result ${i} ${"x".repeat(500)}` });
  const { text, omitted, total } = renderTranscript(events, 20_000);
  assert.ok(text.length <= 20_000);
  assert.match(text, /THE TASK/);
  assert.match(text, /result 199/);
  assert.ok(omitted > 0);
  assert.equal(total, 201);
  assert.match(text, /earlier events omitted/);
});

test("buildAdvisorPrompt: says when only a brief is available", () => {
  const p = buildAdvisorPrompt({ question: "Done?", context: "brief", phase: "completion", host: "Cursor" });
  assert.match(p, /could not be read automatically from Cursor/);
  assert.match(p, /<executor_brief>\nbrief/);
  assert.match(p, /about to declare the task complete\. Done\?/);
});

test("hosts: aliases and environment detection", () => {
  assert.equal(normalizeHost("agy"), "antigravity");
  assert.equal(normalizeHost("Claude"), "claude-code");
  assert.equal(normalizeHost("nope"), null);
  assert.equal(detectHost({ MANTRANA_HOST: "opencode" }), "opencode");
  assert.equal(detectHost({ CLAUDECODE: "1" }), "claude-code");
  assert.equal(detectHost({ CODEX_THREAD_ID: "t" }), "codex");
  assert.equal(detectHost({}), "generic");
});

test("util: JSONC with comments and trailing commas; middle truncation", () => {
  assert.deepEqual(parseJsonc('{\n // c\n "a": "http://x", /* b */ "b": [1,2,],\n}'), { a: "http://x", b: [1, 2] });
  const t = truncateMiddle("a".repeat(100), 40);
  assert.match(t, /60 characters omitted/);
});

test(
  "writeFileAtomic: keeps an existing file's mode, writes through symlinks, makes new files private",
  process.platform === "win32" ? { skip: "POSIX file modes" } : {},
  () => {
    const dir = mkdtempSync(join(tmpdir(), "mantrana-write-"));
    try {
      const file = join(dir, "config.json");
      writeFileSync(file, "{}");
      chmodSync(file, 0o600);
      writeFileAtomic(file, '{"a":1}');
      assert.equal(readFileSync(file, "utf8"), '{"a":1}');
      assert.equal(statSync(file).mode & 0o777, 0o600);

      const real = join(dir, "dotfiles-config.json");
      writeFileSync(real, "{}");
      chmodSync(real, 0o640);
      const link = join(dir, "link.json");
      symlinkSync(real, link);
      writeFileAtomic(link, "updated");
      assert.ok(lstatSync(link).isSymbolicLink(), "the symlink stays a symlink");
      assert.equal(readFileSync(real, "utf8"), "updated");
      assert.equal(statSync(real).mode & 0o777, 0o640);

      const fresh = join(dir, "new", "fresh.json");
      writeFileAtomic(fresh, "{}");
      assert.equal(statSync(fresh).mode & 0o777, 0o600);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("parseGeminiRecords: replays Gemini CLI's session log (patches, rewinds, boilerplate)", () => {
  const events = parseGeminiRecords([
    { sessionId: "s1", projectHash: "h", startTime: "t", lastUpdated: "t", kind: "main" },
    { id: "u0", type: "user", content: [{ text: "<session_context>\nThis is the Gemini CLI." }] },
    { $set: { lastUpdated: "t" } },
    { id: "u1", type: "user", content: [{ text: "Fix the failing test" }] },
    {
      id: "g1",
      type: "gemini",
      content: [{ text: "private reasoning", thought: true }, { text: "Running the tests" }],
      toolCalls: [{ id: "c1", name: "run_shell_command", args: { command: "npm test" }, status: "executing" }],
    },
    {
      $patch: {
        id: "g1",
        toolCalls: [{ id: "c1", result: [{ functionResponse: { id: "c1", response: { output: "3 failing" } } }] }],
      },
    },
    { id: "u2", type: "user", content: "a message the user rewound" },
    { id: "g2", type: "gemini", content: "an answer to it" },
    { $rewindTo: "u2" },
    { id: "i1", type: "info", content: "noise" },
    { id: "u3", type: "user", content: [{ text: "Now fix it" }] },
    { $patch: { updates: [{ id: "u3", content: "Now fix it properly" }] } },
    { id: "x1", type: "user", content: "removed later" },
    { $patch: { removeIds: ["x1"] } },
  ]);
  assert.deepEqual(events, [
    { role: "user", text: "Fix the failing test" },
    { role: "assistant", text: "Running the tests" },
    { role: "tool_call", name: "run_shell_command", text: '{"command":"npm test"}' },
    { role: "tool_result", name: undefined, text: "3 failing" },
    { role: "user", text: "Now fix it properly" },
  ]);
});

test("gemini reader: finds this project's chats through projects.json, never another project's", async () => {
  const root = mkdtempSync(join(tmpdir(), "mantrana-gemini-"));
  const env = { GEMINI_CLI_HOME: root };
  const gemini = join(root, ".gemini");
  const chat = (dir, name, text) => {
    mkdirSync(join(gemini, "tmp", dir, "chats"), { recursive: true });
    const lines = [
      { sessionId: name, projectHash: "h" },
      { id: "u1", type: "user", content: [{ text }] },
    ];
    const path = join(gemini, "tmp", dir, "chats", name);
    writeFileSync(path, lines.map((l) => JSON.stringify(l)).join("\n"));
    return path;
  };
  try {
    const here = join(root, "work", "app");
    const other = join(root, "work", "other");
    mkdirSync(gemini, { recursive: true });
    writeFileSync(join(gemini, "projects.json"), JSON.stringify({ projects: { [here]: "app", [other]: "other" } }));
    const mine = chat("app", "session-2026-12-10T10-00-aaaa.jsonl", "THIS_PROJECT is this plan sound?");
    chat("other", "session-2026-12-10T11-00-bbbb.jsonl", "OTHER_PROJECT is this plan sound?");
    const old = (Date.now() - 60_000) / 1000;
    utimesSync(mine, old, old);

    const found = await readTranscript("gemini", { cwd: here, question: "is this plan sound?", env });
    assert.match(found.events[0].text, /THIS_PROJECT/);
    assert.match(found.source, /^Gemini CLI session session-2026-12-10T10-00-aaaa/);
    assert.equal(await readTranscript("gemini", { cwd: join(root, "work", "unknown"), env }), null);

    // Without the registry, the .project_root marker identifies the folder.
    writeFileSync(join(gemini, "projects.json"), "{}");
    writeFileSync(join(gemini, "tmp", "app", ".project_root"), here);
    assert.match((await readTranscript("gemini", { cwd: here, env })).events[0].text, /THIS_PROJECT/);

    // Older releases: tmp/<sha256 of the folder>/chats/session-*.json holding { messages }.
    const legacyCwd = join(root, "work", "legacy");
    const hash = createHash("sha256").update(legacyCwd).digest("hex");
    mkdirSync(join(gemini, "tmp", hash, "chats"), { recursive: true });
    writeFileSync(
      join(gemini, "tmp", hash, "chats", "session-1.json"),
      JSON.stringify({ messages: [{ id: "1", type: "user", content: "LEGACY question" }] }),
    );
    assert.match((await readTranscript("gemini", { cwd: legacyCwd, env })).events[0].text, /LEGACY/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parseQwenRecords: follows the active branch, applies compression and /clear, skips thoughts", () => {
  const rec = (uuid, parentUuid, type, extra) => ({ uuid, parentUuid, sessionId: "s", cwd: "/p", type, ...extra });
  const user = (text) => ({ message: { role: "user", parts: [{ text }] } });
  const events = parseQwenRecords([
    rec("1", null, "user", user("OLD before clear")),
    rec("2", "1", "system", { subtype: "session_clear" }),
    rec("3", "2", "user", user("Fix the login bug")),
    rec("4", "3", "system", {
      subtype: "permission_context_snapshot",
      message: { role: "user", parts: [{ text: "<system-reminder>plan mode</system-reminder>" }] },
    }),
    rec("5", "4", "assistant", {
      message: {
        role: "model",
        parts: [
          { text: "private", thought: true },
          { text: "Running tests" },
          { functionCall: { id: "c1", name: "run_shell_command", args: { command: "npm test" } } },
        ],
      },
    }),
    rec("6", "5", "tool_result", {
      message: {
        role: "user",
        parts: [{ functionResponse: { id: "c1", name: "run_shell_command", response: { output: "3 failing" } } }],
      },
    }),
    rec("7", "6", "user", user("ABANDONED branch")),
    rec("8", "6", "user", user("Now fix it")),
  ]);
  assert.deepEqual(events, [
    { role: "user", text: "Fix the login bug" },
    { role: "assistant", text: "Running tests" },
    { role: "tool_call", name: "run_shell_command", text: '{"command":"npm test"}' },
    { role: "tool_result", name: "run_shell_command", text: "3 failing" },
    { role: "user", text: "Now fix it" },
  ]);

  const compressed = parseQwenRecords([
    rec("1", null, "user", user("long ago")),
    rec("2", "1", "system", {
      subtype: "chat_compression",
      systemPayload: {
        summaryPrefixLength: 1,
        compressedHistory: [
          { role: "user", parts: [{ text: "<state_snapshot>goal: fix login</state_snapshot>" }] },
          { role: "model", parts: [{ text: "kept answer" }] },
        ],
      },
    }),
    rec("3", "2", "user", user("next")),
  ]);
  assert.deepEqual(
    compressed.map((e) => [e.role, e.text]),
    [
      ["summary", "<state_snapshot>goal: fix login</state_snapshot>"],
      ["assistant", "kept answer"],
      ["user", "next"],
    ],
  );
});
