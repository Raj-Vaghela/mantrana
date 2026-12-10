import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { home, IS_WINDOWS, mtimeMs, readJson, readTail, runProcess, truncateMiddle, which } from "../util.js";

/**
 * Transcript readers give the advisor what Claude Code's server-side advisor
 * gets: the whole conversation, including every tool call and result. Each
 * reader returns { events, source, path } where an event is
 * { role: user|assistant|tool_call|tool_result|summary, name?, text }.
 *
 * MCP servers are not told which conversation called them, so readers pick
 * the session that (a) the host names in its environment, or (b) already
 * contains the in-flight advisor call's question, or (c) was written last in
 * this project.
 */

const RECENT_MS = 12 * 60 * 60 * 1000;

const listFiles = (dir, test, depth = 0, out = []) => {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory() && depth > 0) listFiles(p, test, depth - 1, out);
    else if (e.isFile() && test(e.name)) out.push(p);
  }
  return out;
};

const needlesFor = (question) => {
  const q = String(question || "").trim();
  if (q.length < 12) return [];
  const slice = q.slice(0, 80);
  return [slice, JSON.stringify(slice).slice(1, -1)];
};

/** Most recent candidate that contains the question; else the preferred one; else newest. */
const pickSession = (candidates, { question, preferred } = {}) => {
  const now = Date.now();
  const recent = candidates
    .map((path) => ({ path, mtime: mtimeMs(path) }))
    .filter((c) => c.mtime && now - c.mtime < RECENT_MS)
    .sort((a, b) => b.mtime - a.mtime);
  const needles = needlesFor(question);
  if (needles.length) {
    for (const c of recent.slice(0, 15)) {
      const tail = readTail(c.path, 512 * 1024);
      if (needles.some((n) => tail.includes(n))) return c.path;
    }
  }
  if (preferred && existsSync(preferred)) return preferred;
  return recent[0]?.path ?? null;
};

const asText = (value, depth = 0) => {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (depth > 5) return "";
  if (Array.isArray(value))
    return value
      .map((v) => asText(v, depth + 1))
      .filter(Boolean)
      .join("\n");
  if (typeof value === "object") {
    if (value.type === "image" || value.type === "input_image") return "[image]";
    for (const key of ["text", "content", "output", "result", "message", "value"]) {
      if (key in value) {
        const t = asText(value[key], depth + 1);
        if (t) return t;
      }
    }
    try {
      return JSON.stringify(value);
    } catch {
      return "";
    }
  }
  return "";
};

const readJsonl = (path) => {
  const out = [];
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return out;
  }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* partial last line while the host is still writing */
    }
  }
  return out;
};

/* ------------------------------------------------------------ Claude Code */
const claudeSlug = (dir) => resolve(dir).replace(/[^a-zA-Z0-9]/g, "-");

export const parseClaudeRecords = (records) => {
  const events = [];
  for (const r of records) {
    if (!r || r.isSidechain) continue;
    if (r.type === "summary" && r.summary) {
      events.push({ role: "summary", text: r.summary });
      continue;
    }
    if (r.isCompactSummary && r.message) {
      events.push({ role: "summary", text: asText(r.message.content) });
      continue;
    }
    if (r.type !== "user" && r.type !== "assistant") continue;
    if (r.isMeta) continue;
    const content = r.message?.content;
    if (typeof content === "string") {
      if (/^<(command-name|local-command-stdout|command-message)>/.test(content.trim())) {
        events.push({ role: "user", text: content.replace(/<[^>]+>/g, " ").trim() });
      } else events.push({ role: r.type, text: content });
      continue;
    }
    for (const block of Array.isArray(content) ? content : []) {
      if (block.type === "text" && block.text) events.push({ role: r.type, text: block.text });
      else if (block.type === "tool_use")
        events.push({ role: "tool_call", name: block.name, text: JSON.stringify(block.input ?? {}) });
      else if (block.type === "tool_result")
        events.push({
          role: "tool_result",
          name: block.is_error ? "error" : undefined,
          text: asText(block.content),
        });
    }
  }
  return events;
};

