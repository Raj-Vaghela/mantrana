import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { ADAPTER_IDS, findBin, listModels } from "./adapters/index.js";
import { consult, describeSetting } from "./advisor.js";
import { configPath } from "./config.js";
import { detectHost, HOST_IDS, HOSTS, normalizeHost } from "./hosts.js";
import {
  applyHost,
  detectHosts,
  genericRegistration,
  hostLabel,
  isRegistered,
  launcher,
  TARGETS,
} from "./install/index.js";
import { modelsText, runMcpServer, setModel, statusText } from "./mcp.js";
import { VERSION } from "./version.js";

const HELP = `mantrana ${VERSION}
Claude Code's advisor, for any coding agent: a second model your agent consults
before committing to an approach, when stuck, and before calling a task done.

Setup
  mantrana setup                 pick agents interactively and register the advisor
  mantrana setup --host codex,opencode --yes
  mantrana setup --all --yes     every agent detected on this computer
  mantrana uninstall [--host …]  remove registrations, skills and commands
  mantrana doctor                check registrations, CLIs and settings
  mantrana print-config          MCP JSON for any other client

Advisor settings (the same as /advisor inside an agent)
  mantrana status  [--host <agent>]
  mantrana models  [--host <agent>] [--cli <cli>] [--filter <text>]
  mantrana set <model> [--effort high] [--host <agent>]
  mantrana off     [--host <agent>]

Consult by hand
  mantrana ask "question" [--host <agent>] [--context-file brief.md]

Server
  mantrana mcp                   run the MCP server (agents start this)

Agents: ${HOST_IDS.join(", ")}
CLIs that can run an advisor: ${ADAPTER_IDS.join(", ")}
Run the advisor on another CLI with <cli>:<model>, e.g. set codex:gpt-6.2-sol --host antigravity.

Options for setup/uninstall: --dry-run  --force  --no-skill  --no-command  --launcher node|npx  --model <m>  --json
Environment: MANTRANA_MODEL (per-session override, like --advisor), MANTRANA_EFFORT,
MANTRANA_TIMEOUT_SEC (default 600), MANTRANA_DISABLE=1, MANTRANA_CLI_<NAME>=/path/to/cli`;

const parseArgs = (argv) => {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const [k, inline] = a.slice(2).split("=", 2);
      if (inline !== undefined) args[k] = inline;
      else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) args[k] = argv[++i];
      else args[k] = true;
    } else args._.push(a);
  }
  return args;
};

const resolveHostArg = (args, { required = true } = {}) => {
  if (args.host && args.host !== true) {
    if (args.host === "all" || args.host === "*") return "*";
    const h = normalizeHost(args.host);
    if (!h) throw new Error(`Unknown agent “${args.host}”. Use one of: ${HOST_IDS.join(", ")}`);
    return h;
  }
  const detected = detectHost();
  if (detected !== "generic" || !required) return detected;
  throw new Error(`Which agent? Pass --host <${HOST_IDS.join("|")}>.`);
};

const out = (s) => process.stdout.write(`${s}\n`);

const printSteps = (hostId, steps) => {
  out(`\n${hostLabel(hostId)}`);
  for (const s of steps) {
    const icon = !s.ok ? "✗" : s.changed ? "✓" : "·";
    out(
      `  ${icon} ${s.what}: ${s.message}${s.path ? `  (${s.path})` : ""}${s.backup ? `\n      backup: ${s.backup}` : ""}`,
    );
  }
};

const ask = async (question) => {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
};

const chooseHosts = async (args) => {
  if (args.all) return detectHosts();
  if (args.host && args.host !== true) {
    return String(args.host)
      .split(",")
      .map((h) => {
        const id = normalizeHost(h);
        if (!id || id === "generic") throw new Error(`Unknown agent “${h}”. Use: ${HOST_IDS.join(", ")}`);
        return id;
      });
  }
  const detected = new Set(detectHosts());
  if (!process.stdin.isTTY || args.yes) return [...detected];
  out("Which agents should get the advisor?\n");
  HOST_IDS.forEach((id, i) => {
    const mark = detected.has(id) ? "[x]" : "[ ]";
    const reg = isRegistered(id) ? " (already registered)" : "";
    out(`  ${mark} ${i + 1}. ${HOSTS[id].label}${detected.has(id) ? " — detected" : ""}${reg}`);
  });
  const answer = await ask(`\nNumbers separated by commas (Enter = detected ones): `);
  if (!answer) return [...detected];
  return answer
    .split(/[\s,]+/)
    .map((n) => HOST_IDS[Number(n) - 1])
    .filter(Boolean);
};

