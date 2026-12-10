import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { home, IS_WINDOWS, readJson, runProcess, scratchDir, stripAnsi, which } from "../util.js";

/**
 * Adapters run one advisor turn on a coding CLI in headless mode, with the
 * model the user picked, and list the models that CLI offers. They reuse the
 * CLI's own login, so advisor usage counts against that agent's plan.
 *
 * build() returns one or more argument variants. The runner tries the next
 * variant only when the CLI rejects a flag, so a renamed or removed flag in a
 * future CLI release degrades instead of breaking the advisor.
 */

const FLAG_REJECTED =
  /unexpected argument|unknown (option|argument|flag)|unrecognized (option|argument)|invalid (option|choice)|no such option|Unknown arguments?:/i;

/** Turn `cli models`-style output into ids. */
export const parseModelLines = (text) => {
  const ids = [];
  const seen = new Set();
  const stop = /^(model|models|name|id|slug|available|provider|usage|default|current|note|error)s?:?$/i;
  for (const raw of stripAnsi(text).split(/\r?\n/)) {
    const line = raw
      .trim()
      .replace(/^[-*•>✓✔○●◦]\s*/, "")
      .replace(/^\d+[.)]\s+/, "");
    if (!line || line.startsWith("#") || /^[=\-─━┄]+$/.test(line)) continue;
    const id = line
      .split(/\s+-\s+|\s{2,}|\t|\s+\(|\s+—\s+/)[0]
      .trim()
      .split(/\s+/)[0];
    if (!id || stop.test(id) || id.length > 120) continue;
    if (!/^[A-Za-z0-9][\w.\-/:@[\]]*$/.test(id)) continue;
    if (!/[\d\-/.]/.test(id) && id.length < 4) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    let rest = line.slice(line.indexOf(id) + id.length).trim();
    if (rest.startsWith("(") && rest.endsWith(")")) rest = rest.slice(1, -1);
    rest = rest.replace(/^[\s\-—:]+/, "").trim();
    ids.push({ id, label: rest || undefined });
  }
  return ids;
};

const lastJsonObject = (text) => {
  const trimmed = String(text).trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    /* fall through to line scan */
  }
  const lines = trimmed.split(/\r?\n/).reverse();
  for (const line of lines) {
    const l = line.trim();
    if (!l.startsWith("{") && !l.startsWith("[")) continue;
    try {
      return JSON.parse(l);
    } catch {
      /* keep scanning */
    }
  }
  return null;
};

const classify = (text, fallback) => {
  const t = String(text || "").toLowerCase();
  if (
    /not (logged|signed) in|log ?in required|please (log ?in|sign in|authenticate)|authentication required|unauthori[sz]ed|\b401\b|invalid api key|api key not valid|api_key_invalid|no api key|auth(entication)? (failed|error|method|type)|credentials|to authenticate|run .{0,20}\/login|isn't signed in/.test(
      t,
    )
  )
    return "auth";
  if (
    /unknown model|model[^\n]{0,40}not (found|supported|available)|invalid model|unsupported model|no such model|does not exist|is not a valid model/.test(
      t,
    )
  )
    return "invalid_model";
  if (/rate.?limit|\b429\b|quota|usage limit|too many requests|overloaded/.test(t)) return "rate_limited";
  if (/context (window|length)|too long|maximum context|prompt is too long|token limit/.test(t))
    return "context_too_long";
  return fallback;
};

const firstLines = (text, n = 6) =>
  stripAnsi(String(text || ""))
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-n)
    .join(" | ")
    .slice(0, 600);

const fail = (code, detail) => ({ error: true, code, detail });

/* ----------------------------------------------------------------- claude */
const CLAUDE_MODELS = [
  { id: "fable", label: "Claude Fable (latest) — needs Fable access; may bill usage credits" },
  { id: "opus", label: "Claude Opus (latest)" },
  { id: "sonnet", label: "Claude Sonnet (latest)" },
  { id: "haiku", label: "Claude Haiku (latest)" },
  { id: "claude-fable-5-2", label: "Claude Fable 5.2" },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
];

