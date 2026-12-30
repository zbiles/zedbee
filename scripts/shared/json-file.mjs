import { readFileSync, writeFileSync } from "node:fs";

/** The layout used for every JSON file these tools write. */
export function jsonText(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function writeJson(path, value) {
  writeFileSync(path, jsonText(value));
}