const readClaude = ({ cwd, question, env }) => {
  const root = join(env.CLAUDE_CONFIG_DIR || join(home(), ".claude"), "projects");
  if (!existsSync(root)) return null;
  const projectDir = env.CLAUDE_PROJECT_DIR || cwd;
  const candidates = listFiles(join(root, claudeSlug(projectDir)), (n) => n.endsWith(".jsonl"));
  let preferred = null;
  const sessionId = env.CLAUDE_CODE_SESSION_ID || env.CLAUDE_SESSION_ID;
  if (sessionId) {
    let dirs = [];
    try {
      dirs = readdirSync(root);
    } catch {
      dirs = [];
    }
    for (const dir of dirs) {
      const p = join(root, dir, `${sessionId}.jsonl`);
      if (existsSync(p)) {
        preferred = p;
        if (!candidates.includes(p)) candidates.push(p);
        break;
      }
    }
  }
  const path = pickSession(candidates, { question, preferred });
  if (!path) return null;
  return {
    events: parseClaudeRecords(readJsonl(path)),
    source: `Claude Code session ${path
      .split(/[\\/]/)
      .pop()
      .replace(/\.jsonl$/, "")}`,
    path,
  };
};

/* ------------------------------------------------------------------ Codex */
const isCodexBoilerplate = (text) =>
  /^\s*<(environment_context|user_instructions|permissions instructions|collaboration_mode|skill|turn_aborted)/i.test(
    text,
  ) || /^\s*# AGENTS\.md instructions/i.test(text);

export const parseCodexRecords = (records) => {
  const events = [];
  for (const r of records) {
    const p = r?.payload;
    if (!p) continue;
    if (r.type === "compacted" && p.message) {
      events.push({ role: "summary", text: asText(p.message) });
      continue;
    }
    if (r.type !== "response_item") continue;
    switch (p.type) {
      case "message": {
        if (p.role !== "user" && p.role !== "assistant") break;
        const text = asText(p.content);
        if (!text || (p.role === "user" && isCodexBoilerplate(text))) break;
        events.push({ role: p.role, text });
        break;
      }
      case "function_call":
        events.push({ role: "tool_call", name: p.name, text: String(p.arguments ?? "") });
        break;
      case "custom_tool_call":
        events.push({ role: "tool_call", name: p.name, text: asText(p.input) });
        break;
      case "local_shell_call":
        events.push({ role: "tool_call", name: "shell", text: JSON.stringify(p.action ?? {}) });
        break;
      case "function_call_output":
      case "custom_tool_call_output":
        events.push({ role: "tool_result", text: asText(p.output) });
        break;
      case "web_search_call":
        events.push({ role: "tool_call", name: "web_search", text: JSON.stringify(p.action ?? {}) });
        break;
      default:
        break;
    }
  }
  return events;
};

const codexSessionCwd = (path) => {
  const head = readFileSync(path, "utf8")
    .slice(0, 64 * 1024)
    .split("\n")[0];
  try {
    const first = JSON.parse(head);
    return first?.payload?.cwd ?? null;
  } catch {
    return null;
  }
};

const readCodex = ({ cwd, question, env }) => {
  const root = join(env.CODEX_HOME || join(home(), ".codex"), "sessions");
  if (!existsSync(root)) return null;
  const all = listFiles(root, (n) => n.startsWith("rollout-") && n.endsWith(".jsonl"), 3);
  const threadId = env.CODEX_THREAD_ID || env.CODEX_SESSION_ID;
  const preferred = threadId ? all.find((p) => p.includes(threadId)) : null;
  const now = Date.now();
  const recent = all.filter((p) => now - mtimeMs(p) < RECENT_MS);
  const here = recent.filter((p) => {
    try {
      return resolve(codexSessionCwd(p) || "") === resolve(cwd);
    } catch {
      return false;
    }
  });
  const path = pickSession(here.length ? here : recent, { question, preferred });
  if (!path) return null;
  return {
    events: parseCodexRecords(readJsonl(path)),
    source: `Codex session ${path
      .split(/[\\/]/)
      .pop()
      .replace(/^rollout-|\.jsonl$/g, "")}`,
    path,
  };
};

/* ------------------------------------------------- generic (other agents) */
const ROLE_KEYS = ["role", "type", "kind", "event"];