const claude = {
  id: "claude",
  label: "Claude Code",
  bins: ["claude"],
  promptMode: "stdin",
  efforts: ["low", "medium", "high", "xhigh", "max"],
  async listModels() {
    const settingsDir = process.env.CLAUDE_CONFIG_DIR || join(home(), ".claude");
    const settings = readJson(join(settingsDir, "settings.json"), {}) ?? {};
    const allowed = Array.isArray(settings.availableModels) ? settings.availableModels : null;
    const models = allowed ? allowed.map((id) => ({ id, label: "allowed by availableModels" })) : [...CLAUDE_MODELS];
    return {
      models,
      note: "Claude Code also accepts any full model ID (for example claude-opus-5-5).",
    };
  },
  build({ model, effort, system, prompt }) {
    const base = ["-p", "--model", model, "--output-format", "json"];
    const isolate = ["--tools", "", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"];
    const sys = ["--system-prompt", system];
    const eff = effort ? ["--effort", effort] : [];
    return {
      stdin: prompt,
      variants: [
        [...base, ...isolate, ...sys, ...eff],
        [...base, "--strict-mcp-config", ...sys, ...eff],
        [...base, ...sys],
      ],
      parse({ stdout, stderr, code }) {
        const json = lastJsonObject(stdout);
        if (json && typeof json === "object" && !Array.isArray(json)) {
          if (json.is_error || json.subtype?.startsWith?.("error")) {
            const msg = json.result || json.error || json.subtype;
            return fail(classify(msg, "advisor_error"), String(msg).slice(0, 600));
          }
          if (typeof json.result === "string") {
            return { text: json.result, usage: { costUsd: json.total_cost_usd, ...json.usage } };
          }
        }
        if (code === 0 && stdout.trim()) return { text: stdout.trim() };
        return fail(classify(stderr + stdout, `exit_${code}`), firstLines(stderr || stdout));
      },
    };
  },
};

/* ------------------------------------------------------------------ codex */
const codex = {
  id: "codex",
  label: "Codex",
  bins: ["codex"],
  promptMode: "stdin",
  efforts: ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"],
  async listModels({ bin }) {
    const r = await runProcess({ cmd: bin, args: ["debug", "models"], timeoutMs: 30_000, cwd: scratchDir() });
    const json = lastJsonObject(r.stdout);
    const list = Array.isArray(json?.models) ? json.models : Array.isArray(json) ? json : [];
    const models = list
      .filter((m) => m?.slug && m.visibility !== "hide")
      .map((m) => ({
        id: m.slug,
        label: [m.display_name, m.description].filter(Boolean).join(" — "),
        efforts: (m.supported_reasoning_levels || []).map((e) => e.effort).filter(Boolean),
      }));
    return { models, note: models.length ? undefined : "Could not read `codex debug models`; type a model id." };
  },
  build({ model, effort, system, prompt }) {
    const outFile = join(scratchDir(), `codex-last-${randomUUID()}.txt`);
    const base = [
      "exec",
      "--model",
      model,
      "--sandbox",
      "read-only",
      "--skip-git-repo-check",
      "--color",
      "never",
      "--output-last-message",
      outFile,
    ];
    const extras = ["--ephemeral", "-c", "mcp_servers.mantrana.enabled=false"];
    const eff = effort ? ["-c", `model_reasoning_effort="${effort}"`] : [];
    return {
      stdin: `${system}\n\n${prompt}`,
      variants: [
        [...base, ...extras, ...eff, "-"],
        [...base, ...eff, "-"],
        [...base, "-"],
      ],
      cleanup: () => rmSync(outFile, { force: true }),
      parse({ stdout, stderr, code }) {
        let text = "";
        try {
          text = readFileSync(outFile, "utf8").trim();
        } catch {
          /* no last-message file */
        }
        if (text && code === 0) return { text };
        if (code === 0 && stdout.trim()) return { text: stripAnsi(stdout).trim() };
        return fail(classify(stderr + stdout, `exit_${code}`), firstLines(stderr || stdout));
      },
    };
  },
};

/* --------------------------------------------------------------- opencode */
const opencode = {
  id: "opencode",
  label: "OpenCode",
  bins: ["opencode"],
  promptMode: "stdin",
  efforts: ["minimal", "low", "medium", "high", "max"],
  async listModels({ bin }) {
    const r = await runProcess({ cmd: bin, args: ["models"], timeoutMs: 45_000, cwd: scratchDir() });
    const models = parseModelLines(r.stdout).filter((m) => m.id.includes("/"));
    return { models, note: "OpenCode models are provider/model." };
  },
  build({ model, effort, system, prompt }) {
    const base = ["run", "--model", model, "--format", "json"];
    const eff = effort ? ["--variant", effort] : [];
    return {
      stdin: `${system}\n\n${prompt}`,
      variants: [[...base, "--agent", "plan", ...eff], [...base, ...eff], base],
      parse({ stdout, stderr, code }) {
        const texts = [];
        let error = null;
        for (const line of stdout.split(/\r?\n/)) {
          if (!line.trim().startsWith("{")) continue;
          let ev;
          try {
            ev = JSON.parse(line);
          } catch {
            continue;
          }
          if (ev.type === "text" && ev.part?.text) texts.push(ev.part.text);
          if (ev.type === "error") error = ev.error?.data?.message || ev.error?.message || ev.error?.name || "error";
        }
        const text = texts.join("\n").trim();
        if (text) return { text };
        if (error) return fail(classify(error, "advisor_error"), String(error).slice(0, 600));
        if (code === 0 && stdout.trim() && !stdout.trim().startsWith("{")) return { text: stripAnsi(stdout).trim() };
        return fail(classify(stderr + stdout, `exit_${code}`), firstLines(stderr || stdout));
      },
    };
  },
};

/* --------------------------------------------------------------- antigravity */
const agy = {
  id: "agy",
  label: "Antigravity CLI",
  bins: ["agy"],
  promptMode: "arg",
  efforts: ["low", "medium", "high", "xhigh", "max"],
  ptyFallback: true,
  async listModels({ bin }) {
    const r = await runProcess({ cmd: bin, args: ["models"], timeoutMs: 45_000, cwd: scratchDir() });
    const models = parseModelLines(r.stdout || r.stderr);
    return { models, note: models.length ? undefined : "Could not read `agy models`; type a model slug." };
  },
  build({ model, effort, system, prompt, timeoutSec }) {
    const full = `${system}\n\n${prompt}`;
    const base = ["-p", full, "--model", model, "--output-format", "json"];
    const eff = effort ? ["--effort", effort] : [];
    const limit = ["--print-timeout", `${Math.max(60, timeoutSec - 10)}s`];
    return {
      variants: [
        [...base, "--mode", "plan", "--disable-slash-commands", ...limit, ...eff],
        [...base, "--mode", "plan", ...eff],
        [...base, ...eff],
      ],
      parse({ stdout, stderr, code }) {
        const json = lastJsonObject(stripAnsi(stdout));
        if (json && typeof json === "object" && !Array.isArray(json) && ("response" in json || "status" in json)) {
          if (json.status && json.status !== "SUCCESS" && !json.response) {
            const msg = json.error?.message || json.error || json.status;
            return fail(
              classify(msg, json.status === "CANCELED" ? "canceled" : "advisor_error"),
              String(msg).slice(0, 600),
            );
          }
          if (json.response) return { text: String(json.response).trim(), usage: json.usage };
        }
        if (code === 0 && stdout.trim()) return { text: stripAnsi(stdout).trim() };
        if (code === 0 && !stdout.trim()) return fail("empty_output", firstLines(stderr) || "agy printed nothing");
        return fail(classify(stderr + stdout, `exit_${code}`), firstLines(stderr || stdout));
      },
    };
  },
};

/* ------------------------------------------------------------ gemini / qwen */
const geminiParse = ({ stdout, stderr, code }) => {
  const json = lastJsonObject(stdout) ?? (code !== 0 ? lastJsonObject(stderr.slice(stderr.indexOf("{"))) : null);
  if (Array.isArray(json)) {
    const result = [...json].reverse().find((e) => e && (e.type === "result" || typeof e.result === "string"));
    if (result?.is_error) {
      const msg = result.error?.message || result.result || result.subtype || "error";
      return fail(classify(msg, "advisor_error"), String(msg).slice(0, 600));
    }
    if (result?.result) return { text: String(result.result).trim() };
  } else if (json && typeof json === "object") {
    if (json.error && !json.response) {
      const msg = json.error.message || JSON.stringify(json.error);
      return fail(classify(msg, "advisor_error"), msg.slice(0, 600));
    }
    if (typeof json.response === "string" && json.response.trim()) return { text: json.response.trim() };
    if (typeof json.result === "string" && json.result.trim()) return { text: json.result.trim() };
  }
  if (code === 0 && stdout.trim() && !json) return { text: stripAnsi(stdout).trim() };
  return fail(classify(stderr + stdout, `exit_${code}`), firstLines(stderr || stdout));
};

const ANSWER_NOW = "Act as the advisor described above and give your guidance now.";

const gemini = {
  id: "gemini",
  label: "Gemini CLI",
  bins: ["gemini"],
  promptMode: "stdin",
  efforts: [],
  async listModels({ bin }) {
    const r = await runProcess({ cmd: bin, args: ["models", "-o", "json"], timeoutMs: 30_000, cwd: scratchDir() });
    const json = lastJsonObject(r.stdout);
    let models = Array.isArray(json)
      ? json.map((m) => ({ id: m.id || m.modelId, label: m.description || m.displayName })).filter((m) => m.id)
      : [];
    if (!models.length) {
      const r2 = await runProcess({ cmd: bin, args: ["--list-models"], timeoutMs: 30_000, cwd: scratchDir() });
      models = parseModelLines(r2.stdout).filter((m) => !/^(context|description)/i.test(m.id));
    }
    return { models };
  },
  build({ model, system, prompt }) {
    const base = ["-m", model, "-o", "json"];
    const isolate = ["--approval-mode", "plan", "-e", "none", "--allowed-mcp-server-names", "__advisor_none__"];
    return {
      stdin: `${system}\n\n${prompt}`,
      // Gemini CLI refuses headless runs in a folder the user hasn't trusted. The advisor runs in
      // mantrana's own private, empty folder, so trust it for this run only (nothing is saved).
      env: { GEMINI_CLI_TRUST_WORKSPACE: "true" },
      variants: [
        [...base, ...isolate, "-p", ANSWER_NOW],
        [...base, "--approval-mode", "plan", "-p", ANSWER_NOW],
        [...base, "-p", ANSWER_NOW],
      ],
      parse: geminiParse,
    };
  },
};

const qwen = {
  id: "qwen",
  label: "Qwen Code",
  bins: ["qwen"],
  promptMode: "stdin",
  efforts: [],
  async listModels() {
    const settings = readJson(join(home(), ".qwen", "settings.json"), {}) ?? {};
    const models = [];
    const current = settings.model?.name || settings.model;
    if (typeof current === "string") models.push({ id: current, label: "current model in ~/.qwen/settings.json" });
    for (const list of Object.values(settings.modelProviders ?? {})) {
      for (const m of Array.isArray(list) ? list : []) if (m?.id) models.push({ id: m.id, label: m.name });
    }
    return { models, note: "Qwen Code has no model-list command; type any model id your Qwen setup serves." };
  },
  build({ model, system, prompt }) {
    const base = ["-m", model, "-o", "json"];
    return {
      stdin: `${system}\n\n${prompt}`,
      // The instruction goes first: --allowed-mcp-server-names takes a list and would swallow it.
      variants: [
        [ANSWER_NOW, ...base, "--approval-mode", "plan", "--allowed-mcp-server-names", "__advisor_none__"],
        [ANSWER_NOW, ...base, "--approval-mode", "plan"],
        [ANSWER_NOW, ...base],
      ],
      parse: geminiParse,
    };
  },
};

/* ---------------------------------------------------------------- copilot */
export const parseCopilotConfigModels = (text) => {
  const lines = stripAnsi(text).split(/\r?\n/);
  const start = lines.findIndex((l) => /^\s*`model`:/.test(l));
  if (start < 0) return [];
  const ids = [];
  for (let i = start + 1; i < lines.length; i++) {
    const m = lines[i].match(/^\s*-\s*"([^"]+)"/);
    if (m) ids.push({ id: m[1] });
    else if (/^\s*`[a-zA-Z]+`:/.test(lines[i]) || (!lines[i].trim() && ids.length)) break;
  }
  return ids;
};

