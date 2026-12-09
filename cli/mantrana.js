#!/usr/bin/env node
import { main } from "../src/cli.js";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 18 || (major === 18 && minor < 17)) {
  process.stderr.write(`mantrana needs Node.js 18.17 or newer (found ${process.versions.node}).\n`);
  process.exit(1);
}

// Exit quietly when the reader goes away (e.g. `| head`, or an agent closing the MCP pipe).
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});

const code = await main(process.argv.slice(2));
if (code !== null) process.exitCode = code;
