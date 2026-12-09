#!/usr/bin/env node
// Prints the text art in README.md. Every piece comes from an open-source tool:
//   diya     chafa (https://hpjansson.org/chafa/), from the flame and bowl in assets/logo.svg
//   wordmark FIGlet (https://github.com/patorjk/figlet.js), font "ANSI Shadow"
//   diagram  Diagon (https://github.com/ArthurSonzogni/Diagon), through diagonjs
//   scroll   boxes (https://boxes.thomasjensen.com), design "scroll"
//
// This is a docs tool, not part of the package. It needs chafa, rsvg-convert and boxes on PATH.
// From the repo root:
//   npm i --no-save figlet@1.13.0 diagonjs@1.6.1
//   node scripts/readme-art.mjs
// Then paste each block into README.md.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Diagon from "diagonjs";
import figlet from "figlet";

const run = (cmd, args, input) =>
  execFileSync(cmd, args, { input, encoding: "utf8", env: { ...process.env, LANG: "C.UTF-8" } });
const lines = (text) => text.split("\n").map((l) => l.trimEnd());
const trimBlank = (rows) => {
  const out = [...rows];
  while (out.length && !out[0]) out.shift();
  while (out.length && !out.at(-1)) out.pop();
  return out;
};

const tmp = mkdtempSync(join(tmpdir(), "mantrana-art-"));
try {
  // Diya: the logo's flame and bowl in black on white, with the inner flame left white.
  const logo = readFileSync("assets/logo.svg", "utf8")
    .replace(/<rect[^>]*\/>/, "")
    .replaceAll("#F5A524", "#000000")
    .replaceAll("#F4F6F8", "#000000")
    .replaceAll("#FFE1A1", "#FFFFFF");
  writeFileSync(join(tmp, "diya.svg"), logo);
  run("rsvg-convert", ["-w", "512", "-b", "white", join(tmp, "diya.svg"), "-o", join(tmp, "diya.png")]);
  const chafa = (size) =>
    trimBlank(
      lines(
        run("chafa", [
          "--format=symbols",
          "--colors=none",
          "--symbols=space+half+solid",
          `--size=${size}`,
          "--invert",
          join(tmp, "diya.png"),
        ]),
      ),
    );

  // Banner: the diya centred over the wordmark, with the tagline below.
  const word = trimBlank(lines(figlet.textSync("mantrana", { font: "ANSI Shadow", width: 200 })));
  const width = Math.max(...word.map((l) => l.length));
  const diya = chafa("32x15");
  const indent = Math.min(...diya.map((l) => l.length - l.trimStart().length));
  const diyaWidth = Math.max(...diya.map((l) => l.length)) - indent;
  const pad = " ".repeat(Math.floor((width - diyaWidth) / 2));
  const tagline = "counsel before your agent commits";
  const banner = [
    ...diya.map((l) => pad + l.slice(indent)),
    "",
    ...word,
    "",
    " ".repeat(Math.floor((width - tagline.length) / 2)) + tagline,
  ];

  // One advisor call, as a sequence diagram.
  const diagon = await Diagon.init();
  const call = trimBlank(
    lines(
      diagon.translate.sequence(
        [
          'Your agent -> mantrana: advisor("Is this plan sound?")',
          "mantrana -> Advisor model: question + the whole session",
          "Advisor model -> mantrana: guidance",
          "mantrana -> Your agent: Reviewed, Declined or Unavailable",
        ].join("\n"),
        { asciiOnly: false },
      ),
    ),
  );

  // What the name means, on a scroll.
  const entry = [
    "mantraṇā  (Sanskrit and Hindi)",
    "",
    "deliberation: the closed-door counsel where",
    "a decision is thought through before anyone acts.",
  ].join("\n");
  const scroll = trimBlank(lines(run("boxes", ["-n", "UTF-8", "-d", "scroll", "-a", "c", "-p", "h3v1"], entry)));

  for (const [name, block] of [
    ["banner", banner],
    ["one advisor call", call],
    ["the name", scroll],
  ]) {
    process.stdout.write(`--- ${name}\n${block.join("\n")}\n\n`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