const copilot = {
  id: "copilot",
  label: "GitHub Copilot CLI",
  bins: ["copilot"],
  promptMode: "arg",
  efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
  async listModels({ bin }) {
    const r = await runProcess({ cmd: bin, args: ["help", "config"], timeoutMs: 30_000, cwd: scratchDir() });
    return { models: parseCopilotConfigModels(r.stdout), note: "Copilot also accepts “auto”." };
  },
  build({ model, effort, system, prompt }) {
    const full = `${system}\n\n${prompt}`;
    const base = ["-p", full, "--model", model, "-s"];
    const eff = effort ? ["--reasoning-effort", effort] : [];
    return {
      variants: [
        [
          ...base,
          "--no-ask-user",
          "--disable-builtin-mcps",
          "--disable-mcp-server",
          "mantrana",
          "--no-custom-instructions",
          ...eff,
        ],
        [...base, "--no-ask-user", ...eff],
        base,
      ],
      parse({ stdout, stderr, code }) {
        const text = stripAnsi(stdout).trim();
        if (code === 0 && text) return { text };
        return fail(classify(stderr + stdout, `exit_${code}`), firstLines(stderr || stdout));
      },
    };
  },
};

/* ----------------------------------------------------------------- cursor */
const cursorAgent = {
  id: "cursor-agent",
  label: "Cursor Agent CLI",
  bins: ["cursor-agent"],
  promptMode: "arg",
  efforts: [],
  async listModels({ bin }) {
    let r = await runProcess({ cmd: bin, args: ["models"], timeoutMs: 30_000, cwd: scratchDir() });
    if (r.code !== 0) r = await runProcess({ cmd: bin, args: ["--list-models"], timeoutMs: 30_000, cwd: scratchDir() });
    return { models: parseModelLines(r.stdout) };
  },
  build({ model, system, prompt }) {
    const full = `${system}\n\n${prompt}`;
    const base = ["-p", "--model", model, "--output-format", "text"];
    return {
      variants: [
        [...base, "--mode", "ask", full],
        [...base, full],
      ],
      parse({ stdout, stderr, code }) {
        const text = stripAnsi(stdout).trim();
        if (code === 0 && text) return { text };
        return fail(classify(stderr + stdout, `exit_${code}`), firstLines(stderr || stdout));
      },
    };
  },
};

