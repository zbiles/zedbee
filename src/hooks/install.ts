import { lstat, readFile, readdir } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { GitClient } from "../git/client.js";
import { initFileChange } from "../init/recommend.js";
import type { InitFileChange, InitProposal } from "../init/types.js";
import { mergeHookCommand, ZEDBEE_COMMAND } from "./husky.js";
import {
  guardedHookInvocation,
  legacyGuarded,
  legacyHookPreflight,
  installedHookPreflight,
  previousInstalledHookCommand,
} from "./installed-command.js";
import { updateRawGitHook } from "./raw-git.js";
import { resolveRawGitHookPath } from "./raw-hook-path.js";
import type { ScanHookName } from "./command.js";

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
function huskyPackageRoot(): string {
  return dirname(fileURLToPath(import.meta.resolve("husky")));
}

let bundledRuntime: Promise<string> | undefined;

/** Only bundled stock runtime bytes establish verified dispatch. */
function bundledHuskyRuntime(): Promise<string> {
  bundledRuntime ??= readFile(join(huskyPackageRoot(), "husky"), "utf8").catch(
    (error: unknown) => {
      bundledRuntime = undefined;
      throw error;
    },
  );
  return bundledRuntime;
}

export async function isStockHuskyHelper(
  source: string | undefined,
): Promise<boolean> {
  return source !== undefined && source === (await bundledHuskyRuntime());
}

const HUSKY_LICENSE = ".husky/_/LICENSE.zedbee-husky";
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
    ["ls-files", "--stage", "--", ".husky/_"],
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
  const required = [...HUSKY_DISPATCHER_PATHS, ".husky/_/h"];
  if (!required.some((path) => entries.has(path))) return "untracked";
  return required.every((path) => entries.has(path)) ? "tracked" : "partial";
}

export async function trackedRuntimeNeedsStaging(
  root: string,
): Promise<boolean> {
  const entries = await trackedRuntimeEntries(root);
  const required = [...HUSKY_DISPATCHER_PATHS, ".husky/_/h", HUSKY_LICENSE];
  return !required.every(
    (path) =>
      entries.has(path) &&
      (!HUSKY_DISPATCHER_PATHS.includes(path) ||
        entries.get(path) === "100755"),
  );
}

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
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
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
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  return readRegularHookFile(path, "Unsafe hook file.");
}

export async function hooksPathValue(root: string): Promise<string | null> {
  const configured = await new GitClient(root).run(
    ["config", "--get", "core.hooksPath"],
    { reject: false },
  );
  if (configured.exitCode !== 0 && configured.exitCode !== 1)
    throw new Error("Could not inspect Git hook configuration.");
  return configured.exitCode === 1 ? null : configured.stdout;
}

/**
 * Use exact Husky 9.1.7 bytes so an ordinary prepare does not dirty a
 * checkout. Preserve custom dispatcher contents even on explicit activation.
 */
