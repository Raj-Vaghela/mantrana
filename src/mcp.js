import { createInterface } from "node:readline";
import { ADAPTER_IDS, ADAPTERS, findBin, listModels } from "./adapters/index.js";
import { consult, describeSetting } from "./advisor.js";
import { configMtime, EFFORTS, parseModelSpec, setHostModel } from "./config.js";
import { detectHost, HOSTS } from "./hosts.js";
import { VERSION } from "./version.js";

const SUPPORTED_PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

export const SERVER_INSTRUCTIONS = `mantrana gives you an "advisor": a second, usually stronger model that reviews your work at key moments, like Claude Code's advisor tool.

When the advisor tool is ON, consult it (tool "advisor"):
- before you commit to an approach on a non-trivial, multi-step task;
- when an error keeps recurring or you are stuck;
- before you declare a multi-step task complete;
- whenever the user asks you to consult the advisor.
Skip it for short or routine steps. Apply its guidance before continuing; if your own evidence contradicts a specific claim (a step fails, file contents disagree), say so instead of following it blindly.

The /advisor command (and requests like "set the advisor to opus" or "turn the advisor off") is handled with the "advisor_config" tool: with no model, list the models and let the user pick; with a model, set it; with "off", turn it off. Confirm with "Advisor set to <model>".`;

const advisorTool = (hostId) => {
  const s = describeSetting(hostId);
  const sees =
    s.seesTranscript && s.bestEffort
      ? "The advisor tries to read this conversation automatically; also pass a short brief in `context` (goal, current state, key errors) in case it cannot."
      : s.seesTranscript
        ? "The advisor automatically receives this whole conversation, including every tool call and result. Use `context` only for anything not visible in it."
        : "IMPORTANT: this agent's conversation cannot be read automatically, so put a self-contained brief in `context`: the user's goal, what you have done, the current state, and the relevant code, errors and outputs.";
  const description = s.on
    ? `Consult your advisor (${s.display} via ${s.cliLabel}), a second model that reviews your work and returns guidance. Call it before committing to an approach on a non-trivial task, when an error keeps recurring or you are stuck, before declaring a multi-step task complete, and whenever the user asks you to consult the advisor. ${sees} Apply the guidance before continuing; if your own evidence contradicts a specific claim, surface the conflict instead of following it blindly. A call can take a few minutes and uses extra tokens, so skip it for trivial steps.`
    : `The advisor is currently OFF. Do not call this tool unless the user asks you to consult the advisor; the user turns it on with ${HOSTS[s.host].invoke}.`;
  return {
    name: "advisor",
    title: "Advisor",
    description,
    inputSchema: {
      type: "object",
      properties: {
        question: {
          type: "string",
          description:
            "What you want advice on, e.g. “Is this migration plan sound?” or “Why does this test keep failing?”",
        },
        context: {
          type: "string",
          description: s.seesTranscript
            ? "Optional. Anything the advisor cannot see in the conversation."
            : "Required here: a self-contained brief of the task, what you tried, the current state, and relevant code, errors and outputs.",
        },
        phase: {
          type: "string",
          enum: ["planning", "stuck", "completion", "other"],
          description: "Where you are in the task.",
        },
      },
      ...(s.seesTranscript ? {} : { required: ["context"] }),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  };
};

const configTool = () => ({
  name: "advisor_config",
  title: "Advisor settings (/advisor)",
  description:
    "Show or change the advisor model; this backs the /advisor command. action=status shows the current advisor. action=list_models lists the models this agent's CLI offers, for a picker. action=set saves `model` (optionally `effort`) as the default advisor for this agent; use <cli>:<model> (e.g. codex:gpt-6.2-sol, claude:opus) to run the advisor on another installed CLI. action=off turns the advisor off.",
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["status", "list_models", "set", "off"] },
      model: { type: "string", description: "Model id or alias, or <cli>:<model>. Required for set." },
      effort: { type: "string", enum: EFFORTS, description: "Optional reasoning effort for the advisor." },
      cli: {
        type: "string",
        description:
          "For list_models: list another installed CLI's models (claude, codex, opencode, agy, gemini, qwen, copilot, cursor-agent).",
      },
      filter: {
        type: "string",
        description:
          "For list_models: only models whose id or name contains this text (useful for long OpenCode lists).",
      },
    },
    required: ["action"],
  },
  annotations: { readOnlyHint: false, idempotentHint: true },
});

const text = (t, isError = false) => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });

export const statusText = (hostId) => {
  const s = describeSetting(hostId);
  if (!s.model) {
    return `Advisor: off for ${s.hostLabel}${s.source === "disabled" ? " (disabled by MANTRANA_DISABLE)" : ""}. Turn it on with ${HOSTS[s.host].invoke}.`;
  }
  const installed = s.cli && findBin(s.cli) ? "" : ` — warning: ${s.cli} is not on PATH`;
  return [
    `Advisor: ${s.display} (runs on ${s.cliLabel ?? s.cli}${installed})`,
    `Agent: ${s.hostLabel} · set by: ${s.source}${s.effort ? ` · effort: ${s.effort}` : ""}`,
    `Sees: ${s.seesTranscript ? "the full conversation, including tool calls and results" : "only the brief the agent passes in `context`"}`,
  ].join("\n");
};