export const ADAPTERS = {
  claude,
  codex,
  opencode,
  agy,
  gemini,
  qwen,
  copilot,
  "cursor-agent": cursorAgent,
};

export const ADAPTER_IDS = Object.keys(ADAPTERS);

/** Env override for a CLI's path, e.g. MANTRANA_CLI_CODEX=/opt/codex. */
export const findBin = (adapterId) => {
  const adapter = ADAPTERS[adapterId];
  if (!adapter) return null;
  const override = process.env[`MANTRANA_CLI_${adapterId.toUpperCase().replace(/-/g, "_")}`];
  if (override) return which(override);
  for (const b of adapter.bins) {
    const found = which(b);
    if (found) return found;
  }
  return null;
};

export const listModels = async (adapterId) => {
  const adapter = ADAPTERS[adapterId];
  if (!adapter) return { models: [], error: `Unknown CLI ${adapterId}` };
  const bin = findBin(adapterId);
  if (!bin && adapterId !== "claude" && adapterId !== "qwen") {
    return { models: [], error: `${adapter.label} (${adapter.bins[0]}) is not installed or not on PATH.` };
  }
  try {
    const result = await adapter.listModels({ bin });
    return { ...result, bin, efforts: adapter.efforts };
  } catch (error) {
    return { models: [], bin, error: String(error?.message || error) };
  }
};

const posixQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** Re-run a command inside a pseudo-terminal using `script`, for CLIs that print nothing when piped. */
const runUnderPty = async (opts) => {
  const script = which("script");
  if (!script || IS_WINDOWS) return null;
  const args =
    process.platform === "darwin"
      ? ["-q", "/dev/null", opts.cmd, ...opts.args]
      : ["-q", "-e", "-c", [opts.cmd, ...opts.args].map(posixQuote).join(" "), "/dev/null"];
  const r = await runProcess({ ...opts, cmd: script, args });
  return { ...r, stdout: stripAnsi(r.stdout).replace(/\r/g, "") };
};

/**
 * Run one advisor turn. Resolves to { text } or { error, code, detail }.
 */
export const runAdvisorCli = async ({ cli, model, effort, system, prompt, timeoutSec, signal, env }) => {
  const adapter = ADAPTERS[cli];
  if (!adapter) return fail("unknown_cli", `No adapter for “${cli}”. Known: ${ADAPTER_IDS.join(", ")}`);
  const bin = findBin(cli);
  if (!bin) return fail("cli_not_found", `${adapter.label} (${adapter.bins.join(" or ")}) was not found on PATH.`);
  const spec = adapter.build({ model, effort, system, prompt, timeoutSec });
  const cwd = scratchDir();
  const childEnv = { ...env, ...spec.env, MANTRANA_DEPTH: String(Number(process.env.MANTRANA_DEPTH || 0) + 1) };
  let last;
  try {
    for (const args of spec.variants) {
      const opts = { cmd: bin, args, stdin: spec.stdin, cwd, env: childEnv, timeoutMs: timeoutSec * 1000, signal };
      let r = await runProcess(opts);
      if (r.aborted) return fail("canceled", "The advisor call was canceled.");
      if (r.timedOut) return fail("timeout", `No answer within ${timeoutSec}s.`);
      if (r.error) {
        return fail(r.error.code === "ENOENT" ? "cli_not_found" : "spawn_failed", String(r.error.message || r.error));
      }
      if (r.code !== 0 && FLAG_REJECTED.test(r.stderr + r.stdout)) {
        last = r;
        continue;
      }
      let parsed = spec.parse(r);
      if (parsed.error && parsed.code === "empty_output" && adapter.ptyFallback) {
        const pty = await runUnderPty(opts);
        if (pty) {
          r = pty;
          parsed = spec.parse(pty);
        }
      }
      return { ...parsed, bin, durationMs: r.durationMs };
    }
    return fail(
      "flags_rejected",
      `${adapter.label} rejected every flag set tried: ${firstLines(last?.stderr || last?.stdout)}`,
    );
  } finally {
    spec.cleanup?.();
  }
};
