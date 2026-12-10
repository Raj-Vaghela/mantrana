// Packs mantrana, then runs the tarball through npx the way users will (`npx mantrana …`),
// against a throwaway home: setup --dry-run, setup, status, doctor, the MCP handshake and
// uninstall. Catches files missing from the package and launcher mistakes. Run: npm run test:pack
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WIN = process.platform === "win32";
const { version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const tmp = mkdtempSync(join(tmpdir(), "mantrana-pack-"));
const home = join(tmp, "home");
const work = join(home, "project");
mkdirSync(work, { recursive: true });

const env = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  MANTRANA_TEST_HOME: home,
  MANTRANA_HOME: join(home, ".mantrana"),
  XDG_CONFIG_HOME: join(home, ".config"),
  npm_config_cache: join(tmp, "npm-cache"),
  npm_config_update_notifier: "false",
};

// npm and npx are .cmd files on Windows, which need a shell.
const quote = (a) => (WIN && /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args.map(quote), {
    cwd: work,
    env,
    encoding: "utf8",
    shell: WIN,
    timeout: 180_000,
    ...opts,
  });
  assert.equal(r.status, 0, `${cmd} ${args.join(" ")} exited ${r.status}\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
};

try {
  const [packed] = JSON.parse(run("npm", ["pack", "--json", "--pack-destination", tmp], { cwd: ROOT }));
  const tarball = join(tmp, packed.filename);
  const files = packed.files.map((f) => f.path);
  for (const f of ["cli/mantrana.js", "src/mcp.js", "skill/advisor/SKILL.md", "server.json", "README.md", "LICENSE"]) {
    assert.ok(files.includes(f), `${f} is missing from the package`);
  }
  const mantrana = (...args) => run("npx", ["-y", "-p", tarball, "mantrana", ...args]);

  assert.equal(mantrana("--version").trim(), version);

  const claudeJson = join(home, ".claude.json");
  const before = JSON.stringify({ numStartups: 3, mcpServers: { other: { command: "x" } } });
  writeFileSync(claudeJson, before);
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(join(home, ".codex", "config.toml"), '[mcp_servers.other]\ncommand = "x"\n');

  mantrana("setup", "--host", "claude-code,codex", "--dry-run");
  assert.equal(readFileSync(claudeJson, "utf8"), before, "--dry-run changed a file");

  mantrana("setup", "--host", "claude-code,codex", "--yes");
  const claude = JSON.parse(readFileSync(claudeJson, "utf8"));
  assert.equal(claude.numStartups, 3);
  assert.ok(claude.mcpServers.other, "setup dropped an unrelated server");
  // Run from npx's cache, setup registers npx with this exact version, not the cache path.
  assert.equal(claude.mcpServers.mantrana.command, "npx");
  assert.deepEqual(claude.mcpServers.mantrana.args, ["-y", `mantrana@${version}`, "mcp"]);
  const toml = readFileSync(join(home, ".codex", "config.toml"), "utf8");
  assert.match(toml, /\[mcp_servers\.other\]/);
  assert.match(toml, /\[mcp_servers\.mantrana\]/);
  readFileSync(join(home, ".claude", "skills", "advisor", "SKILL.md"), "utf8");

  assert.match(mantrana("status", "--host", "codex"), /Advisor: off for Codex/);
  assert.match(mantrana("doctor"), /registered: yes/);

  const init = {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {} },
  };
  const list = { jsonrpc: "2.0", id: 2, method: "tools/list" };
  const replies = run("npx", ["-y", "-p", tarball, "mantrana", "mcp"], {
    input: `${JSON.stringify(init)}\n${JSON.stringify(list)}\n`,
    env: { ...env, MANTRANA_HOST: "codex" },
  })
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.equal(replies.find((m) => m.id === 1)?.result?.serverInfo?.name, "mantrana");
  assert.deepEqual(
    replies.find((m) => m.id === 2)?.result?.tools.map((t) => t.name),
    ["advisor", "advisor_config"],
  );

  mantrana("uninstall", "--host", "claude-code,codex", "--yes");
  const after = JSON.parse(readFileSync(claudeJson, "utf8"));
  assert.equal(after.mcpServers.mantrana, undefined);
  assert.ok(after.mcpServers.other);
  assert.doesNotMatch(readFileSync(join(home, ".codex", "config.toml"), "utf8"), /mantrana/);

  console.log(`ok: ${packed.filename} (${files.length} files) works through npx`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
