import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { HOST_IDS, HOSTS } from "../hosts.js";
import { backupFile, home, parseJsonc, which, writeFileAtomic } from "../util.js";
import { VERSION } from "../version.js";

/**
 * Registers mantrana with each agent the way rea does: edit the
 * agent's own MCP configuration (keeping a backup and every unrelated entry),
 * then install the /advisor skill or command where the agent supports one.
 */

export const SERVER_KEY = "mantrana";
export const MARKER = "mantrana managed file";
const TOOL_TIMEOUT_SEC = 900;

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const BIN_PATH = join(PACKAGE_ROOT, "cli", "mantrana.js");

/** How agents should start the MCP server. */
export const launcher = (mode) => {
  const fromNpxCache = /[\\/]_npx[\\/]/.test(PACKAGE_ROOT);
  if (mode === "npx" || (mode !== "node" && fromNpxCache)) {
    return { command: "npx", args: ["-y", `mantrana@${VERSION}`, "mcp"], kind: "npx" };
  }
  return { command: process.execPath, args: [BIN_PATH, "mcp"], kind: "node" };
};

const serverEnv = (hostId) => {
  const env = { MANTRANA_HOST: hostId };
  // Remember where this shell finds the coding CLIs: editors started from a
  // dock or launcher pass MCP servers a much shorter PATH. Skip the folders npx
  // and npm add for this one run: npx's cache, node-gyp, and node_modules/.bin
  // of the current folder and its parents (a project's own binaries).
  const transient = /[\\/](_npx|node_modules[\\/]\.bin|node-gyp-bin)([\\/]|$)/;
  const dirs = [
    ...new Set(
      (process.env.PATH || "")
        .split(delimiter)
        .filter(Boolean)
        .filter((d) => !transient.test(d)),
    ),
  ];
  if (dirs.length) env.MANTRANA_EXTRA_PATH = dirs.join(delimiter);
  return env;
};

/* ------------------------------------------------------------ file helpers */
const readConfigObject = (path) => {
  if (!existsSync(path)) return {};
  const raw = readFileSync(path, "utf8");
  if (!raw.trim()) return {};
  return path.endsWith(".jsonc") ? parseJsonc(raw) : JSON.parse(raw);
};

const setDeep = (obj, keys, value) => {
  let node = obj;
  for (const k of keys.slice(0, -1)) {
    if (typeof node[k] !== "object" || node[k] === null || Array.isArray(node[k])) node[k] = {};
    node = node[k];
  }
  const last = keys[keys.length - 1];
  if (value === undefined) delete node[last];
  else node[last] = value;
};

const getDeep = (obj, keys) => keys.reduce((n, k) => (n && typeof n === "object" ? n[k] : undefined), obj);

const looksOurs = (entry) => JSON.stringify(entry ?? "").includes("mantrana");

const editJson = ({ path, keys, entry, remove = false, force = false, dryRun = false }) => {
  let doc;
  try {
    doc = readConfigObject(path);
  } catch (error) {
    return { ok: false, path, message: `cannot parse ${path}: ${error.message}. Fix it, then run setup again.` };
  }
  const existing = getDeep(doc, keys);
  if (remove) {
    if (existing === undefined) return { ok: true, path, changed: false, message: "not registered" };
    if (!looksOurs(existing) && !force)
      return { ok: false, path, message: `“${keys.join(".")}” in ${path} was not written by mantrana; left alone` };
  } else if (existing !== undefined && !looksOurs(existing) && !force) {
    return {
      ok: false,
      path,
      message: `${path} already has a different “${keys.at(-1)}” server; rerun with --force to replace it`,
    };
  }
  if (!remove && JSON.stringify(existing) === JSON.stringify(entry))
    return { ok: true, path, changed: false, message: "already up to date" };
  if (dryRun) return { ok: true, path, changed: true, message: remove ? "would remove" : "would write" };
  setDeep(doc, keys, remove ? undefined : entry);
  const backup = backupFile(path);
  writeFileAtomic(path, `${JSON.stringify(doc, null, 2)}\n`);
  return { ok: true, path, changed: true, backup, message: remove ? "removed" : "written" };
};

