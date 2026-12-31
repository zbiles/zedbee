import { HookInstallationError } from "../contract/installation-error.js";
import {
  LEFTHOOK_OTHER_FILES,
  LEFTHOOK_YAML_FILES,
  SIMPLE_GIT_HOOKS_FILES,
} from "../contract/hook-paths.js";
import { ifPresent, isFileNotFound } from "../../../shared/path-errors.js";
import { lstat, readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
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
  shownPath = path,
): Promise<HookFile | undefined> {
  try {
    const state = await lstat(path);
    if (!state.isFile() || state.isSymbolicLink())
      throw new HookInstallationError(
        `Zedbee does not edit ${shownPath}, because it is a link or not a regular file. Add zedbee scan to the file it points to yourself, and use --hook none to set up everything else.`,
      );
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
        throw new HookInstallationError(
          `Zedbee does not write ${relativePath}, because ${relative(resolve(root), ancestor)} is a link or not a folder. Use --hook none to set up everything else.`,
        );
    }
  } catch (error) {
    if (isFileNotFound(error)) return undefined;
    throw error;
  }
  return readRegularHookFile(path, relativePath);
}

export function hookFileAt(path: string): Promise<HookFile | undefined> {
  return readRegularHookFile(path);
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

export async function hookDirectoryNames(directory: string): Promise<string[]> {
  return (await ifPresent(readdir(directory))) ?? [];
}

/** The Lefthook file this repository uses, or undefined when it has none. */
async function firstExisting(
  root: string,
  paths: readonly string[],
): Promise<string | undefined> {
  for (const path of paths) if (await exists(root, path)) return path;
  return undefined;
}

export function existingLefthookFile(
  root: string,
): Promise<string | undefined> {
  return firstExisting(root, [...LEFTHOOK_YAML_FILES, ...LEFTHOOK_OTHER_FILES]);
}

/** The file simple-git-hooks reads instead of package.json, if there is one. */
export function existingSimpleGitHooksFile(
  root: string,
): Promise<string | undefined> {
  return firstExisting(root, SIMPLE_GIT_HOOKS_FILES);
}
