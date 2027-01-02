import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { capturedSourceInput } from "../../../core/files/source-capture.js";

export async function sourceForFile(
  snapshotRoot: string,
  file: string,
  maxBytes?: number,
): Promise<string | undefined> {
  const targetPath = join(snapshotRoot, file);
  const captured = capturedSourceInput(snapshotRoot, file);
  if (captured !== undefined) {
    if (captured.entry === undefined) {
      throw new Error("Missing captured formatting source.");
    }
    if (captured.entry.kind !== "file") return undefined;
    if (maxBytes !== undefined && captured.byteLength > maxBytes) {
      throw new ProjectFormattingSourceLimitError(file);
    }
    if (captured.text === undefined) {
      throw new Error("Unreadable captured formatting source.");
    }
    return captured.text;
  }
  const metadata = await lstat(targetPath, { bigint: true });
  if (!metadata.isFile()) return undefined;
  if (maxBytes !== undefined && metadata.size > BigInt(maxBytes)) {
    throw new ProjectFormattingSourceLimitError(file);
  }
  return readFile(targetPath, "utf8");
}

export class ProjectFormattingSourceLimitError extends Error {
  constructor(readonly file: string) {
    super("Project formatting source exceeds its size limit.");
    this.name = "ProjectFormattingSourceLimitError";
  }
}