export async function trackedRuntimeChanges(
  root: string,
): Promise<readonly InitFileChange[] | undefined> {
  const huskyRoot = huskyPackageRoot();
  const [runtime, license] = await Promise.all([
    bundledHuskyRuntime(),
    readFile(join(huskyRoot, "LICENSE"), "utf8"),
  ]);
  const entries: Array<[string, string, number]> = [
    [".husky/_/.gitignore", "*", 0o644],
    [".husky/_/h", runtime, 0o644],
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
        !(path === ".husky/_/.gitignore" && before === "*\n") &&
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
  const path = ".husky/.gitattributes";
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

/** Exact stock scripts Zedbee generated for one of its hooks, old and new. */
function stockHookScripts(hookName: ScanHookName, command: string): string[] {
  const stock = [
    updateRawGitHook(
      null,
      hookName === "pre-commit"
        ? ZEDBEE_COMMAND
        : mergeHookCommand(ZEDBEE_COMMAND),
      hookName,
    ),
    updateRawGitHook(null, command, hookName),
    hookName === "pre-commit"
      ? "#!/bin/sh\nnpx --no-install zedbee scan\n"
      : "#!/bin/sh\nnpx --no-install zedbee scan --merge\n",
  ];
  const previous = previousInstalledHookCommand(command);
  if (previous === undefined) return stock;
  stock.push(updateRawGitHook(null, previous, hookName));
  const invocation = guardedHookInvocation(command);
  if (invocation !== undefined)
    stock.push(
      updateRawGitHook(
        null,
        legacyGuarded(invocation.cliPath, hookName),
        hookName,
      ),
      `#!/bin/sh\n${installedHookPreflight(invocation.cliPath, hookName)}\n${command} || exit $?\n`,
      `#!/bin/sh\n${legacyHookPreflight(invocation.cliPath, hookName)}\n${previous} || exit $?\n`,
    );
  return stock;
}

/** Only an unmodified Zedbee pre-commit or pre-merge-commit hook may be replaced. */
function isReplaceableLocalHook(
  name: string,
  contents: string,
  command: string,
  mergeCommand: string,
): boolean {
  if (name !== "pre-commit" && name !== "pre-merge-commit") return false;
  return stockHookScripts(
    name,
    name === "pre-commit" ? command : mergeCommand,
  ).some(
    (script) =>
      contents === script || contents === script.replaceAll(" || exit $?", ""),
  );
}

export async function validateLocalHookMigration(
  root: string,
  command = ZEDBEE_COMMAND,
  mergeCommand = mergeHookCommand(command),
): Promise<void> {
  const directory = dirname(
    await resolveRawGitHookPath(root, "pre-commit", false),
  );
  for (const name of await readdir(directory)) {
    if (name.endsWith(".sample")) continue;
    const original = await hookFile(directory, name);
    if (original === undefined || !hasHookExecutePermission(original.mode))
      continue;
    // Recognize the exact stock template shipped before hook attribution too.
    if (!isReplaceableLocalHook(name, original.contents, command, mergeCommand))
      throw new Error(
        "Tracked setup cannot preserve custom local hook execution. Keep the local integration or migrate those hooks manually first.",
      );
  }
}

/** A refusal whose fixed message is safe to show the user. */
export class TrackedHookActivationError extends Error {}

/** Installs only trusted bundled dispatcher data; never runs project scripts. */
export async function installTrackedHooks(root = process.cwd()): Promise<void> {
  if (process.env.CI || process.env.HUSKY === "0") return;
  try {
    await lstat(join(root, ".git"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const before = await hooksPathValue(root);
  if (before !== null && before !== ".husky/_")
    throw new TrackedHookActivationError(
      "Zedbee will not replace another configured hook integration.",
    );
  if (before === null) await validateLocalHookMigration(root);
  const runtime = await trackedRuntimeChanges(root);
  if (runtime === undefined)
    throw new TrackedHookActivationError(
      "Zedbee will not replace a customized Husky dispatcher. Use the existing hook installation command.",
    );
  const proposal: InitProposal = {
    repositoryRoot: root,
    profile: "recommended",
    hook: "husky",
    hookActivation: {
      status: "active",
      message: "The tracked hook dispatcher is installed.",
    },
    hooksPathChange: { before, after: ".husky/_" },
    detectedEnvironments: [],
    recommendedChecks: [],
    vulnerabilityScanningAvailable: false,
    osvUnavailable: "block",
    networkChecks: [],
    limitations: [],
    files: runtime,
  };
  const { applyInitProposal } = await import("../init/write-config.js");
  await applyInitProposal(proposal);
}

/** Runs tracked hook activation and reports a refusal without leaking other errors. */
export async function activateTrackedHooks(
  root: string,
  writeStderr: (value: string) => void,
): Promise<0 | 2> {
  try {
    await installTrackedHooks(root);
    return 0;
  } catch (error) {
    const reason =
      error instanceof TrackedHookActivationError ? ` ${error.message}` : "";
    writeStderr(`Zedbee could not activate tracked hooks safely.${reason}\n`);
    return 2;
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