/** Best-effort flattening for hosts whose format is not modelled exactly. */
export const flattenGeneric = (records) => {
  const events = [];
  for (const r of records) {
    if (!r || typeof r !== "object") continue;
    const info = r.info && typeof r.info === "object" ? r.info : {};
    const data = r.data && typeof r.data === "object" ? r.data : {};
    const roleRaw = String(
      info.role || r.role || data.role || ROLE_KEYS.map((k) => r[k]).find((v) => typeof v === "string") || "event",
    );
    const role = /user|human|input/i.test(roleRaw)
      ? "user"
      : /assistant|model|gemini|agent|response|ai\b/i.test(roleRaw)
        ? "assistant"
        : /tool.*(result|output|complete|end)|function_response/i.test(roleRaw)
          ? "tool_result"
          : /tool|function_call/i.test(roleRaw)
            ? "tool_call"
            : null;
    if (Array.isArray(r.parts)) {
      for (const part of r.parts) {
        if (part.type === "text" && part.text && !part.synthetic)
          events.push({ role: role ?? "assistant", text: part.text });
        else if (part.type === "tool") {
          events.push({ role: "tool_call", name: part.tool, text: JSON.stringify(part.state?.input ?? {}) });
          if (part.state?.output || part.state?.error)
            events.push({ role: "tool_result", text: asText(part.state.output ?? part.state.error) });
        } else if (part.functionCall) {
          events.push({
            role: "tool_call",
            name: part.functionCall.name,
            text: JSON.stringify(part.functionCall.args ?? {}),
          });
        } else if (part.functionResponse) {
          events.push({ role: "tool_result", text: asText(part.functionResponse.response) });
        } else if (part.text && part.type !== "reasoning" && !part.thought) {
          events.push({ role: role ?? "assistant", text: part.text });
        }
      }
      continue;
    }
    if (!role) continue;
    const callish =
      role === "tool_call" ? (data.arguments ?? data.args ?? data.input ?? r.arguments ?? r.args) : undefined;
    const resultish = role === "tool_result" ? (data.result ?? data.output ?? r.result ?? r.output) : undefined;
    const text = asText(
      r.content ?? r.text ?? r.message ?? data.content ?? data.text ?? data.message ?? callish ?? resultish,
    );
    if (text && text !== "{}") events.push({ role, name: r.name || data.toolName || data.name, text });
    for (const call of Array.isArray(r.toolCalls) ? r.toolCalls : []) {
      events.push({ role: "tool_call", name: call.name, text: JSON.stringify(call.args ?? {}) });
      if (call.result) events.push({ role: "tool_result", text: asText(call.result) });
    }
  }
  return events;
};

const loadRecords = (path) => {
  if (path.endsWith(".jsonl")) return readJsonl(path);
  try {
    const json = JSON.parse(readFileSync(path, "utf8"));
    if (Array.isArray(json)) return json;
    for (const key of ["messages", "history", "items", "events", "turns"]) {
      if (Array.isArray(json?.[key])) return json[key];
    }
    return [json];
  } catch {
    return [];
  }
};

/* ------------------------------------------------------------- Gemini CLI */
// Gemini CLI keeps each project's chats in ~/.gemini/tmp/<id>/chats/session-*.jsonl, where
// ~/.gemini/projects.json maps the project folder to its id. Older releases used a sha256 of the
// folder as the id and wrote one JSON file per session; both are read.

const GEMINI_BOILERPLATE = /^\s*<(session_context|hook_context)>/;

const geminiText = (content) => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return asText(content);
  return content
    .filter((p) => typeof p?.text === "string" && !p.thought)
    .map((p) => p.text)
    .join("\n");
};

const geminiToolResult = (call) => {
  const parts = Array.isArray(call.result) ? call.result : call.result == null ? [] : [call.result];
  const texts = parts.map((p) => asText(p?.functionResponse ? p.functionResponse.response : p)).filter(Boolean);
  if (texts.length) return texts.join("\n");
  return typeof call.resultDisplay === "string" ? call.resultDisplay : "";
};

/**
 * Replay a Gemini CLI session log the way Gemini loads it: message records keyed by id,
 * `$patch` edits (content, tool results, removals, reordering) and `$rewindTo`, which drops
 * the named message and everything after it. `$set` and the header carry no messages.
 */
