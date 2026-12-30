import { UNSAFE_HOOK_TARGET } from "../hook-paths.js";
import { isFileNotFound } from "../../../../shared/path-errors.js";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import {
  initFileChange,
  type InitFileChange,
} from "../../../../shared/file-change.js";
import { hookFile, readRegularHookFile, type HookFile } from "../install.js";

export function hookFileAt(path: string): Promise<HookFile | undefined> {
  return readRegularHookFile(path, UNSAFE_HOOK_TARGET);
}

export async function exists(
  root: string,
  relativePath: string,
): Promise<boolean> {
  try {
    await lstat(join(root, relativePath));
    return true;
  } catch (error) {
    if (isFileNotFound(error)) return false;
    throw error;
  }
}

/** Proposes an edit to a repository file, keeping the mode of an existing one. */
export async function changedFile(
  root: string,
  relativePath: string,
  update: (before: string | null) => string,
  defaultMode: number,
): Promise<InitFileChange> {
  const file = await hookFile(root, relativePath);
  const before = file?.contents ?? null;
  return initFileChange(
    relativePath,
    before,
    update(before),
    file?.mode ?? defaultMode,
  );
}
