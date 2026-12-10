import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  readTranscript,
  renderTranscript,
} from "../src/transcripts/index.js";
import { parseJsonc, truncateMiddle } from "../src/util.js";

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

test("codex reader: never falls back to another project's newest session", async () => {
  const root = mkdtempSync(join(tmpdir(), "mantrana-codex-"));
  try {
    const env = { CODEX_HOME: join(root, ".codex") };
    const day = join(env.CODEX_HOME, "sessions", "2026", "12", "10");
    mkdirSync(day, { recursive: true });
    const here = join(root, "work", "here");
    const elsewhere = join(root, "work", "elsewhere");
    const rollout = (cwd, text) =>
      [
        { type: "session_meta", payload: { id: "x", cwd } },
        { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } },
      ]
        .map((r) => JSON.stringify(r))
        .join("\n");
    writeFileSync(
      join(day, "rollout-2026-12-10T10-00-00-other.jsonl"),
      rollout(elsewhere, "OTHER_PROJECT secret plan"),
    );
    const ask = (question) => readTranscript("codex", { cwd: here, question, env });

    assert.equal(await ask("Is the cache layer design sound?"), null, "another project's session was used");
    // A session holding this very question is the caller's, whatever folder it records.
    const asked = await ask("OTHER_PROJECT secret plan");
    assert.match(asked.events[0].text, /OTHER_PROJECT/);
    // This folder's own session is used.
    writeFileSync(join(day, "rollout-2026-12-10T11-00-00-mine.jsonl"), rollout(here, "MY_PROJECT question"));
    assert.match((await ask("Is the cache layer design sound?")).events[0].text, /MY_PROJECT/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
