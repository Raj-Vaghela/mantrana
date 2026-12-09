import { join } from "node:path";
import { HOSTS, normalizeHost } from "./hosts.js";
import { mtimeMs, readJson, stateDir, writeFileAtomic } from "./util.js";

export const configPath = () => join(stateDir(), "config.json");

export const DEFAULTS = {
  timeoutSec: 600,
  maxContextChars: 400_000,
};

export const loadConfig = () => {
  const raw = readJson(configPath(), {});
  return {
    version: 1,
    hosts: {},
    ...DEFAULTS,
    ...(raw && typeof raw === "object" ? raw : {}),
  };
};

export const saveConfig = (config) => {
  writeFileAtomic(configPath(), `${JSON.stringify(config, null, 2)}\n`);
};

export const configMtime = () => mtimeMs(configPath());

export const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];

/**
 * Split "codex:gpt-6.2-sol" into { cli: "codex", model: "gpt-6.2-sol" }.
 * A bare model runs on the host's own CLI. A prefix only counts when it names
 * a known adapter, so OpenCode ids such as "bedrock/foo:0" stay intact.
 */
export const parseModelSpec = (spec, hostCli, adapterIds) => {
  const text = String(spec ?? "").trim();
  if (!text) return null;
  const colon = text.indexOf(":");
  if (colon > 0) {
    const prefix = text.slice(0, colon).toLowerCase();
    const aliases = { "claude-code": "claude", cursor: "cursor-agent", antigravity: "agy" };
    const cli = aliases[prefix] ?? prefix;
    if (adapterIds.includes(cli)) {
      return { cli, model: text.slice(colon + 1).trim(), explicitCli: true };
    }
  }
  return { cli: hostCli, model: text, explicitCli: false };
};

/**
 * The advisor setting in force for a host. Like Claude Code, a per-session
 * override (MANTRANA_MODEL, the equivalent of --advisor) beats the saved
 * default, and MANTRANA_DISABLE=1 turns the tool off entirely.
 */
export const resolveSetting = (hostId, env = process.env) => {
  const host = normalizeHost(hostId) ?? "generic";
  if (env.MANTRANA_DISABLE === "1") {
    return { host, model: null, effort: null, source: "disabled" };
  }
  const config = loadConfig();
  if (env.MANTRANA_MODEL) {
    const off = /^(off|none)$/i.test(env.MANTRANA_MODEL.trim());
    return {
      host,
      model: off ? null : env.MANTRANA_MODEL.trim(),
      effort: env.MANTRANA_EFFORT || config.hosts?.[host]?.effort || null,
      source: "session (MANTRANA_MODEL)",
    };
  }
  const saved = config.hosts?.[host] ?? config.hosts?.["*"];
  return {
    host,
    model: saved?.model ?? null,
    effort: env.MANTRANA_EFFORT || saved?.effort || null,
    source: saved?.model ? "saved" : "unset",
  };
};

export const setHostModel = (hostId, model, effort) => {
  const host = normalizeHost(hostId) ?? "generic";
  const config = loadConfig();
  config.hosts = config.hosts ?? {};
  if (!model) {
    delete config.hosts[host];
  } else {
    config.hosts[host] = { model, ...(effort ? { effort } : {}) };
  }
  saveConfig(config);
  return config.hosts[host] ?? null;
};

export const hostCli = (hostId) => HOSTS[normalizeHost(hostId) ?? "generic"]?.cli ?? null;
