import { createHash } from "node:crypto";
import { extname } from "node:path";
import type { ChangedFile } from "../git/change-set.js";

export function stagedLineCounts(
  output: string,
): { added: number; deleted: number } | undefined {
  if (!output.endsWith("\0")) return undefined;
  let added = 0,
    deleted = 0;
  for (const record of output.slice(0, -1).split("\0")) {
    const match = /^(\d+)\t(\d+)\t[\s\S]+$/u.exec(record);
    if (!match) return undefined;
    added += Number(match[1]);
    deleted += Number(match[2]);
    if (!Number.isSafeInteger(added) || !Number.isSafeInteger(deleted))
      return undefined;
  }
  return { added, deleted };
}

/** Hashes local scope details; neither paths nor settings are persisted. */
export function scanTimingScope(input: {
  policy: unknown;
  files: readonly ChangedFile[];
  checks: readonly unknown[];
  workspaceSizes: readonly number[];
  lineCounts: { readonly added: number; readonly deleted: number };
}): string {
  const files = input.files
    .map((file) => ({
      extension: extname(file.path).toLowerCase(),
      status: file.status,
      addedLines: file.addedRanges.reduce(
        (sum, range) => sum + range.end - range.start + 1,
        0,
      ),
    }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const checks = [...input.checks].map((item) => JSON.stringify(item)).sort();
  return createHash("sha256")
    .update(JSON.stringify({ ...input, files, checks }))
    .digest("hex");
}
