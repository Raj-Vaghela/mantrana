/**
 * The coding agents mantrana plugs into. Each host names the CLI that
 * runs its advisor by default (so the advisor uses that agent's own login and
 * model list) and the reader that can load its session transcript.
 */
export const HOSTS = {
  "claude-code": {
    label: "Claude Code",
    cli: "claude",
    transcript: "claude",
    invoke: "/advisor",
  },
  codex: {
    label: "Codex",
    cli: "codex",
    transcript: "codex",
    invoke: "$advisor (or /skills → advisor)",
  },
  antigravity: {
    label: "Antigravity (agy CLI and IDE)",
    cli: "agy",
    transcript: null,
    invoke: "/advisor",
  },
  opencode: {
    label: "OpenCode",
    cli: "opencode",
    transcript: "opencode",
    invoke: "/advisor",
  },
  "gemini-cli": {
    // Google stopped serving Gemini CLI to consumer plans on 2026-06-18; API-key
    // and Enterprise users can still run it. Antigravity CLI is the successor.
    label: "Gemini CLI (API key or Enterprise)",
    cli: "gemini",
    transcript: "gemini",
    bestEffort: true,
    invoke: "/advisor",
  },
  "qwen-code": {
    label: "Qwen Code",
    cli: "qwen",
    transcript: "qwen",
    bestEffort: true,
    invoke: "/advisor",
  },
  copilot: {
    label: "GitHub Copilot CLI",
    cli: "copilot",
    transcript: "copilot",
    bestEffort: true,
    invoke: "/advisor",
  },
  cursor: {
    label: "Cursor (IDE and cursor-agent)",
    cli: "cursor-agent",
    transcript: null,
    invoke: "/advisor",
  },
  generic: {
    label: "Other MCP client",
    cli: null,
    transcript: null,
    invoke: "a request like “set the advisor to opus”",
  },
};

export const HOST_IDS = Object.keys(HOSTS).filter((h) => h !== "generic");

const ALIASES = {
  claude: "claude-code",
  claudecode: "claude-code",
  claude_code: "claude-code",
  agy: "antigravity",
  gemini: "gemini-cli",
  gemini_cli: "gemini-cli",
  qwen: "qwen-code",
  qwen_code: "qwen-code",
  "copilot-cli": "copilot",
  copilot_cli: "copilot",
  "github-copilot": "copilot",
  "cursor-agent": "cursor",
  "open-code": "opencode",
};

export const normalizeHost = (value) => {
  if (!value) return null;
  const key = String(value).trim().toLowerCase();
  if (HOSTS[key]) return key;
  return ALIASES[key] ?? null;
};

/**
 * Which agent launched this process. The installer writes MANTRANA_HOST into
 * every registration; the fallbacks cover hand-written registrations.
 */
export const detectHost = (env = process.env) => {
  const explicit = normalizeHost(env.MANTRANA_HOST);
  if (explicit) return explicit;
  if (env.CLAUDECODE === "1" || env.CLAUDE_CODE_SESSION_ID) return "claude-code";
  if (env.CODEX_THREAD_ID || env.CODEX_SESSION_ID) return "codex";
  if (env.OPENCODE === "1" || env.OPENCODE_SESSION_ID) return "opencode";
  if (env.GEMINI_CLI === "1") return "gemini-cli";
  if (env.QWEN_CODE === "1") return "qwen-code";
  if (env.COPILOT_CLI === "1" || env.COPILOT_AGENT_SESSION_ID) return "copilot";
  if (env.CURSOR_AGENT === "1" || env.CURSOR_TRACE_ID) return "cursor";
  return "generic";
};