const cmdSetup = async (args, remove = false) => {
  const hosts = await chooseHosts(args);
  if (!hosts.length) {
    out("No agents selected. Use --host <agent> or --all.");
    return 1;
  }
  const opts = {
    force: Boolean(args.force),
    skill: !args["no-skill"],
    command: !args["no-command"],
    launcherMode: args.launcher,
    remove,
  };
  const plan = hosts.map((h) => ({ host: h, steps: applyHost(h, { ...opts, dryRun: true }) }));
  if (args.json && args["dry-run"]) {
    out(JSON.stringify({ launcher: launcher(args.launcher), plan }, null, 2));
    return 0;
  }
  if (!args.json) {
    const l = launcher(args.launcher);
    out(
      `${remove ? "Removal" : "Setup"} plan${remove ? "" : ` — agents will start: ${l.command} ${l.args.join(" ")}`}`,
    );
    for (const p of plan) printSteps(p.host, p.steps);
  }
  if (args["dry-run"]) return 0;
  if (process.stdin.isTTY && !args.yes) {
    const ok = await ask(`\nApply these changes? Existing files are backed up first. [y/N] `);
    if (!/^y(es)?$/i.test(ok)) {
      out("Nothing changed.");
      return 1;
    }
  }
  const results = hosts.map((h) => ({ host: h, steps: applyHost(h, opts) }));
  let failed = false;
  for (const r of results) {
    if (r.steps.some((s) => !s.ok)) failed = true;
    if (!args.json) printSteps(r.host, r.steps);
  }
  if (!remove && args.model && args.model !== true) {
    for (const h of hosts) {
      const r = await setModel(h, args.model, args.effort);
      if (!args.json) out(`  ${hostLabel(h)}: ${r.text}`);
    }
  }
  if (args.json) out(JSON.stringify({ results }, null, 2));
  else if (!remove) {
    out("\nDone. Restart each agent, then run /advisor in it to pick the advisor model.");
    for (const h of hosts) if (TARGETS[h].note) out(`  · ${hostLabel(h)}: ${TARGETS[h].note}`);
    out(`  · How to run /advisor in each: ${hosts.map((h) => `${hostLabel(h)} → ${HOSTS[h].invoke}`).join("; ")}`);
  } else out("\nDone. Restart the agents to unload the advisor.");
  return failed ? 1 : 0;
};

const cmdDoctor = async () => {
  const l = launcher();
  out(`mantrana ${VERSION}`);
  out(`config: ${configPath()}`);
  out(`launcher: ${l.command} ${l.args.join(" ")}\n`);
  for (const id of HOST_IDS) {
    const registered = isRegistered(id);
    const detected = Boolean(TARGETS[id].detect());
    if (!registered && !detected) continue;
    const s = describeSetting(id);
    const cli = HOSTS[id].cli;
    const bin = cli ? findBin(cli) : null;
    out(`${HOSTS[id].label}`);
    out(`  registered: ${registered ? "yes" : `no — run: mantrana setup --host ${id}`}`);
    out(`  own CLI:    ${cli ? (bin ? `${cli} → ${bin}` : `${cli} not found on PATH`) : "none (use <cli>:<model>)"}`);
    out(`  advisor:    ${s.model ? `${s.display} (${s.source})` : "off"}`);
    if (s.model && s.cli && !findBin(s.cli)) out(`  warning:    advisor CLI ${s.cli} is not on PATH`);
    out(`  transcript: ${HOSTS[id].transcript ? "read automatically" : "not readable; the agent sends a brief"}`);
  }
  return 0;
};

const readStdin = async () => {
  if (process.stdin.isTTY) return "";
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
};

export const main = async (argv) => {
  const args = parseArgs(argv);
  const cmd = args._[0] ?? (args.version || args.v ? "version" : args.help || args.h ? "help" : undefined);
  try {
    switch (cmd) {
      case "mcp":
      case "serve":
        runMcpServer();
        return null;
      case "setup":
      case "install":
        return await cmdSetup(args);
      case "uninstall":
      case "remove":
        return await cmdSetup(args, true);
      case "doctor":
        return await cmdDoctor();
      case "status":
        out(statusText(resolveHostArg(args)));
        return 0;
      case "models": {
        const host = resolveHostArg(args, { required: !args.cli });
        if (args.json) {
          const cli = args.cli && args.cli !== true ? args.cli : HOSTS[host === "*" ? "generic" : host].cli;
          out(JSON.stringify(await listModels(cli), null, 2));
        } else
          out(
            await modelsText(
              host === "*" ? "generic" : host,
              args.cli && args.cli !== true ? args.cli : undefined,
              args.filter && args.filter !== true ? args.filter : undefined,
            ),
          );
        return 0;
      }
      case "set": {
        const model = args._.slice(1).join(" ").trim();
        if (!model) throw new Error("Usage: mantrana set <model> [--host <agent>] [--effort <level>]");
        const host = resolveHostArg(args);
        const r = await setModel(host, model, args.effort && args.effort !== true ? args.effort : undefined);
        out(r.text);
        return r.ok ? 0 : 1;
      }
      case "off": {
        const r = await setModel(resolveHostArg(args), null);
        out(r.text);
        return 0;
      }
      case "ask": {
        const host = resolveHostArg(args);
        const question = args._.slice(1).join(" ");
        const context =
          args["context-file"] && args["context-file"] !== true
            ? readFileSync(args["context-file"], "utf8")
            : await readStdin();
        const r = await consult({ hostId: host, question, context, phase: args.phase });
        out(r.header ? `${r.header}\n\n${r.text}` : r.text);
        return r.status === "reviewed" || r.status === "declined" ? 0 : 1;
      }
      case "print-config":
        out(
          JSON.stringify(
            genericRegistration(
              args.host && args.host !== true ? (normalizeHost(args.host) ?? "generic") : "generic",
              args.launcher,
            ),
            null,
            2,
          ),
        );
        return 0;
      case "version":
      case "--version":
      case "-v":
        out(VERSION);
        return 0;
      case undefined:
      case "help":
      case "--help":
      case "-h":
        out(HELP);
        return 0;
      default:
        if (args.version) {
          out(VERSION);
          return 0;
        }
        out(`Unknown command “${cmd}”.\n\n${HELP}`);
        return 1;
    }
  } catch (error) {
    process.stderr.write(`mantrana: ${error.message}\n`);
    return 1;
  }
};