export const parseGeminiRecords = (records) => {
  const messages = new Map();
  const patch = (p) => {
    const m = messages.get(p.id);
    if (!m) return;
    if (p.content !== undefined) m.content = p.content;
    if (Array.isArray(p.toolCalls) && Array.isArray(m.toolCalls)) {
      for (const tp of p.toolCalls) {
        const call = m.toolCalls.find((c) => c.id === tp?.id);
        if (call && "result" in tp) call.result = tp.result;
      }
    }
  };
  records.forEach((r, i) => {
    if (!r || typeof r !== "object") return;
    if (typeof r.$rewindTo === "string") {
      const ids = [...messages.keys()];
      const at = ids.indexOf(r.$rewindTo);
      for (const id of at >= 0 ? ids.slice(at) : ids) messages.delete(id);
      return;
    }
    if (r.$patch && typeof r.$patch === "object") {
      const p = r.$patch;
      if (typeof p.id === "string") patch(p);
      for (const u of Array.isArray(p.updates) ? p.updates : []) if (typeof u?.id === "string") patch(u);
      for (const id of Array.isArray(p.removeIds) ? p.removeIds : []) messages.delete(id);
      if (Array.isArray(p.orderIds)) {
        const ordered = p.orderIds.filter((id) => messages.has(id));
        const entries = [...messages].filter(([id]) => !ordered.includes(id));
        for (const id of ordered) entries.push([id, messages.get(id)]);
        messages.clear();
        for (const [id, m] of entries) messages.set(id, m);
      }
      return;
    }
    if ("$set" in r || typeof r.type !== "string") return;
    const id = typeof r.id === "string" ? r.id : `#${i}`;
    messages.set(id, { ...r, toolCalls: Array.isArray(r.toolCalls) ? r.toolCalls.map((c) => ({ ...c })) : undefined });
  });

  const events = [];
  for (const m of messages.values()) {
    const text = geminiText(m.content);
    if (m.type === "user") {
      if (text.trim() && !GEMINI_BOILERPLATE.test(text)) events.push({ role: "user", text });
    } else if (m.type === "gemini") {
      if (text.trim()) events.push({ role: "assistant", text });
      for (const call of m.toolCalls ?? []) {
        events.push({ role: "tool_call", name: call.name, text: JSON.stringify(call.args ?? {}) });
        const result = geminiToolResult(call);
        if (result)
          events.push({ role: "tool_result", name: call.status === "error" ? "error" : undefined, text: result });
      }
    }
  }
  return events;
};

const samePath = (a, b) =>
  IS_WINDOWS ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);

/** The folder where Gemini CLI keeps this project's chats, or null if it has none. */
export const geminiProjectDir = (root, cwd) => {
  const tmp = join(root, "tmp");
  const registry = readJson(join(root, "projects.json"), {})?.projects ?? {};
  for (const [path, id] of Object.entries(registry)) {
    if (typeof id === "string" && samePath(path, cwd)) return join(tmp, id);
  }
  // Each project folder also names its owner in a .project_root marker.
  let names = [];
  try {
    names = readdirSync(tmp);
  } catch {
    names = [];
  }
  for (const name of names) {
    try {
      if (samePath(readFileSync(join(tmp, name, ".project_root"), "utf8").trim(), cwd)) return join(tmp, name);
    } catch {
      /* not a project folder */
    }
  }
  const legacy = join(tmp, createHash("sha256").update(resolve(cwd)).digest("hex"));
  return existsSync(legacy) ? legacy : null;
};

/** Only this project's chats: another project's session is never sent to the advisor. */
const readGemini = ({ cwd, question, env }) => {
  const dir = geminiProjectDir(join(env.GEMINI_CLI_HOME || home(), ".gemini"), cwd);
  if (!dir) return null;
  const candidates = listFiles(join(dir, "chats"), (n) => /^session-.*\.jsonl?$/.test(n));
  const path = pickSession(candidates, { question });
  if (!path) return null;
  return {
    events: parseGeminiRecords(loadRecords(path)),
    source: `Gemini CLI session ${path.split(/[\\/]/).pop()}`,
    path,
  };
};

const readCopilot = ({ question, env }) => {
  const root = join(env.COPILOT_HOME || join(home(), ".copilot"), "session-state");
  if (!existsSync(root)) return null;
  const all = listFiles(root, (n) => n.endsWith(".jsonl"), 2);
  const path = pickSession(all, { question });
  if (!path) return null;
  return {
    events: flattenGeneric(readJsonl(path)),
    source: `Copilot session ${path.split(/[\\/]/).slice(-2).join("/")}`,
    path,
  };
};

