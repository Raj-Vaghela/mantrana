// A stand-in for the coding CLIs. It mimics each CLI's headless output format
// and records argv and stdin so tests can check exactly what was sent.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

const [name, ...argv] = process.argv.slice(2);
const mode = process.env.FAKE_MODE || "ok";
const stdin = process.stdin.isTTY ? "" : readFileSync(0, "utf8");
if (process.env.FAKE_LOG) {
  appendFileSync(
    process.env.FAKE_LOG,
    `${JSON.stringify({ name, argv, stdin, cwd: process.cwd(), depth: process.env.MANTRANA_DEPTH })}\n`,
  );
}

const flag = (f) => {
  const i = argv.indexOf(f);
  return i >= 0 ? argv[i + 1] : undefined;
};
const prompt = stdin || flag("-p") || argv[argv.length - 1] || "";
const model = flag("--model") || flag("-m") || "?";
const answer =
  mode === "decline"
    ? "DECLINE: nothing to add at this point."
    : `Assessment: approach is sound (model=${model}).\n1. Run the failing test again with -v.\n2. Check src/app.js line 42.\n[prompt-chars=${prompt.length}] [has-transcript=${prompt.includes("<transcript source=")}] [saw-marker=${prompt.includes("MARKER_TOOL_RESULT")}]`;

if (mode === "sleep") await new Promise((r) => setTimeout(r, 30_000));
if (mode === "auth") {
  process.stderr.write("Error: not logged in. Please run /login.\n");
  process.exit(1);
}

// Gemini CLI 0.73 refuses headless runs in an untrusted folder unless told to trust it.
if (name === "gemini" && argv.includes("-p") && process.env.GEMINI_CLI_TRUST_WORKSPACE !== "true") {
  process.stderr.write(
    "Gemini CLI is not running in a trusted directory. To proceed, either use `--skip-trust`, set the `GEMINI_CLI_TRUST_WORKSPACE=true` environment variable, or trust this directory in interactive mode.\n",
  );
  process.exit(1);
}

switch (name) {
  case "claude": {
    if (mode === "reject-flag" && argv.includes("--tools")) {
      process.stderr.write("error: unknown option '--tools'\n");
      process.exit(1);
    }
    process.stdout.write(
      JSON.stringify({ type: "result", subtype: "success", is_error: false, result: answer, total_cost_usd: 0.01 }),
    );
    break;
  }
  case "codex": {
    if (argv[0] === "debug" && argv[1] === "models") {
      process.stdout.write(
        JSON.stringify({
          models: [
            {
              slug: "gpt-6.2-sol",
              display_name: "GPT-6.2-Sol",
              visibility: "list",
              supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }],
            },
            { slug: "gpt-hidden", display_name: "Hidden", visibility: "hide" },
          ],
        }),
      );
      break;
    }
    const out = flag("--output-last-message");
    if (out) writeFileSync(out, answer);
    process.stderr.write("codex progress output\n");
    break;
  }
  case "opencode": {
    if (argv[0] === "models") {
      process.stdout.write("opencode/big-pickle\nanthropic/claude-opus-5-5\nopenai/gpt-6.2-sol\n");
      break;
    }
    if (argv[0] === "session" && argv[1] === "list") {
      process.stdout.write(
        JSON.stringify([{ id: "ses_abc", directory: process.cwd(), time: { updated: Date.now() } }]),
      );
      break;
    }
    if (argv[0] === "export") {
      process.stdout.write(
        JSON.stringify({
          info: { id: argv[1] },
          messages: [
            { info: { role: "user" }, parts: [{ type: "text", text: "Fix the login bug" }] },
            {
              info: { role: "assistant" },
              parts: [
                { type: "reasoning", text: "secret thoughts" },
                {
                  type: "tool",
                  tool: "bash",
                  state: {
                    input: { command: "npm test" },
                    output: "MARKER_TOOL_RESULT 3 failing",
                    status: "completed",
                  },
                },
                { type: "text", text: "Tests fail in auth.spec.ts" },
              ],
            },
          ],
        }),
      );
      break;
    }
    if (argv[0] === "run") {
      process.stdout.write(`${JSON.stringify({ type: "step_start", part: {} })}\n`);
      process.stdout.write(`${JSON.stringify({ type: "text", part: { text: answer, time: { end: 1 } } })}\n`);
      break;
    }
    break;
  }
  case "agy": {
    if (argv[0] === "models") {
      process.stdout.write(
        "Available models:\n  gemini-4-pro-high    Gemini 4 Pro (High)\n  claude-opus-5-5      Claude Opus 5.5\n",
      );
      break;
    }
    if (mode === "silent") break;
    process.stdout.write(JSON.stringify({ conversation_id: "c1", status: "SUCCESS", response: answer, num_turns: 1 }));
    break;
  }
  case "gemini":
  case "qwen": {
    if (argv[0] === "models") {
      process.stdout.write(JSON.stringify([{ id: "gemini-3.5-pro" }, { id: "gemini-3.5-flash" }]));
      break;
    }
    process.stdout.write(JSON.stringify({ response: answer, stats: {} }));
    break;
  }
  case "copilot": {
    if (argv[0] === "help" && argv[1] === "config") {
      process.stdout.write(
        '  `model`: AI model to use\n    - "claude-sonnet-5.5"\n    - "gpt-6.2-sol"\n\n  `other`: x\n',
      );
      break;
    }
    process.stdout.write(answer);
    break;
  }
  default:
    process.stderr.write(`fake cli: unknown ${name}\n`);
    process.exit(2);
}
