import {
  HOOK_PATHS,
  HOOKS_PATH_SETTING,
  UNSAFE_HOOK_TARGET,
} from "../contract/hook-paths.js";
import { isFileNotFound } from "../../../shared/path-errors.js";
import { lstat, readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { GitClient } from "../../../core/git/client.js";
import {
  initFileChange,
  type InitFileChange,
} from "../../../shared/file-change.js";

export function hasHookExecutePermission(mode: number): boolean {
  // Git for Windows ignores X_OK; chmod cannot disable a regular hook there.
  return process.platform === "win32" || (mode & 0o111) !== 0;
}

export interface HookFile {
  readonly contents: string;
  readonly mode: number;
}

export async function readRegularHookFile(
  path: string,
  unsafeMessage: string,
): Promise<HookFile | undefined> {
  try {
    const state = await lstat(path);
    if (!state.isFile() || state.isSymbolicLink())
      throw new Error(unsafeMessage);
    return { contents: await readFile(path, "utf8"), mode: state.mode & 0o777 };
  } catch (error) {
    if (isFileNotFound(error)) return undefined;
    throw error;
  }
}

export async function hookFile(
  root: string,
  relativePath: string,
): Promise<HookFile | undefined> {
  const path = join(root, relativePath);
  try {
    let ancestor = resolve(root);
    for (const part of relative(resolve(root), dirname(path))
      .split(sep)
      .filter(Boolean)) {
      ancestor = join(ancestor, part);
      const state = await lstat(ancestor);
      if (state.isSymbolicLink() || !state.isDirectory())
        throw new Error("Unsafe hook directory.");
    }
  } catch (error) {
    if (isFileNotFound(error)) return undefined;
    throw error;
  }
  return readRegularHookFile(path, "Unsafe hook file.");
}

export async function hooksPathValue(root: string): Promise<string | null> {
  const configured = await new GitClient(root).run(
    ["config", "--get", HOOKS_PATH_SETTING],
    { reject: false },
  );
  if (configured.exitCode !== 0 && configured.exitCode !== 1)
    throw new Error("Could not inspect Git hook configuration.");
  return configured.exitCode === 1 ? null : configured.stdout;
}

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

export function hookDirectoryNames(directory: string): Promise<string[]> {
  return readdir(directory);
}

export async function lefthookFilename(
  root: string,
): Promise<"lefthook.yaml" | "lefthook.yml"> {
  try {
    await lstat(join(root, HOOK_PATHS.lefthookYaml));
    return HOOK_PATHS.lefthookYaml;
  } catch (error) {
    if (!isFileNotFound(error)) throw error;
    return HOOK_PATHS.lefthookYml;
  }
}
