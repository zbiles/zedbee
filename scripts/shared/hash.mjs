import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export function sha256(content) {
  return createHash("sha256").update(content).digest("hex");
}

export function sha256File(path) {
  return sha256(readFileSync(path));
}
