import { HOOK_PATHS } from "../contract/hook-paths.js";
import { dirname } from "node:path";
import {
  hasHookExecutePermission,
  hookDirectoryNames,
  hookFile,
} from "../data/hook-files.js";
import {
  bundledHuskyLicense,
  bundledHuskyRuntime,
} from "../data/husky-package.js";
import { GitClient } from "../../../core/git/client.js";
import {
  initFileChange,
  type InitFileChange,
} from "../../../shared/file-change.js";
import { generatedHookLine } from "./installed-command.js";
import { resolveRawGitHookPath } from "../data/managers/raw-hook-path.js";

export const TRACKED_HOOK_NAMES = Object.freeze([
  "pre-commit",
  "pre-merge-commit",
  "prepare-commit-msg",
  "commit-msg",
  "post-commit",
  "applypatch-msg",
  "pre-applypatch",
  "post-applypatch",
  "pre-rebase",
  "post-rewrite",
  "post-checkout",
  "post-merge",
  "pre-push",
  "pre-auto-gc",
]);

const HUSKY_DISPATCHER = '#!/usr/bin/env sh\n. "$(dirname "$0")/h"';

export function isStockHuskyDispatcher(source: string | undefined): boolean {
  // Earlier Swarm setups emitted a final newline. A stock Husky prepare does not.
  const normalized = source?.replaceAll("\r\n", "\n");
  return (
    normalized === HUSKY_DISPATCHER || normalized === `${HUSKY_DISPATCHER}\n`
  );
}

export async function isStockHuskyHelper(
  source: string | undefined,
): Promise<boolean> {
  return source !== undefined && source === (await bundledHuskyRuntime());
}

const HUSKY_LICENSE = HOOK_PATHS.huskyRuntimeLicense;

const HUSKY_DISPATCHER_PATHS = TRACKED_HOOK_NAMES.map(
  (name) => `.husky/_/${name}`,
);

export const TRACKED_HUSKY_STAGING_COMMANDS = [
  `git add --chmod=+x -f -- ${HUSKY_DISPATCHER_PATHS.join(" ")}`,
  `git add -f -- .husky/_/h ${HUSKY_LICENSE}`,
] as const;

export const TRACKED_HUSKY_STAGING_INTRO =
  "Stage the hook scripts and .husky/.gitattributes, then run:";

export const TRACKED_HUSKY_STAGING = `${TRACKED_HUSKY_STAGING_INTRO}\n${TRACKED_HUSKY_STAGING_COMMANDS.join("\n")}`;

async function trackedRuntimeEntries(
  root: string,
): Promise<ReadonlyMap<string, string>> {
  const { stdout } = await new GitClient(root).run(
    ["ls-files", "--stage", "--", HOOK_PATHS.huskyRuntime],
    { reject: false },
  );
  return new Map(
    stdout.split("\n").flatMap((line) => {
      const match = /^(\d+) [^ ]+ 0\t(.+)$/u.exec(line);
      return match === null ? [] : [[match[2]!, match[1]!] as const];
    }),
  );
}

export async function trackedRuntimePolicy(
  root: string,
): Promise<"untracked" | "partial" | "tracked"> {
  const entries = await trackedRuntimeEntries(root);
  const required = [...HUSKY_DISPATCHER_PATHS, HOOK_PATHS.huskyRuntimeScript];
  if (!required.some((path) => entries.has(path))) return "untracked";
  return required.every((path) => entries.has(path)) ? "tracked" : "partial";
}

export async function trackedRuntimeNeedsStaging(
  root: string,
): Promise<boolean> {
  const entries = await trackedRuntimeEntries(root);
  const required = [
    ...HUSKY_DISPATCHER_PATHS,
    HOOK_PATHS.huskyRuntimeScript,
    HUSKY_LICENSE,
  ];
  return !required.every(
    (path) =>
      entries.has(path) &&
      (!HUSKY_DISPATCHER_PATHS.includes(path) ||
        entries.get(path) === "100755"),
  );
}

/**
 * Use exact Husky 9.1.7 bytes so an ordinary prepare does not dirty a
 * checkout. Preserve custom dispatcher contents even on explicit activation.
 */
