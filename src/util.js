import { spawn } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, win32 } from "node:path";

export const IS_WINDOWS = process.platform === "win32";

/** Home directory, overridable for tests. */
export const home = () => process.env.MANTRANA_TEST_HOME || homedir();

/** Where mantrana keeps its own config, logs and last advice. */
export const stateDir = () => process.env.MANTRANA_HOME || join(home(), ".mantrana");

export const ensureDir = (dir) => {
  mkdirSync(dir, { recursive: true });
  return dir;
};

export const readJson = (path, fallback = undefined) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
};

/** Strip // and /* *\/ comments and trailing commas so JSONC files parse. */
export const parseJsonc = (text) => {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];
    if (inString) {
      out += c;
      if (c === "\\") {
        out += next ?? "";
        i++;
      } else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
    } else out += c;
  }
  out = out.replace(/,(\s*[}\]])/g, "$1");
  return JSON.parse(out);
};

/** Write a file atomically (temp file + rename). */
export const writeFileAtomic = (path, content) => {
  ensureDir(dirname(path));
  const tmp = `${path}.mantrana.${process.pid}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, path);
};

/** Keep the first backup forever, plus a timestamped one per change. */
export const backupFile = (path) => {
  if (!existsSync(path)) return null;
  const first = `${path}.mantrana.backup`;
  if (!existsSync(first)) {
    copyFileSync(path, first);
    return first;
  }
  const stamped = `${path}.mantrana.${new Date().toISOString().replace(/[:.]/g, "-")}.backup`;
  copyFileSync(path, stamped);
  return stamped;
};

export const mtimeMs = (path) => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
};

/** Read the last `bytes` of a file (used to match the in-flight tool call). */
export const readTail = (path, bytes = 256 * 1024) => {
  let fd;
  try {
    const size = statSync(path).size;
    const start = Math.max(0, size - bytes);
    const length = size - start;
    const buf = Buffer.alloc(length);
    fd = openSync(path, "r");
    readSync(fd, buf, 0, length, start);
    return buf.toString("utf8");
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
};

/** Locate an executable on PATH (honours PATHEXT on Windows). */
export const which = (bin) => {
  if (!bin) return null;
  if (bin.includes("/") || bin.includes("\\")) return existsSync(bin) ? bin : null;
  const exts = IS_WINDOWS ? (process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM").split(";").concat([""]) : [""];
  // GUI-launched editors often start MCP servers with a minimal PATH, so also
  // look where setup found things and where CLIs are commonly installed.
  const extraDirs = [
    ...(process.env.MANTRANA_EXTRA_PATH || "").split(delimiter),
    dirname(process.execPath),
    join(home(), ".local", "bin"),
    join(home(), ".npm-global", "bin"),
    join(home(), ".opencode", "bin"),
    join(home(), ".bun", "bin"),
    ...(IS_WINDOWS && process.env.APPDATA ? [join(process.env.APPDATA, "npm")] : []),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  const dirs = (process.env.PATH || "").split(delimiter).concat(extraDirs);
  for (const dir of dirs) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = join(dir, bin + ext);
      try {
        if (statSync(candidate).isFile()) return candidate;
      } catch {
        /* keep looking */
      }
    }
  }
  return null;
};

export const stripAnsi = (s) =>
  String(s).replace(
    // biome-ignore lint/suspicious/noControlCharactersInRegex: matching terminal escape codes is the point
    /[\u001b\u009b][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g,
    "",
  );

/**
 * npm installs each CLI on Windows as a .cmd shim. Running one goes through cmd.exe, which ends
 * an argument at its first newline and parses quotes and & | < > a second time inside the shim.
 * So read the shim and run what it runs: `node <script>` or the CLI's own .exe. Handles the shim
 * formats npm has written (cmd-shim 2 to 7). Returns { node, cmd, args } (node: true means the
 * shim runs its script with Node), or null for any other .cmd file.
 */
export const parseCmdShim = (text, shimPath) => {
  const src = String(text);
  const line = src
    .split(/\r?\n/)
    .reverse()
    .find((l) => /%\*\s*$/.test(l));
  if (!line) return null;
  const dir = win32.dirname(shimPath);
  const own = /^(%~dp0|%dp0%)\\?/i;
  const expand = (t) => (own.test(t) ? win32.normalize(`${dir}\\${t.replace(own, "")}`) : t);
  // cmd-shim 5+ writes `endLocal & … & "%_prog%" …`: the command is what follows the last `&`.
  const command = line
    .slice(line.lastIndexOf("&") + 1)
    .replace(/%\*\s*$/, "")
    .trim();
  const [prog, ...rest] = [...command.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
  const args = rest.map(expand);
  if (!prog || args.some((a) => a.includes("%"))) return null;
  const runsNode =
    (prog === "%_prog%" && /SET "_prog=node"/i.test(src)) ||
    /^node(\.exe)?$/i.test(prog) ||
    (own.test(prog) && /^node\.exe$/i.test(prog.replace(own, "")));
  if (runsNode) return { node: true, cmd: win32.join(dir, "node.exe"), args };
  if (own.test(prog) && /\.exe$/i.test(prog)) return { node: false, cmd: expand(prog), args };
  return null;
};

const resolveCmdShim = (path) => {
  let shim;
  try {
    shim = parseCmdShim(readFileSync(path, "utf8"), path);
  } catch {
    return null;
  }
  if (!shim) return null;
  if (!shim.node) return existsSync(shim.cmd) ? { cmd: shim.cmd, args: shim.args } : null;
  // Same order as the shim: node.exe next to it, then node on PATH, then the Node running mantrana.
  const node = existsSync(shim.cmd) ? shim.cmd : (which("node") ?? process.execPath);
  return { cmd: node, args: shim.args };
};

/** Quote one argument for cmd.exe (for .cmd/.bat files that aren't npm shims). */
const quoteForCmd = (arg) => {
  const s = String(arg);
  if (s === "") return '""';
  let q = s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1");
  q = `"${q}"`;
  return q.replace(/[()%!^"<>&|]/g, "^$&");
};

/**
 * Run a process with optional stdin, a hard timeout and an abort signal.
 * Never rejects: errors are reported in the result.
 */
export const runProcess = ({
  cmd,
  args = [],
  stdin,
  cwd,
  env,
  timeoutMs = 600_000,
  signal,
  maxBuffer = 32 * 1024 * 1024,
}) =>
  new Promise((resolve) => {
    let command = cmd;
    let finalArgs = args;
    let shell = false;
    if (IS_WINDOWS && /\.(cmd|bat)$/i.test(cmd)) {
      const shim = resolveCmdShim(cmd);
      if (shim) {
        command = shim.cmd;
        finalArgs = [...shim.args, ...args];
      } else {
        shell = true;
        command = quoteForCmd(cmd);
        finalArgs = args.map(quoteForCmd);
      }
    }
    let child;
    const started = Date.now();
    try {
      child = spawn(command, finalArgs, {
        cwd,
        env: { ...process.env, ...env },
        shell,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      resolve({ code: null, stdout: "", stderr: "", error, durationMs: 0 });
      return;
    }
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    let settled = false;
    const kill = () => {
      // On Windows, killing a process leaves its children running (a CLI's Node wrapper, or
      // cmd.exe's child), so end the whole tree.
      if (IS_WINDOWS && child.pid) {
        const tk = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        tk.on("error", () => child.kill());
        return;
      }
      try {
        child.kill("SIGTERM");
        setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            /* already gone */
          }
        }, 3000).unref();
      } catch {
        /* already gone */
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    const onAbort = () => {
      aborted = true;
      kill();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (d) => {
      if (stdout.length < maxBuffer) stdout += d;
    });
    child.stderr.on("data", (d) => {
      if (stderr.length < maxBuffer) stderr += d;
    });
    const finish = (code, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve({
        code,
        stdout,
        stderr,
        error,
        timedOut,
        aborted,
        durationMs: Date.now() - started,
      });
    };
    child.on("error", (error) => finish(null, error));
    child.on("close", (code) => finish(code));
    child.stdin.on("error", () => {
      /* child closed stdin early; output still matters */
    });
    if (stdin !== undefined && stdin !== null) child.stdin.end(stdin);
    else child.stdin.end();
  });

/** A private, empty working directory for advisor runs. */
export const scratchDir = () => ensureDir(join(tmpdir(), "mantrana-run"));

export const truncateMiddle = (text, max) => {
  const s = String(text ?? "");
  if (s.length <= max) return s;
  const head = Math.floor(max * 0.6);
  const tail = max - head;
  return `${s.slice(0, head)}\n[… ${s.length - max} characters omitted …]\n${s.slice(-tail)}`;
};

export const formatDuration = (ms) => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
};
