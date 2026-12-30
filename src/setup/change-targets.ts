import { GITHUB_WORKFLOW_PATH } from "./github-workflow.js";
import { HOOK_PATHS } from "../hooks/hook-paths.js";
import { lstatIfPresent } from "../shared/path-errors.js";
import { normalizeRepositoryPath } from "../shared/repository-path.js";
import { readFile, realpath } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";
import { CONFIG_FILENAME } from "../core/configuration/selection-path.js";
import { GitClient } from "../core/git/client.js";
import { TRACKED_HOOK_NAMES } from "../hooks/install.js";
import { customGitHookPath } from "../hooks/managers/custom-hook-path.js";
import { resolveRawGitHookPath } from "../hooks/managers/raw-hook-path.js";
import { initContentHash, type InitFileChange } from "../shared/file-change.js";
import { isContainedPath } from "../shared/repository-path.js";
import { decodeLosslessUtf8 } from "../shared/utf8.js";

const EXACT_TARGETS = new Set([
  GITHUB_WORKFLOW_PATH,
  CONFIG_FILENAME,
  HOOK_PATHS.lefthookYml,
  HOOK_PATHS.lefthookYaml,
  "package.json",
  HOOK_PATHS.huskyPreCommit,
  HOOK_PATHS.huskyAttributes,
  HOOK_PATHS.huskyInstaller,
  HOOK_PATHS.huskyRuntimeIgnore,
  HOOK_PATHS.huskyRuntimeScript,
  HOOK_PATHS.huskyRuntimeLicense,
  ...TRACKED_HOOK_NAMES.flatMap((name) => [
    `.husky/${name}`,
    `.husky/_/${name}`,
  ]),
]);

function normalizedPath(path: string): string {
  return normalizeRepositoryPath(path);
}

export function unsafeTarget(): Error {
  return new Error("Zedbee refused an unsafe initialization target.");
}

function contained(root: string, candidate: string): boolean {
  return relative(root, candidate) !== "" && isContainedPath(root, candidate);
}

async function validateAncestors(root: string, target: string): Promise<void> {
  const parent = dirname(target);
  const fromRoot = relative(root, parent);
  const segments = fromRoot === "" ? [] : fromRoot.split(sep);
  let current = root;
  for (const segment of segments) {
    current = resolve(current, segment);
    const state = await lstatIfPresent(current);
    if (state === undefined) continue;
    if (state.isSymbolicLink() || !state.isDirectory()) throw unsafeTarget();
  }
}

async function currentContents(path: string): Promise<string | null> {
  const state = await lstatIfPresent(path);
  if (state === undefined) return null;
  if (state.isSymbolicLink() || !state.isFile()) throw unsafeTarget();
  return decodeLosslessUtf8(await readFile(path));
}

export async function validateGitConfig(root: string): Promise<void> {
  const output = await new GitClient(root).run([
    "rev-parse",
    "--git-path",
    "config",
  ]);
  const path = resolve(root, output.stdout);
  const state = await lstatIfPresent(path);
  if (
    state === undefined ||
    state.isSymbolicLink() ||
    !state.isFile() ||
    (await realpath(dirname(path))) !== dirname(path)
  )
    throw unsafeTarget();
}

async function validatedRawGitPath(
  root: string,
  change: InitFileChange,
): Promise<string> {
  const hookName =
    change.relativePath === HOOK_PATHS.gitPreCommit
      ? "pre-commit"
      : change.relativePath === HOOK_PATHS.gitPreMergeCommit
        ? "pre-merge-commit"
        : undefined;
  if (
    hookName === undefined ||
    change.absolutePath === undefined ||
    !isAbsolute(change.absolutePath)
  ) {
    throw unsafeTarget();
  }
  const canonicalHook = await resolveRawGitHookPath(root, hookName, true);
  if (canonicalHook !== change.absolutePath) throw unsafeTarget();
  return canonicalHook;
}

export async function validateChange(
  root: string,
  change: InitFileChange,
): Promise<{
  readonly path: string;
  readonly before: string | null;
  readonly mode: number;
}> {
  const portable = normalizedPath(change.relativePath).replace(/^\.\//u, "");
  let path: string;
  if (change.absolutePath !== undefined) {
    if (
      change.relativePath === HOOK_PATHS.gitPreCommit ||
      change.relativePath === HOOK_PATHS.gitPreMergeCommit
    ) {
      path = await validatedRawGitPath(root, change);
    } else {
      const hookName = basename(change.relativePath);
      if (hookName !== "pre-commit" && hookName !== "pre-merge-commit")
        throw unsafeTarget();
      const configured = await customGitHookPath(root, hookName);
      if (
        configured === undefined ||
        configured !== change.absolutePath ||
        normalizedPath(relative(root, configured)) !== change.relativePath
      )
        throw unsafeTarget();
      path = configured;
      await validateAncestors(root, path);
    }
  } else {
    if (!EXACT_TARGETS.has(portable) || portable !== change.relativePath) {
      throw unsafeTarget();
    }
    path = resolve(root, portable);
    if (!contained(root, path)) throw unsafeTarget();
    await validateAncestors(root, path);
  }
  const before = await currentContents(path);
  const beforeHash = before === null ? null : initContentHash(before);
  if (
    beforeHash !== change.beforeHash ||
    change.afterHash !== initContentHash(change.after) ||
    change.before !== before
  ) {
    throw new Error("Zedbee initialization proposal is stale.");
  }
  const state = await lstatIfPresent(path);
  return {
    path,
    before,
    mode: state === undefined ? change.mode : state.mode & 0o777,
  };
}

export type ValidatedInitChange = {
  readonly change: InitFileChange;
  readonly path: string;
  readonly before: string | null;
  readonly mode: number;
};