/* -------------------------------------------------------------- Qwen Code */
// Qwen Code keeps chats in ~/.qwen/projects/<folder, non-alphanumerics as "-">/chats/<id>.jsonl.
// Records form a tree through parentUuid (a rewind starts a new branch) and the active branch
// ends at the last record. Content is in message.parts, as in the Gemini API.

const contentEvents = (role, parts) => {
  const events = [];
  for (const part of Array.isArray(parts) ? parts : []) {
    if (part?.functionCall) {
      events.push({
        role: "tool_call",
        name: part.functionCall.name,
        text: JSON.stringify(part.functionCall.args ?? {}),
      });
    } else if (part?.functionResponse) {
      events.push({
        role: "tool_result",
        name: part.functionResponse.name,
        text: asText(part.functionResponse.response),
      });
    } else if (typeof part?.text === "string" && part.text.trim() && !part.thought) {
      if (role === "user" && /^\s*<system-reminder>/.test(part.text)) continue;
      events.push({ role, text: part.text });
    }
  }
  return events;
};

const qwenRole = (content) => (content?.role === "model" ? "assistant" : "user");

export const parseQwenRecords = (records) => {
  const all = records.filter((r) => r && typeof r === "object" && typeof r.type === "string");
  let chain = all;
  const last = all.at(-1);
  if (last?.uuid && all.some((r) => r.parentUuid)) {
    const byId = new Map(all.filter((r) => r.uuid).map((r) => [r.uuid, r]));
    const seen = new Set();
    chain = [];
    for (let r = last; r && !seen.has(r.uuid); r = byId.get(r.parentUuid)) {
      seen.add(r.uuid);
      chain.push(r);
    }
    chain.reverse();
  }
  let events = [];
  for (const r of chain) {
    if (r.type === "system") {
      if (r.subtype === "session_clear") events = [];
      const history = r.subtype === "chat_compression" ? r.systemPayload?.compressedHistory : null;
      if (Array.isArray(history)) {
        // The compressed history replaces everything before it: a summary, then the turns it kept.
        const prefix = Math.max(1, Number(r.systemPayload.summaryPrefixLength) || 0);
        const summary = history
          .slice(0, prefix)
          .flatMap((c) => contentEvents("user", c?.parts))
          .map((e) => e.text)
          .filter(Boolean)
          .join("\n\n");
        events = summary ? [{ role: "summary", text: summary }] : [];
        for (const c of history.slice(prefix)) events.push(...contentEvents(qwenRole(c), c?.parts));
      }
      continue;
    }
    if (r.type === "user" || r.type === "assistant" || r.type === "tool_result") {
      events.push(...contentEvents(r.type === "assistant" ? "assistant" : "user", r.message?.parts));
    }
  }
  return events;
};

const firstRecordCwd = (path) => {
  try {
    return (
      JSON.parse(
        readFileSync(path, "utf8")
          .slice(0, 64 * 1024)
          .split("\n")[0],
      )?.cwd ?? null
    );
  } catch {
    return null;
  }
};

/** Only this project's chats: another project's session is never sent to the advisor. */
const readQwen = ({ cwd, question }) => {
  const projects = join(home(), ".qwen", "projects");
  if (!existsSync(projects)) return null;
  const slug = (IS_WINDOWS ? resolve(cwd).toLowerCase() : resolve(cwd)).replace(/[^a-zA-Z0-9]/g, "-");
  let candidates = listFiles(join(projects, slug, "chats"), (n) => n.endsWith(".jsonl"));
  if (!candidates.length) {
    // Very long paths get a shortened folder name, but every record names its cwd.
    const now = Date.now();
    candidates = listFiles(projects, (n) => n.endsWith(".jsonl"), 2).filter((p) => {
      if (!/[\\/]chats[\\/][^\\/]+$/.test(p) || now - mtimeMs(p) > RECENT_MS) return false;
      const recorded = firstRecordCwd(p);
      return Boolean(recorded) && samePath(recorded, cwd);
    });
  }
  const path = pickSession(candidates, { question });
  if (!path) return null;
  return {
    events: parseQwenRecords(readJsonl(path)),
    source: `Qwen Code session ${path
      .split(/[\\/]/)
      .pop()
      .replace(/\.jsonl$/, "")}`,
    path,
  };
};

