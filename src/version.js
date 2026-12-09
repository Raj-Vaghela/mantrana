import { readFileSync } from "node:fs";

let version = "0.0.0";
try {
  version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
} catch {
  /* keep fallback */
}

export const VERSION = version;