export async function trackedRuntimeChanges(
  root: string,
): Promise<readonly InitFileChange[] | undefined> {
  const [runtime, license] = await Promise.all([
    bundledHuskyRuntime(),
    bundledHuskyLicense(),
  ]);
  const entries: Array<[string, string, number]> = [
    [HOOK_PATHS.huskyRuntimeIgnore, "*", 0o644],
    [HOOK_PATHS.huskyRuntimeScript, runtime, 0o644],
    [HUSKY_LICENSE, license, 0o644],
    ...TRACKED_HOOK_NAMES.map((name): [string, string, number] => [
      `.husky/_/${name}`,
      HUSKY_DISPATCHER,
      0o755,
    ]),
  ];
  const existing = await Promise.all(
    entries.map(([path]) => hookFile(root, path)),
  );
  if (
    entries.some(([path, after], index) => {
      const before = existing[index]?.contents.replaceAll("\r\n", "\n");
      return (
        before !== undefined &&
        before !== after &&
        !(path === HOOK_PATHS.huskyRuntimeIgnore && before === "*\n") &&
        !(after === HUSKY_DISPATCHER && isStockHuskyDispatcher(before))
      );
    })
  )
    return undefined;
  return entries.map(([path, after, mode], index) =>
    initFileChange(path, existing[index]?.contents ?? null, after, mode),
  );
}

/** Git must check out shell entry points as LF, including with core.autocrlf. */
export async function huskyLineEndingChange(
  root: string,
): Promise<InitFileChange> {
  const path = HOOK_PATHS.huskyAttributes;
  const file = await hookFile(root, path);
  const before = file?.contents ?? null;
  const patterns = [
    "/pre-commit",
    "/pre-merge-commit",
    "/_/h",
    ...TRACKED_HOOK_NAMES.map((name) => `/_/${name}`),
  ];
  const rules = [
    "# Keep Zedbee and Husky shell entry points executable across worktrees.",
    ...patterns.map((pattern) => `${pattern} text eol=lf`),
    "",
  ].join("\n");
  const after = before?.replaceAll("\r\n", "\n").endsWith(rules)
    ? before
    : before
      ? `${before}${before.endsWith("\n") ? "" : "\n"}\n${rules}`
      : rules;
  return initFileChange(path, before, after, file?.mode ?? 0o644);
}

/** Only a hook made entirely of lines Zedbee generated may be replaced. */
function isReplaceableLocalHook(name: string, contents: string): boolean {
  if (name !== "pre-commit" && name !== "pre-merge-commit") return false;
  const lines = contents.split("\n").filter((line) => line.trim() !== "");
  if (lines[0] !== "#!/bin/sh") return false;
  return (
    lines.length > 1 &&
    lines.slice(1).every((line) => {
      const generated = generatedHookLine(line);
      return (
        generated !== undefined &&
        (generated.kind === "preflight" || generated.hookName === name)
      );
    })
  );
}

export async function validateLocalHookMigration(root: string): Promise<void> {
  const directory = dirname(
    await resolveRawGitHookPath(root, "pre-commit", false),
  );
  for (const name of await hookDirectoryNames(directory)) {
    if (name.endsWith(".sample")) continue;
    const original = await hookFile(directory, name);
    if (original === undefined || !hasHookExecutePermission(original.mode))
      continue;
    // Recognize the exact stock template shipped before hook attribution too.
    if (!isReplaceableLocalHook(name, original.contents))
      throw new Error(
        "Tracked setup cannot preserve custom local hook execution. Keep the local integration or migrate those hooks manually first.",
      );
  }
}

export const TRACKED_INSTALL_SCRIPT = `// Activate the reviewed tracked hooks after dependency installation.
import { existsSync } from "node:fs";
import process from "node:process";
if (!process.env.CI && process.env.HUSKY !== "0" && existsSync(".git")) {
  let available = true;
  try {
    import.meta.resolve("zedbee/hooks");
  } catch (error) {
    if (error.code === "ERR_MODULE_NOT_FOUND") available = false;
    else throw error;
  }
  if (available) {
    const { installTrackedHooks } = await import("zedbee/hooks");
    await installTrackedHooks(process.cwd());
  }
}
`;