/** OpenCode keeps sessions in SQLite; its own CLI exports them as JSON. */
const readOpencode = async ({ cwd, env }) => {
  const bin = which(process.env.MANTRANA_CLI_OPENCODE || "opencode");
  if (!bin) return null;
  const cleanEnv = { MANTRANA_DEPTH: "1" };
  let sessionId = env.OPENCODE_SESSION_ID || null;
  if (!sessionId) {
    const list = await runProcess({
      cmd: bin,
      args: ["session", "list", "--format", "json", "-n", "10"],
      cwd,
      env: cleanEnv,
      timeoutMs: 20_000,
    });
    let sessions = [];
    try {
      sessions = JSON.parse(list.stdout);
    } catch {
      return null;
    }
    if (!Array.isArray(sessions) || !sessions.length) return null;
    const updated = (s) => s?.time?.updated ?? s?.updated ?? s?.time ?? 0;
    sessions.sort((a, b) => updated(b) - updated(a));
    const here = sessions.filter((s) => !s.directory || resolve(s.directory) === resolve(cwd));
    sessionId = (here[0] ?? sessions[0])?.id;
  }
  if (!sessionId) return null;
  const exp = await runProcess({ cmd: bin, args: ["export", sessionId], cwd, env: cleanEnv, timeoutMs: 30_000 });
  let json;
  try {
    json = JSON.parse(exp.stdout.slice(exp.stdout.indexOf("{")));
  } catch {
    return null;
  }
  const messages = Array.isArray(json?.messages) ? json.messages : [];
  return { events: flattenGeneric(messages), source: `OpenCode session ${sessionId}` };
};

const READERS = {
  claude: readClaude,
  codex: readCodex,
  opencode: readOpencode,
  gemini: readGemini,
  qwen: readQwen,
  copilot: readCopilot,
};

export const canReadTranscript = (readerId) => Boolean(readerId && READERS[readerId]);

export const readTranscript = async (readerId, { cwd = process.cwd(), question, env = process.env } = {}) => {
  const reader = READERS[readerId];
  if (!reader) return null;
  try {
    const result = await reader({ cwd, question, env });
    if (!result?.events?.length) return null;
    return result;
  } catch {
    return null;
  }
};

const ROLE_LABEL = {
  user: "USER",
  assistant: "EXECUTOR",
  tool_call: "TOOL CALL",
  tool_result: "TOOL RESULT",
  summary: "EARLIER CONTEXT (compacted summary)",
};

const PER_EVENT = { user: 20_000, assistant: 12_000, tool_call: 3_000, tool_result: 4_000, summary: 30_000 };

/**
 * Render events within a character budget: the opening request(s) stay,
 * the most recent events stay, and the middle is elided if needed.
 */
export const renderTranscript = (events, budget) => {
  const blocks = events.map((e) => {
    const label = ROLE_LABEL[e.role] ?? e.role.toUpperCase();
    const name = e.name ? ` ${e.name}` : "";
    return `[${label}${name}]\n${truncateMiddle(String(e.text).trim(), PER_EVENT[e.role] ?? 6_000)}`;
  });
  const total = blocks.reduce((n, b) => n + b.length + 2, 0);
  if (total <= budget) return { text: blocks.join("\n\n"), omitted: 0, total: blocks.length };
  const head = [];
  let used = 0;
  for (let i = 0; i < blocks.length && head.length < 2; i++) {
    if (events[i].role !== "user" && events[i].role !== "summary") break;
    head.push(blocks[i]);
    used += blocks[i].length + 2;
  }
  const tail = [];
  for (let i = blocks.length - 1; i >= head.length; i--) {
    if (used + blocks[i].length + 2 > budget - 200) break;
    tail.unshift(blocks[i]);
    used += blocks[i].length + 2;
  }
  const omitted = blocks.length - head.length - tail.length;
  const marker = omitted > 0 ? [`[… ${omitted} earlier events omitted to fit the advisor's context …]`] : [];
  return { text: [...head, ...marker, ...tail].join("\n\n"), omitted, total: blocks.length };
};