export const modelsText = async (hostId, cliOverride, filter) => {
  const host = HOSTS[hostId];
  const cli = cliOverride ? (parseModelSpec(`${cliOverride}:x`, null, ADAPTER_IDS)?.cli ?? cliOverride) : host.cli;
  if (!cli) {
    const installed = ADAPTER_IDS.filter((id) => findBin(id));
    return `${host.label} has no headless CLI of its own. Pick a model on another installed CLI as <cli>:<model>. Installed: ${installed.join(", ") || "none found"}. Example: advisor_config action=list_models cli=claude.`;
  }
  const result = await listModels(cli);
  if (filter) {
    const f = String(filter).toLowerCase();
    result.models = result.models.filter((m) => `${m.id} ${m.label ?? ""}`.toLowerCase().includes(f));
  }
  const current = describeSetting(hostId);
  const lines = [`Advisor models available on ${ADAPTERS[cli]?.label ?? cli}:`];
  if (result.error) lines.push(`(${result.error})`);
  result.models.slice(0, 60).forEach((m, i) => {
    const mark = current.advisorModel === m.id && current.cli === cli ? "  ← current" : "";
    lines.push(`${i + 1}. ${cliOverride ? `${cli}:` : ""}${m.id}${m.label ? ` — ${m.label}` : ""}${mark}`);
  });
  if (result.models.length > 60)
    lines.push(
      `… and ${result.models.length - 60} more. Narrow the list with filter (e.g. a provider name); any id works.`,
    );
  lines.push(`${result.models.length + 1}. No advisor (off)`);
  if (result.note) lines.push(`Note: ${result.note}`);
  if (result.efforts?.length) lines.push(`Optional effort: ${result.efforts.join(", ")}`);
  const others = ADAPTER_IDS.filter((id) => id !== cli && findBin(id));
  if (others.length) lines.push(`Other installed CLIs usable as <cli>:<model>: ${others.join(", ")}`);
  return lines.join("\n");
};

export const setModel = async (hostId, model, effort) => {
  const host = HOSTS[hostId];
  if (!model || /^(off|none|no advisor)$/i.test(model.trim())) {
    setHostModel(hostId, null);
    return { ok: true, text: `Advisor turned off for ${host.label}.` };
  }
  const spec = parseModelSpec(model, host.cli, ADAPTER_IDS);
  if (!spec?.cli) {
    return {
      ok: false,
      text: `${host.label} has no headless CLI of its own, so name one: <cli>:<model> (for example claude:opus). Known CLIs: ${ADAPTER_IDS.join(", ")}.`,
    };
  }
  if (effort && !EFFORTS.includes(effort))
    return { ok: false, text: `Unknown effort “${effort}”. Use one of: ${EFFORTS.join(", ")}.` };
  const warnings = [];
  if (!findBin(spec.cli))
    warnings.push(
      `${ADAPTERS[spec.cli].label} (${spec.cli}) is not on PATH, so calls will fail until it is installed.`,
    );
  else {
    const listed = await listModels(spec.cli).catch(() => ({ models: [] }));
    if (listed.models?.length && !listed.models.some((m) => m.id === spec.model)) {
      warnings.push(
        `“${spec.model}” is not in ${spec.cli}'s model list; it is saved anyway, and the CLI decides whether it is valid.`,
      );
    }
  }
  const saved = spec.explicitCli ? `${spec.cli}:${spec.model}` : spec.model;
  setHostModel(hostId, saved, effort);
  return {
    ok: true,
    text: [`Advisor set to ${saved}${effort ? ` (effort ${effort})` : ""}`, ...warnings].join("\n"),
  };
};

