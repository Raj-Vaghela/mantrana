import { spawn } from "node:child_process";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";

export const IS_WINDOWS = process.platform === "win32";

/** Home directory, overridable for tests. */
export const home = () => process.env.MANTRANA_TEST_HOME || homedir();

/** Where mantrana keeps its own config, logs and last advice. */
export const stateDir = () => process.env.MANTRANA_HOME || join(home(), ".mantrana");

export const ensureDir = (dir) => {
  mkdirSync(dir, { recursive: true });
  return dir;
};

/** Create a folder only this user can read, and tighten it if it already exists. */
const ensurePrivateDir = (dir) => {
  ensureDir(dir);
  if (!IS_WINDOWS) {
    try {
      chmodSync(dir, 0o700);
    } catch {
      /* not ours to change (e.g. MANTRANA_HOME points at someone else's folder) */
    }
  }
  return dir;
};

/** mantrana's own folder. It holds the last advice and logs, so it is private. */
export const ensureStateDir = () => ensurePrivateDir(stateDir());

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

/**
 * Write a file atomically (temp file + rename). An existing file keeps its
 * permissions (agent configs such as ~/.claude.json are often 0600), and a
 * symlinked config, as dotfile managers make, is written through to its
 * target rather than replaced by a plain file. New files are private.
 */
export const writeFileAtomic = (path, content) => {
  let target = path;
  let mode = 0o600;
  try {
    target = realpathSync(path);
    mode = statSync(target).mode & 0o777;
  } catch {
    /* a new file */
  }
  ensureDir(dirname(target));
  const tmp = `${target}.mantrana.${process.pid}.tmp`;
  writeFileSync(tmp, content, { mode });
  // writeFileSync applies the umask and leaves a leftover temp file's mode alone.
  chmodSync(tmp, mode);
  renameSync(tmp, target);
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

/** Quote one argument for cmd.exe (used only for .cmd/.bat shims on Windows). */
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
      shell = true;
      command = quoteForCmd(cmd);
      finalArgs = args.map(quoteForCmd);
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

/**
 * The working folder for advisor runs and model listing: ~/.mantrana/run.
 * Agent CLIs load project config (MCP servers, hooks, AGENTS.md, CLAUDE.md)
 * from their working folder and its parents, so it must not be anywhere other
 * users can write, such as a shared /tmp.
 */
export const scratchDir = () => {
  ensureStateDir();
  return ensurePrivateDir(join(stateDir(), "run"));
};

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