const CODEX_FORWARDED_ENV = [
  "MANTRANA_DEPTH",
  "MANTRANA_MODEL",
  "MANTRANA_EFFORT",
  "MANTRANA_TIMEOUT_SEC",
  "MANTRANA_DISABLE",
  "CODEX_THREAD_ID",
];
const TOML_BEGIN = "# >>> mantrana (managed) >>>";
const TOML_END = "# <<< mantrana (managed) <<<";
const tomlStr = (s) => JSON.stringify(String(s));

export const codexBlock = ({ command, args }, env) =>
  [
    TOML_BEGIN,
    `[mcp_servers.${SERVER_KEY}]`,
    `command = ${tomlStr(command)}`,
    `args = [${args.map(tomlStr).join(", ")}]`,
    `env = { ${Object.entries(env)
      .map(([k, v]) => `${k} = ${tomlStr(v)}`)
      .join(", ")} }`,
    // Codex passes MCP servers only listed variables: forward the per-session overrides too.
    `env_vars = [${CODEX_FORWARDED_ENV.map(tomlStr).join(", ")}]`,
    "startup_timeout_sec = 30",
    `tool_timeout_sec = ${TOOL_TIMEOUT_SEC}`,
    TOML_END,
  ].join("\n");

/** Remove our managed block, and a foreign [mcp_servers.mantrana] table only when forced. */
export const stripCodexBlock = (text, force) => {
  let out = text;
  const b = out.indexOf(TOML_BEGIN);
  const e = out.indexOf(TOML_END);
  if (b >= 0 && e > b) out = out.slice(0, b) + out.slice(e + TOML_END.length);
  const lines = out.split("\n");
  const kept = [];
  let skipping = false;
  let foreign = false;
  for (const line of lines) {
    const header = line.match(/^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/);
    if (header) {
      const name = header[1].replace(/["']/g, "");
      skipping = name === `mcp_servers.${SERVER_KEY}` || name.startsWith(`mcp_servers.${SERVER_KEY}.`);
      if (skipping) foreign = true;
    }
    if (!skipping) kept.push(line);
  }
  if (foreign && !force) return { text, foreign: true };
  return {
    text: kept
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trimEnd(),
    foreign: false,
  };
};

const editCodexToml = ({ path, block, remove = false, force = false, dryRun = false }) => {
  const before = existsSync(path) ? readFileSync(path, "utf8") : "";
  const stripped = stripCodexBlock(before, force);
  if (stripped.foreign) {
    return {
      ok: false,
      path,
      message: `${path} already has a different [mcp_servers.${SERVER_KEY}] table; rerun with --force to replace it`,
    };
  }
  const after = remove ? `${stripped.text}\n` : `${stripped.text ? `${stripped.text}\n\n` : ""}${block}\n`;
  if (after.trim() === before.trim())
    return { ok: true, path, changed: false, message: remove ? "not registered" : "already up to date" };
  if (dryRun) return { ok: true, path, changed: true, message: remove ? "would remove" : "would write" };
  const backup = backupFile(path);
  writeFileAtomic(path, after);
  return { ok: true, path, changed: true, backup, message: remove ? "removed" : "written" };
};

/* ------------------------------------------------------------------ hosts */
const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || join(home(), ".claude");
const claudeJson = () =>
  process.env.CLAUDE_CONFIG_DIR ? join(process.env.CLAUDE_CONFIG_DIR, ".claude.json") : join(home(), ".claude.json");
const codexHome = () => process.env.CODEX_HOME || join(home(), ".codex");
const xdgConfig = () => process.env.XDG_CONFIG_HOME || join(home(), ".config");
const opencodeDir = () => process.env.OPENCODE_CONFIG_DIR || join(xdgConfig(), "opencode");
const opencodeConfig = () => {
  if (process.env.OPENCODE_CONFIG) return process.env.OPENCODE_CONFIG;
  const dir = opencodeDir();
  const jsonc = join(dir, "opencode.jsonc");
  const json = join(dir, "opencode.json");
  return existsSync(json) || !existsSync(jsonc) ? json : jsonc;
};
const geminiHome = () => process.env.GEMINI_CLI_HOME || home();
const copilotHome = () => process.env.COPILOT_HOME || join(home(), ".copilot");
const sharedSkills = () => join(home(), ".agents", "skills");

const mdCommand = (argPlaceholder, { frontmatter = true } = {}) => `${
  frontmatter
    ? `---
description: Choose, change or turn off the advisor model
argument-hint: "[model | <cli>:<model> | off]"
---
`
    : ""
}<!-- ${MARKER} -->
Handle the /advisor command. Argument: "${argPlaceholder}"

- If the argument is empty: call the \`advisor_config\` tool with action "list_models". Show the numbered list as a picker (use your ask-the-user or choice tool if you have one; otherwise show the list and wait for the reply). When the user picks, call \`advisor_config\` with action "set" and that model, or action "off" for “No advisor”.
- If the argument is "off": call \`advisor_config\` with action "off".
- Otherwise: call \`advisor_config\` with action "set" and model set to the argument (a trailing effort word such as "high" goes in \`effort\`).

Confirm in one line with the tool's answer, for example “Advisor set to opus”. If the \`advisor_config\` tool is missing, run \`mantrana\` in the shell instead (see \`mantrana help\`).
`;

const tomlCommand = () => `# ${MARKER}
description = "Choose, change or turn off the advisor model"
prompt = """
Handle the /advisor command. Argument: "{{args}}"

- If the argument is empty: call the advisor_config tool with action "list_models", show the numbered list, and wait for the user's pick. Then call advisor_config with action "set" and that model, or action "off" for "No advisor".
- If the argument is "off": call advisor_config with action "off".
- Otherwise: call advisor_config with action "set" and model set to the argument.

Confirm in one line with the tool's answer, for example "Advisor set to gemini-3.5-pro".
"""
`;

/** Every place each agent reads MCP servers, skills and commands from. */
export const TARGETS = {
  "claude-code": {
    detect: () => existsSync(claudeDir()) || existsSync(claudeJson()) || which("claude"),
    mcp: (l, env) => ({
      kind: "json",
      path: claudeJson(),
      keys: ["mcpServers", SERVER_KEY],
      entry: { type: "stdio", command: l.command, args: l.args, env, timeout: TOOL_TIMEOUT_SEC * 1000 },
    }),
    skills: () => [join(claudeDir(), "skills")],
    commands: () => [],
    note: "In Claude Code the skill is the /advisor command. Where Claude Code's built-in /advisor exists it takes precedence; use /mcp__mantrana__advisor or just ask “set the advisor to opus”.",
  },
  codex: {
    detect: () => existsSync(codexHome()) || which("codex"),
    mcp: (l, env) => ({ kind: "toml", path: join(codexHome(), "config.toml"), block: codexBlock(l, env) }),
    skills: () => [sharedSkills()],
    commands: () => [],
    note: "Codex runs skills with $advisor (or pick it from /skills).",
  },
  antigravity: {
    detect: () =>
      existsSync(join(home(), ".gemini", "config")) ||
      existsSync(join(home(), ".gemini", "antigravity-cli")) ||
      which("agy"),
    mcp: (l, env) => ({
      kind: "json",
      path: join(home(), ".gemini", "config", "mcp_config.json"),
      keys: ["mcpServers", SERVER_KEY],
      entry: { command: l.command, args: l.args, env, timeoutSeconds: TOOL_TIMEOUT_SEC },
    }),
    skills: () => [join(home(), ".gemini", "config", "skills")],
    commands: () => [],
  },
  opencode: {
    detect: () => existsSync(opencodeDir()) || which("opencode"),
    mcp: (l, env) => ({
      kind: "json",
      path: opencodeConfig(),
      keys: ["mcp", SERVER_KEY],
      entry: { type: "local", command: [l.command, ...l.args], environment: env, enabled: true },
    }),
    skills: () => [join(opencodeDir(), "skills")],
    commands: () => [{ path: join(opencodeDir(), "commands", "advisor.md"), content: mdCommand("$ARGUMENTS") }],
  },
  "gemini-cli": {
    detect: () => existsSync(join(geminiHome(), ".gemini", "settings.json")) || which("gemini"),
    mcp: (l, env) => ({
      kind: "json",
      path: join(geminiHome(), ".gemini", "settings.json"),
      keys: ["mcpServers", SERVER_KEY],
      entry: { command: l.command, args: l.args, env, timeout: TOOL_TIMEOUT_SEC * 1000 },
    }),
    skills: () => [join(geminiHome(), ".agents", "skills")],
    commands: () => [{ path: join(geminiHome(), ".gemini", "commands", "advisor.toml"), content: tomlCommand() }],
  },
  "qwen-code": {
    detect: () => existsSync(join(home(), ".qwen")) || which("qwen"),
    mcp: (l, env) => ({
      kind: "json",
      path: join(home(), ".qwen", "settings.json"),
      keys: ["mcpServers", SERVER_KEY],
      entry: { command: l.command, args: l.args, env, timeout: TOOL_TIMEOUT_SEC * 1000 },
    }),
    skills: () => [join(home(), ".qwen", "skills")],
    commands: () => [{ path: join(home(), ".qwen", "commands", "advisor.toml"), content: tomlCommand() }],
  },
  copilot: {
    detect: () => existsSync(copilotHome()) || which("copilot"),
    mcp: (l, env) => ({
      kind: "json",
      path: join(copilotHome(), "mcp-config.json"),
      keys: ["mcpServers", SERVER_KEY],
      entry: { type: "stdio", command: l.command, args: l.args, env, tools: ["*"] },
    }),
    skills: () => [join(copilotHome(), "skills"), sharedSkills()],
    commands: () => [],
  },
  cursor: {
    detect: () => existsSync(join(home(), ".cursor")) || which("cursor-agent"),
    mcp: (l, env) => ({
      kind: "json",
      path: join(home(), ".cursor", "mcp.json"),
      keys: ["mcpServers", SERVER_KEY],
      entry: { command: l.command, args: l.args, env },
    }),
    skills: () => [sharedSkills()],
    commands: () => [
      {
        path: join(home(), ".cursor", "commands", "advisor.md"),
        content: mdCommand("the text after /advisor", { frontmatter: false }),
      },
    ],
    note: "Cursor's advisor runs on cursor-agent if it is installed; otherwise set it as <cli>:<model>, e.g. claude:opus.",
  },
};

export const detectHosts = () => HOST_IDS.filter((id) => Boolean(TARGETS[id]?.detect()));

const SKILL_SOURCE = join(PACKAGE_ROOT, "skill", "advisor", "SKILL.md");

const installSkill = (dir, { dryRun, remove }) => {
  const target = join(dir, "advisor");
  const file = join(target, "SKILL.md");
  if (remove) {
    if (!existsSync(file)) return { ok: true, path: target, changed: false, message: "not installed" };
    if (!readFileSync(file, "utf8").includes(MARKER))
      return { ok: false, path: target, message: "skill was not written by mantrana; left alone" };
    if (!dryRun) {
      rmSync(file, { force: true });
      try {
        if (!readdirSync(target).length) rmSync(target, { recursive: true, force: true });
      } catch {
        /* leave the folder */
      }
    }
    return { ok: true, path: target, changed: true, message: dryRun ? "would remove" : "removed" };
  }
  const content = readFileSync(SKILL_SOURCE, "utf8");
  if (existsSync(file)) {
    const current = readFileSync(file, "utf8");
    if (current === content) return { ok: true, path: target, changed: false, message: "already up to date" };
    if (!current.includes(MARKER))
      return { ok: false, path: target, message: "a different “advisor” skill exists; left alone" };
  }
  if (dryRun) return { ok: true, path: target, changed: true, message: "would write" };
  mkdirSync(target, { recursive: true });
  writeFileSync(file, content);
  return { ok: true, path: target, changed: true, message: "written" };
};

const installCommand = ({ path, content }, { dryRun, remove }) => {
  if (remove) {
    if (!existsSync(path)) return { ok: true, path, changed: false, message: "not installed" };
    if (!readFileSync(path, "utf8").includes(MARKER))
      return { ok: false, path, message: "command was not written by mantrana; left alone" };
    if (!dryRun) rmSync(path, { force: true });
    return { ok: true, path, changed: true, message: dryRun ? "would remove" : "removed" };
  }
  if (existsSync(path)) {
    const current = readFileSync(path, "utf8");
    if (current === content) return { ok: true, path, changed: false, message: "already up to date" };
    if (!current.includes(MARKER))
      return { ok: false, path, message: "a different /advisor command exists; left alone" };
  }
  if (dryRun) return { ok: true, path, changed: true, message: "would write" };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return { ok: true, path, changed: true, message: "written" };
};

/**
 * Configure (or with remove=true, unconfigure) one agent.
 * Returns a list of { what, ok, path, message } steps.
 */
export const applyHost = (
  hostId,
  { dryRun = false, remove = false, force = false, skill = true, command = true, launcherMode } = {},
) => {
  const target = TARGETS[hostId];
  if (!target) return [{ what: "host", ok: false, message: `unknown agent ${hostId}` }];
  const l = launcher(launcherMode);
  const env = serverEnv(hostId);
  const mcp = target.mcp(l, env);
  const steps = [];
  const reg =
    mcp.kind === "toml"
      ? editCodexToml({ path: mcp.path, block: mcp.block, remove, force, dryRun })
      : editJson({ path: mcp.path, keys: mcp.keys, entry: mcp.entry, remove, force, dryRun });
  steps.push({ what: "MCP server", ...reg });
  if (skill) {
    const seen = new Set();
    for (const dir of target.skills()) {
      if (seen.has(dir)) continue;
      seen.add(dir);
      // The shared ~/.agents/skills copy serves several agents; keep it while any of them stays configured.
      if (remove && dir === sharedSkills() && otherHostsUseShared(hostId)) {
        steps.push({
          what: "skill",
          ok: true,
          path: join(dir, "advisor"),
          changed: false,
          message: "kept (shared with another configured agent)",
        });
        continue;
      }
      steps.push({ what: "skill", ...installSkill(dir, { dryRun, remove }) });
    }
  }
  if (command)
    for (const c of target.commands())
      steps.push({ what: "/advisor command", ...installCommand(c, { dryRun, remove }) });
  return steps;
};

const otherHostsUseShared = (hostId) =>
  HOST_IDS.filter((h) => h !== hostId && TARGETS[h].skills().includes(sharedSkills())).some((h) => isRegistered(h));

export const isRegistered = (hostId) => {
  const target = TARGETS[hostId];
  if (!target) return false;
  const mcp = target.mcp(launcher(), {});
  try {
    if (mcp.kind === "toml") {
      return existsSync(mcp.path) && readFileSync(mcp.path, "utf8").includes(TOML_BEGIN);
    }
    return looksOurs(getDeep(readConfigObject(mcp.path), mcp.keys));
  } catch {
    return false;
  }
};

/** The registration a user can paste into any other MCP client. */
export const genericRegistration = (hostId = "generic", launcherMode) => {
  const l = launcher(launcherMode);
  return { mcpServers: { [SERVER_KEY]: { command: l.command, args: l.args, env: { MANTRANA_HOST: hostId } } } };
};

export const hostLabel = (id) => HOSTS[id]?.label ?? id;
