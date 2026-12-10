import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ADAPTER_IDS, ADAPTERS, findBin, runAdvisorCli } from "./adapters/index.js";
import { DEFAULTS, loadConfig, parseModelSpec, resolveSetting } from "./config.js";
import { HOSTS } from "./hosts.js";
import { ADVISOR_SYSTEM_PROMPT, buildAdvisorPrompt } from "./prompt.js";
import { canReadTranscript, readTranscript, renderTranscript } from "./transcripts/index.js";
import { ensureDir, formatDuration, stateDir } from "./util.js";

/** Linux caps a single argv string at 128 KiB, so CLIs that take the prompt as an argument get a smaller budget. */
const ARG_PROMPT_BUDGET = 100_000;

export const describeSetting = (hostId, env = process.env) => {
  const setting = resolveSetting(hostId, env);
  const host = HOSTS[setting.host];
  if (!setting.model) return { ...setting, on: false, hostLabel: host.label };
  const spec = parseModelSpec(setting.model, host.cli, ADAPTER_IDS);
  const cli = spec?.cli ?? null;
  const transcript = cli && host.transcript && canReadTranscript(host.transcript);
  return {
    ...setting,
    on: Boolean(spec?.cli),
    hostLabel: host.label,
    cli,
    cliLabel: cli ? ADAPTERS[cli]?.label : null,
    advisorModel: spec?.model ?? null,
    display: spec ? (spec.explicitCli ? `${spec.cli}:${spec.model}` : spec.model) : null,
    seesTranscript: Boolean(transcript),
    bestEffort: Boolean(host.bestEffort),
  };
};

const log = (entry) => {
  try {
    const dir = ensureDir(join(stateDir(), "logs"));
    appendFileSync(join(dir, "advisor.jsonl"), `${JSON.stringify({ time: new Date().toISOString(), ...entry })}\n`);
  } catch {
    /* logging is best effort */
  }
};

const saveLastAdvice = (text) => {
  try {
    ensureDir(stateDir());
    writeFileSync(join(stateDir(), "last-advice.md"), text);
  } catch {
    /* best effort */
  }
};

/**
 * Consult the advisor. Always resolves to
 * { status: "reviewed" | "declined" | "unavailable" | "off", text, ... }.
 */
export const consult = async ({ hostId, question, context, phase, cwd = process.cwd(), signal, env = process.env }) => {
  const started = Date.now();
  if (Number(env.MANTRANA_DEPTH || 0) >= 1) {
    return {
      status: "declined",
      text: "Advisor declined to advise on this request: nested advisor calls are disabled.",
    };
  }
  const setting = describeSetting(hostId, env);
  if (!setting.model) {
    return {
      status: "off",
      text:
        setting.source === "disabled"
          ? "The advisor is disabled (MANTRANA_DISABLE=1)."
          : `The advisor is off for ${setting.hostLabel}. The user can turn it on with ${HOSTS[setting.host].invoke} (or \`mantrana set <model> --host ${setting.host}\`).`,
    };
  }
  if (!setting.cli) {
    return {
      status: "unavailable",
      code: "no_cli",
      text: `Advisor unavailable (no_cli): ${setting.hostLabel} has no headless CLI. Set the advisor as <cli>:<model>, for example claude:opus or codex:gpt-6.2-sol.`,
    };
  }
  const config = loadConfig();
  const timeoutSec = Number(env.MANTRANA_TIMEOUT_SEC || config.timeoutSec || DEFAULTS.timeoutSec);
  const adapter = ADAPTERS[setting.cli];
  const budget = Math.min(
    Number(config.maxContextChars || DEFAULTS.maxContextChars),
    adapter.promptMode === "arg" ? ARG_PROMPT_BUDGET : Infinity,
  );

  const host = HOSTS[setting.host];
  const transcript = host.transcript ? await readTranscript(host.transcript, { cwd, question, env }) : null;
  const briefLength = (context?.length ?? 0) + (question?.length ?? 0);
  const rendered = transcript
    ? renderTranscript(transcript.events, Math.max(10_000, budget - briefLength - ADVISOR_SYSTEM_PROMPT.length - 2_000))
    : null;
  const prompt = buildAdvisorPrompt({
    transcriptText: rendered?.text,
    transcriptSource: transcript?.source,
    question,
    context,
    phase,
    host: host.label,
  });

  const result = await runAdvisorCli({
    cli: setting.cli,
    model: setting.advisorModel,
    effort: setting.effort,
    system: ADVISOR_SYSTEM_PROMPT,
    prompt,
    timeoutSec,
    signal,
  });
  const durationMs = Date.now() - started;
  const seen = transcript
    ? `${transcript.source}, ${rendered.total} events${rendered.omitted ? `, ${rendered.omitted} elided` : ""}`
    : context
      ? "executor brief only"
      : "no transcript or brief";
  const base = { model: setting.display, cli: setting.cli, durationMs, seen, bin: result.bin ?? findBin(setting.cli) };

  if (result.error) {
    log({
      host: setting.host,
      model: setting.display,
      status: "unavailable",
      code: result.code,
      durationMs,
      detail: result.detail,
    });
    return {
      ...base,
      status: "unavailable",
      code: result.code,
      text: `Advisor unavailable (${result.code}): ${result.detail ?? ""}`.trim(),
    };
  }
  const answer = String(result.text).trim();
  const declined = /^\s*DECLINE:/i.test(answer);
  log({ host: setting.host, model: setting.display, status: declined ? "declined" : "reviewed", durationMs, seen });
  if (declined) {
    const reason = answer.replace(/^\s*DECLINE:\s*/i, "");
    return { ...base, status: "declined", text: `Advisor declined to advise on this request: ${reason}` };
  }
  saveLastAdvice(`# Advisor (${setting.display}) — ${new Date().toISOString()}\n\nSaw: ${seen}\n\n${answer}\n`);
  return {
    ...base,
    status: "reviewed",
    text: answer,
    header: `Advisor (${setting.display} via ${adapter.label}) reviewed ${transcript ? "the conversation" : "your brief"} · ${formatDuration(durationMs)} · saw: ${seen}`,
  };
};
