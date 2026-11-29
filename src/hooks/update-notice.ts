import { lefthookFilename } from "./lefthook.js";
import { realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { parseDocument } from "yaml";
import { GitClient } from "../git/client.js";
import { isContainedPath } from "../inspection/paths.js";
import { resolveInstalledCliCommand, type ScanHookName } from "./command.js";
import {
  managedHookInvocation,
  installedHookCommand,
} from "./installed-command.js";
import { detectHookChoice } from "./detect.js";
import { readHookData } from "./read-hook-data.js";
import { readHuskyHook, type HuskyHook } from "./husky-state.js";
import type { ResolvedHookChoice } from "../init/types.js";
import {
  delegatesToPreCommit,
  hasZedbeeScanCommand,
  mergeHookCommand,
  managedUpdateReason,
} from "./husky.js";

import {
  managedHookUpdateNotice,
  type ManagedHookUpdateReason,
  HUSKY_ACTIVATION_NOTICE,
  HUSKY_INSTALLATION_NOTICE,
  HUSKY_CUSTOM_RUNTIME_NOTICE,
  SHARED_HUSKY_ACTIVATION_NOTICE,
  type HookUpdateNotice,
} from "../reporting/hook-update-notice.js";
export { HOOK_UPDATE_NOTICE } from "../reporting/hook-update-notice.js";

const contained = isContainedPath;

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function managerCommands(source: string, yaml: boolean): readonly string[] {
  try {
    const document = yaml ? parseDocument(source, { strict: true }) : undefined;
    if (document !== undefined && document.errors.length > 0) return [];
    const data = record(
      document === undefined
        ? JSON.parse(source)
        : document.toJS({ maxAliasCount: 0 }),
    );
    const hooks = yaml ? data : record(data["simple-git-hooks"]);
    return ["pre-commit", "pre-merge-commit"].flatMap((name) => {
      if (!yaml)
        return typeof hooks[name] === "string" ? [hooks[name] as string] : [];
      return Object.values(record(record(hooks[name]).commands))
        .map((entry) => record(entry).run)
        .filter((run): run is string => typeof run === "string");
    });
  } catch {
    return [];
  }
}

interface HookMaintenance {
  readonly installedCliCommand?: readonly string[];
  readonly hookUpdate?: HookUpdateNotice;
  readonly huskyPreCommit?: Readonly<{ active: boolean; shared: boolean }>;
}

function managedHuskyInvocation(source: string) {
  for (const line of source.split("\n")) {
    const guarded = managedHookInvocation(
      line.trim().replace(/ \|\| exit \$\?$/u, ""),
    );
    if (guarded !== undefined) return guarded;
  }
  return undefined;
}

type HuskyAdvice = Pick<HookMaintenance, "hookUpdate" | "huskyPreCommit">;
type StaleHook = { hook: ScanHookName; reason: ManagedHookUpdateReason };

function unreachableHuskyNotice(
  hook: HuskyHook,
  shared: boolean,
): HookUpdateNotice {
  if (hook.verification === "custom") return HUSKY_CUSTOM_RUNTIME_NOTICE;
  return shared ? SHARED_HUSKY_ACTIVATION_NOTICE : HUSKY_ACTIVATION_NOTICE;
}

function huskyHookConfigured(
  name: ScanHookName,
  source: string,
  preCommitConfigured: boolean,
): boolean {
  return (
    hasZedbeeScanCommand(source, name) ||
    (name === "pre-merge-commit" &&
      preCommitConfigured &&
      delegatesToPreCommit(source))
  );
}

function staleHook(
  source: string,
  command: string,
  name: ScanHookName,
): StaleHook | undefined {
  const reason = managedUpdateReason(source, command, name);
  return reason === undefined ? undefined : { hook: name, reason };
}

/** An unreachable configured hook wins over any stale or missing command. */
function huskyHookUpdate(
  hooks: ReadonlyMap<ScanHookName, HuskyHook>,
  command: string | undefined,
  shared: boolean,
  preCommitConfigured: boolean,
): HookUpdateNotice | undefined {
  let stale: StaleHook | undefined;
  let missingInstallation = false;
  for (const [name, hook] of hooks) {
    if (
      hook.source === undefined ||
      !huskyHookConfigured(name, hook.source, preCommitConfigured)
    )
      continue;
    if (!hook.reachable) return unreachableHuskyNotice(hook, shared);
    if (command === undefined)
      missingInstallation ||= managedHuskyInvocation(hook.source) !== undefined;
    else stale ??= staleHook(hook.source, command, name);
  }
  if (missingInstallation) return HUSKY_INSTALLATION_NOTICE;
  return stale === undefined
    ? undefined
    : managedHookUpdateNotice(stale.hook, stale.reason, shared);
}

function resolveHuskyMaintenance(
  hooks: ReadonlyMap<ScanHookName, HuskyHook>,
  command: string | undefined,
  shared: boolean,
  optedOut: boolean,
): HuskyAdvice {
  const preCommit = hooks.get("pre-commit");
  const preCommitConfigured = hasZedbeeScanCommand(
    preCommit?.source ?? "",
    "pre-commit",
  );
  const huskyPreCommit = {
    active: !optedOut && preCommit?.reachable === true && preCommitConfigured,
    shared,
  };
  if (optedOut) return { huskyPreCommit };
  const hookUpdate = huskyHookUpdate(
    hooks,
    command,
    shared,
    preCommitConfigured,
  );
  return hookUpdate === undefined
    ? { huskyPreCommit }
    : { huskyPreCommit, hookUpdate };
}

const HOOK_NAMES = ["pre-commit", "pre-merge-commit"] as const;

/** The main checkout when `root` is one of its linked worktrees. */
async function sharedHookOwner(
  root: string,
  gitDirs: string,
): Promise<{ common: string; sharedOwner: string | undefined }> {
  const [commonPath, checkoutGitPath] = gitDirs.split(/\r?\n/u);
  const common = await realpath(resolve(root, commonPath!));
  const mainCheckout = dirname(common);
  const sharedOwner =
    basename(common) === ".git" &&
    mainCheckout !== root &&
    dirname(await realpath(resolve(root, checkoutGitPath!))) ===
      join(common, "worktrees")
      ? mainCheckout
      : undefined;
  return { common, sharedOwner };
}

async function huskyHooks(
  owner: string,
  paths: readonly string[],
): Promise<Map<ScanHookName, HuskyHook>> {
  const states = await Promise.all(
    HOOK_NAMES.map((name, index) => readHuskyHook(owner, paths[index]!, name)),
  );
  const hooks = new Map<ScanHookName, HuskyHook>();
  for (const [index, state] of states.entries())
    if (state !== undefined) hooks.set(HOOK_NAMES[index]!, state);
  return hooks;
}

/** True when .husky/pre-commit runs Zedbee but Git's effective hook does not. */
async function huskyBodyUnreachable(
  root: string,
  effectivePath: string,
  scripts: ReadonlySet<string>,
): Promise<boolean> {
  const preCommit = await readHookData(join(root, ".husky/pre-commit"));
  const effectiveHook = scripts.has(effectivePath)
    ? await readHookData(effectivePath, true)
    : undefined;
  return (
    preCommit !== undefined &&
    hasZedbeeScanCommand(preCommit, "pre-commit") &&
    !hasZedbeeScanCommand(effectiveHook ?? "", "pre-commit")
  );
}

async function managerSources(
  root: string,
  choice: ResolvedHookChoice,
  managers: readonly (string | undefined)[],
): Promise<readonly string[]> {
  if (choice === "simple-git-hooks" && managers[0] !== undefined)
    return managerCommands(managers[0], false);
  if (choice !== "lefthook") return [];
  // Match init's filename precedence, including an unreadable preferred file.
  const source =
    managers[(await lefthookFilename(root)) === "lefthook.yaml" ? 2 : 1];
  return source === undefined ? [] : managerCommands(source, true);
}

function firstManagedUpdate(
  candidates: readonly (readonly [string, boolean])[],
  command: string,
): HookUpdateNotice | undefined {
  for (const [source, layout] of candidates) {
    const hook = hasZedbeeScanCommand(source, "pre-merge-commit")
      ? "pre-merge-commit"
      : "pre-commit";
    const reason = managedUpdateReason(source, command, hook, layout);
    if (reason !== undefined) return managedHookUpdateNotice(hook, reason);
  }
  return undefined;
}

/** Advice for repositories without a Husky layout at either Git hook path. */
async function inspectManagedHooks(
  root: string,
  effectivePath: string,
  scripts: ReadonlySet<string>,
  command: string | undefined,
  huskyOptedOut: boolean,
): Promise<HuskyAdvice> {
  const managers = await Promise.all(
    ["package.json", "lefthook.yml", "lefthook.yaml"].map((name) =>
      readHookData(join(root, name)),
    ),
  );
  const choice = await detectHookChoice(root, {
    manifest:
      managers[0] === undefined ? undefined : record(JSON.parse(managers[0])),
  });
  if (choice === "none") return {};
  if (
    choice === "husky" &&
    (await huskyBodyUnreachable(root, effectivePath, scripts))
  )
    return {
      huskyPreCommit: { active: false, shared: false },
      ...(huskyOptedOut ? {} : { hookUpdate: HUSKY_ACTIVATION_NOTICE }),
    };
  if (command === undefined) return {};
  const sources = await Promise.all(
    [...scripts].map((path) => readHookData(path)),
  );
  const candidates = [
    ...sources
      .filter((source): source is string => source !== undefined)
      .map((source) => [source, true] as const),
    ...(await managerSources(root, choice, managers)).map(
      (source) => [source, choice !== "lefthook"] as const,
    ),
  ];
  const hookUpdate = firstManagedUpdate(candidates, command);
  return hookUpdate === undefined ? {} : { hookUpdate };
}

async function inspectHooks(
  root: string,
  command: string | undefined,
  huskyOptedOut: boolean,
): Promise<HuskyAdvice> {
  const git = new GitClient(root);
  const [gitDirs, ...hookResults] = await Promise.all([
    git.run(["rev-parse", "--git-common-dir", "--absolute-git-dir"]),
    ...HOOK_NAMES.map((name) =>
      git.run(["rev-parse", "--git-path", `hooks/${name}`]),
    ),
  ]);
  const { common, sharedOwner } = await sharedHookOwner(root, gitDirs.stdout);
  const paths = hookResults.map((hook) => resolve(root, hook.stdout));
  const scripts = new Set(
    paths.filter(
      (path) => contained(root, path) || contained(join(common, "hooks"), path),
    ),
  );
  const [localHusky, sharedHusky] = await Promise.all([
    huskyHooks(root, paths),
    sharedOwner === undefined
      ? new Map<ScanHookName, HuskyHook>()
      : huskyHooks(sharedOwner, paths),
  ]);
  if (sharedHusky.size > 0)
    return resolveHuskyMaintenance(sharedHusky, command, true, huskyOptedOut);
  if (localHusky.size > 0)
    return resolveHuskyMaintenance(localHusky, command, false, huskyOptedOut);
  return inspectManagedHooks(root, paths[0]!, scripts, command, huskyOptedOut);
}

/** Share installation selection and bounded hook inspection across scan and doctor. */
export async function inspectHookMaintenance(
  repositoryRoot: string,
  huskyOptedOut = process.env.HUSKY === "0",
): Promise<HookMaintenance> {
  const installedCliCommand = await resolveInstalledCliCommand(
    repositoryRoot,
  ).catch(() => undefined);
  const result =
    installedCliCommand === undefined ? {} : { installedCliCommand };

  try {
    const root = await realpath(repositoryRoot);
    const command =
      installedCliCommand === undefined
        ? undefined
        : installedHookCommand(installedCliCommand[1]!);
    return { ...result, ...(await inspectHooks(root, command, huskyOptedOut)) };
  } catch {
    // Setup advice must never change analysis outcomes or prevent a scan.
    return result;
  }
}