/** Minimal MCP server over stdio (newline-delimited JSON-RPC 2.0). */
export const runMcpServer = ({ input = process.stdin, output = process.stdout } = {}) => {
  const hostId = detectHost();
  const nested = Number(process.env.MANTRANA_DEPTH || 0) >= 1;
  const inflight = new Map();
  let lastMtime = configMtime();
  let initialized = false;

  const send = (msg) => output.write(`${JSON.stringify(msg)}\n`);
  const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
  const replyError = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

  const watcher = setInterval(() => {
    const m = configMtime();
    if (m !== lastMtime) {
      lastMtime = m;
      if (initialized) send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
    }
  }, 2000);
  watcher.unref();

  const tools = () => (nested ? [] : [advisorTool(hostId), configTool()]);

  const callTool = async (id, params) => {
    const name = params?.name;
    const args = params?.arguments ?? {};
    if (nested) return text("Advisor tools are disabled inside an advisor run.", true);
    if (name === "advisor") {
      const controller = new AbortController();
      inflight.set(id, controller);
      const token = params?._meta?.progressToken;
      const started = Date.now();
      const s = describeSetting(hostId);
      const ticker =
        token !== undefined
          ? setInterval(() => {
              const secs = Math.round((Date.now() - started) / 1000);
              send({
                jsonrpc: "2.0",
                method: "notifications/progress",
                params: {
                  progressToken: token,
                  progress: secs,
                  message: `Advising with ${s.display ?? "advisor"}… ${secs}s`,
                },
              });
            }, 10_000)
          : null;
      try {
        const r = await consult({
          hostId,
          question: args.question,
          context: args.context,
          phase: args.phase,
          cwd: process.env.CLAUDE_PROJECT_DIR || process.cwd(),
          signal: controller.signal,
        });
        if (r.status === "reviewed") {
          return text(
            `${r.header}\n\n${r.text}\n\n— Apply this guidance before continuing. If your own evidence contradicts a specific point, surface the conflict instead of following it blindly.`,
          );
        }
        return text(r.text, r.status === "unavailable");
      } finally {
        if (ticker) clearInterval(ticker);
        inflight.delete(id);
      }
    }
    if (name === "advisor_config") {
      const action = args.action ?? "status";
      if (action === "status") return text(statusText(hostId));
      if (action === "list_models") return text(await modelsText(hostId, args.cli, args.filter));
      if (action === "off") {
        const r = await setModel(hostId, null);
        lastMtime = configMtime();
        send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
        return text(r.text);
      }
      if (action === "set") {
        if (!args.model) return text("Pass `model` (or use action=list_models first).", true);
        const r = await setModel(hostId, args.model, args.effort);
        lastMtime = configMtime();
        if (r.ok) send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
        return text(r.text, !r.ok);
      }
      return text(`Unknown action “${action}”.`, true);
    }
    return null;
  };

  const advisorPrompt = (model) => {
    const arg = String(model ?? "").trim();
    const body = !arg
      ? "The user ran /advisor with no argument. Call the advisor_config tool with action=list_models, then show the numbered list as a picker (use your ask-the-user/choice tool if you have one, otherwise show the list and wait for the user's reply). When the user picks, call advisor_config with action=set and that model (or action=off for “No advisor”), then confirm in one line: “Advisor set to <model>”."
      : /^(off|none)$/i.test(arg)
        ? "The user ran /advisor off. Call advisor_config with action=off and confirm in one line."
        : `The user ran /advisor ${arg}. Call advisor_config with action=set and model="${arg}", then confirm in one line with the tool's result.`;
    return {
      description: "Choose, change or turn off the advisor model.",
      messages: [{ role: "user", content: { type: "text", text: body } }],
    };
  };

  const handle = async (msg) => {
    const { id, method, params } = msg;
    const isRequest = id !== undefined && id !== null;
    try {
      switch (method) {
        case "initialize": {
          const requested = params?.protocolVersion;
          return reply(id, {
            protocolVersion: SUPPORTED_PROTOCOLS.includes(requested) ? requested : SUPPORTED_PROTOCOLS[0],
            capabilities: { tools: { listChanged: true }, prompts: { listChanged: false } },
            serverInfo: { name: "mantrana", title: "Advisor", version: VERSION },
            instructions: nested ? undefined : SERVER_INSTRUCTIONS,
          });
        }
        case "notifications/initialized":
          initialized = true;
          return undefined;
        case "ping":
          return reply(id, {});
        case "tools/list":
          return reply(id, { tools: tools() });
        case "tools/call": {
          const result = await callTool(id, params);
          if (!result) return replyError(id, -32602, `Unknown tool: ${params?.name}`);
          return reply(id, result);
        }
        case "prompts/list":
          return reply(id, {
            prompts: nested
              ? []
              : [
                  {
                    name: "advisor",
                    title: "/advisor",
                    description: "Choose, change or turn off the advisor model.",
                    arguments: [
                      {
                        name: "model",
                        description: "Model id, <cli>:<model>, or off. Leave empty for a picker.",
                        required: false,
                      },
                    ],
                  },
                ],
          });
        case "prompts/get":
          if (params?.name !== "advisor") return replyError(id, -32602, `Unknown prompt: ${params?.name}`);
          return reply(id, advisorPrompt(params?.arguments?.model));
        case "resources/list":
          return reply(id, { resources: [] });
        case "notifications/cancelled": {
          inflight.get(params?.requestId)?.abort();
          return undefined;
        }
        default:
          if (isRequest) return replyError(id, -32601, `Method not found: ${method}`);
          return undefined;
      }
    } catch (error) {
      if (isRequest) replyError(id, -32603, String(error?.message || error));
      return undefined;
    }
  };

  const rl = createInterface({ input, crlfDelay: Infinity });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    const batch = Array.isArray(msg) ? msg : [msg];
    for (const m of batch) void handle(m);
  });
  rl.on("close", () => {
    for (const c of inflight.values()) c.abort();
    clearInterval(watcher);
  });
  return { hostId };
};
