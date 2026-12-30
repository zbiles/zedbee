import { sharedHookOwner } from "./managers/shared-owner.js";
import { resolveRawGitHookPath } from "./managers/raw-hook-path.js";
import { lstat, realpath } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { resolveInstalledCliCommand, type ScanHookName } from "./command.js";
import { shellQuote } from "./installed-command.js";
import { GitClient } from "../git/client.js";
import { isRecord } from "../shared/is-record.js";
import { initFileChange, type InitFileChange } from "../shared/file-change.js";
import type {
  InitHookActivation,
  InitHookChoice,
  ResolvedHookChoice,
} from "./types.js";
import {
  hasZedbeeScanCommand,
  delegatesToPreCommit,
  mergeHookCommand,
  managedUpdateReason,
  refreshManagedHookBody,
  updateHuskyHook,
  ZEDBEE_COMMAND,
} from "./managers/husky.js";
import { lefthookFilename, updateLefthookConfig } from "./managers/lefthook.js";
import { updateRawGitHook } from "./managers/raw-git.js";
import { updateSimpleGitHooksManifest } from "./managers/simple-git-hooks.js";
import { managedHookUpdateNotice } from "./notice-messages.js";
import { hasLefthookRunCommand } from "./state.js";
import { readHuskyHook } from "./managers/husky-state.js";
import {
  hasHookExecutePermission,
  hookFile,
  hooksPathValue,
  huskyLineEndingChange,
  TRACKED_HOOK_NAMES,
  TRACKED_HUSKY_STAGING,
  TRACKED_HUSKY_STAGING_COMMANDS,
  TRACKED_HUSKY_STAGING_INTRO,
  TRACKED_INSTALL_SCRIPT,
  trackedRuntimeChanges,
  trackedRuntimePolicy,
  trackedRuntimeNeedsStaging,
  validateLocalHookMigration,
  readRegularHookFile,
  type HookFile,
} from "./install.js";

export interface DetectedHookIntegration {
  readonly hook: ResolvedHookChoice;
  readonly change?: InitFileChange;
  readonly activation: InitHookActivation;
  readonly changes?: readonly InitFileChange[];
  readonly hooksPathChange?: Readonly<{
    before: string | null;
    after: ".husky/_";
  }>;
}

const ACTIVE_DIRECT = (hook: ResolvedHookChoice): InitHookActivation =>
  Object.freeze({
    status: "active",
    message: `The proposed ${hook} pre-commit and pre-merge-commit hooks invoke Zedbee.`,
  });

function pendingManager(hook: "lefthook" | "simple-git-hooks") {
  return hook === "lefthook"
    ? Object.freeze({
        status: "pending" as const,
        message:
          "Lefthook configuration will invoke Zedbee, but initialization cannot safely activate its Git hooks without running project tooling.",
        remediation:
          "After reviewing the project tooling, run lefthook install to activate both configured hooks.",
      })
    : Object.freeze({
        status: "pending" as const,
        message:
          "simple-git-hooks configuration will invoke Zedbee, but initialization cannot safely activate its Git hooks without running project tooling.",
        remediation:
          "After reviewing the project tooling, run npx --no-install simple-git-hooks to activate both configured hooks.",
      });
}

async function managerActivation(
  root: string,
  hook: "lefthook" | "simple-git-hooks",
  commands: Readonly<Record<ScanHookName, string>>,
): Promise<InitHookActivation> {
  try {
    const active = await Promise.all(
      (["pre-commit", "pre-merge-commit"] as const).map(async (name) => {
        const installed = await existingAbsoluteFile(
          await rawGitHookPath(root, name),
        );
        return (
          installed !== undefined &&
          hasHookExecutePermission(installed.mode) &&
          (hook === "lefthook"
            ? hasLefthookRunCommand(installed.contents, name)
            : hasZedbeeScanCommand(installed.contents, name) &&
              refreshManagedHookBody(
                installed.contents,
                commands[name],
                name,
              ) === installed.contents)
        );
      }),
    );
    if (active.every(Boolean)) {
      return Object.freeze({
        status: "active",
        message: `Both active ${hook} Git hooks invoke the proposed Zedbee commands.`,
      });
    }
  } catch {
    // A manager config can still be proposed, but activation stays explicit.
  }
  return pendingManager(hook);
}

type ExistingFile = HookFile;

async function existingFile(
  root: string,
  relativePath: string,
): Promise<ExistingFile | undefined> {
  return hookFile(root, relativePath);
}

async function existingAbsoluteFile(
  path: string,
): Promise<ExistingFile | undefined> {
  return readRegularHookFile(path, "Zedbee refused an unsafe hook target.");
}

export function rawGitHookPath(
  root: string,
  hookName: ScanHookName = "pre-commit",
): Promise<string> {
  return resolveRawGitHookPath(root, hookName, false);
}

export async function customGitHookPath(
  root: string,
  hookName: ScanHookName = "pre-commit",
): Promise<string | undefined> {
  if (hookName !== "pre-commit" && hookName !== "pre-merge-commit")
    throw new Error("Zedbee refused an unsafe hook target.");
  const git = new GitClient(root);
  const configured = await git.run(["config", "--get", "core.hooksPath"], {
    reject: false,
  });
  if (configured.exitCode !== 0 || configured.stdout === "") return undefined;
  const canonicalRoot = await realpath(root);
  const directory = resolve(canonicalRoot, configured.stdout);
  const fromRoot = relative(canonicalRoot, directory);
  if (
    fromRoot === "" ||
    isAbsolute(fromRoot) ||
    fromRoot === ".." ||
    fromRoot.startsWith(`..${sep}`) ||
    fromRoot.split(sep).includes(".git")
  ) {
    throw new Error("Zedbee refused an unsafe hook target.");
  }
  let ancestor = canonicalRoot;
  for (const part of fromRoot.split(sep)) {
    ancestor = join(ancestor, part);
    try {
      const state = await lstat(ancestor);
      if (state.isSymbolicLink() || !state.isDirectory())
        throw new Error("Zedbee refused an unsafe hook target.");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return join(directory, hookName);
}

async function huskyActivation(root: string): Promise<InitHookActivation> {
  try {
    const active = await Promise.all(
      (["pre-commit", "pre-merge-commit"] as const).map(async (name) => {
        const path = await customGitHookPath(root, name);
        if (path === undefined) return false;
        const state = await readHuskyHook(root, path, name);
        // A direct path for a new hook becomes executable when applied.
        return (
          state?.reachable === true ||
          (state?.dispatcher === false &&
            state.source === undefined &&
            (await existingFile(root, `.husky/${name}`)) === undefined)
        );
      }),
    );
    if (active.every(Boolean)) return ACTIVE_DIRECT("husky");
  } catch {
    /* Configuration alone does not establish activation. */
  }
  return Object.freeze({
    status: "pending",
    message:
      "The tracked pre-commit and pre-merge-commit hooks are configured, but both Git dispatchers are not active.",
    remediation:
      "After reviewing the project tooling, run its existing hook installation command to activate both hooks.",
  });
}

async function exists(root: string, relativePath: string): Promise<boolean> {
  try {
    await lstat(join(root, relativePath));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function packageData(
  root: string,
): Promise<Record<string, unknown> | undefined> {
  const file = await existingFile(root, "package.json");
  if (file === undefined) return undefined;
  const parsed: unknown = JSON.parse(file.contents);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(
      "Zedbee could not inspect package.json for hook integration.",
    );
  }
  return parsed as Record<string, unknown>;
}

function dependencyNames(
  manifest: Record<string, unknown> | undefined,
): Set<string> {
  const names = new Set<string>();
  for (const field of ["dependencies", "devDependencies"] as const) {
    const value = manifest?.[field];
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      Object.keys(value).forEach((name) => names.add(name));
    }
  }
  return names;
}

/** Data-only selection shared by setup and read-only hook maintenance advice. */
async function sharedHuskyOwner(root: string): Promise<string | undefined> {
  const git = new GitClient(root);
  const configured = await hooksPathValue(root);
  if (configured === null || !isAbsolute(configured)) return undefined;
  const dirs = await git.run([
    "rev-parse",
    "--git-common-dir",
    "--absolute-git-dir",
  ]);
  const { sharedOwner: owner } = await sharedHookOwner(root, dirs.stdout);
  if (owner === undefined) return undefined;
  const configuredOwner = await realpath(dirname(dirname(configured)));
  for (const path of [join(owner, ".husky"), join(owner, ".husky", "_")]) {
    try {
      const state = await lstat(path);
      if (!state.isDirectory() || state.isSymbolicLink()) return undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return basename(configured) === "_" &&
    basename(dirname(configured)) === ".husky" &&
    configuredOwner === owner
    ? owner
    : undefined;
}

export async function detectHookChoice(
  root: string,
  inspected?: { readonly manifest: Record<string, unknown> | undefined },
): Promise<ResolvedHookChoice> {
  if (
    inspected === undefined &&
    (await sharedHuskyOwner(root).catch(() => undefined))
  )
    return "husky";
  try {
    const custom = await customGitHookPath(root);
    if (
      custom !== undefined &&
      custom !== resolve(root, ".husky/pre-commit") &&
      custom !== resolve(root, ".husky/_/pre-commit")
    )
      return "custom";
  } catch {
    return "none";
  }
  const manifest =
    inspected === undefined ? await packageData(root) : inspected.manifest;
  const dependencies = dependencyNames(manifest);
  if (
    (
      await Promise.all(
        TRACKED_HOOK_NAMES.map((name) => exists(root, `.husky/${name}`)),
      )
    ).some(Boolean) ||
    dependencies.has("husky")
  ) {
    return "husky";
  }
  if (
    (await exists(root, "lefthook.yml")) ||
    (await exists(root, "lefthook.yaml")) ||
    dependencies.has("lefthook")
  ) {
    return "lefthook";
  }
  if (
    manifest?.["simple-git-hooks"] !== undefined ||
    dependencies.has("simple-git-hooks")
  ) {
    return "simple-git-hooks";
  }
  try {
    await rawGitHookPath(root);
    return "raw";
  } catch {
    return "none";
  }
}

async function changedFile(
  root: string,
  relativePath: string,
  update: (before: string | null) => string,
  defaultMode: number,
): Promise<InitFileChange> {
  const file = await existingFile(root, relativePath);
  const before = file?.contents ?? null;
  return initFileChange(
    relativePath,
    before,
    update(before),
    file?.mode ?? defaultMode,
  );
}

type HookCommands = Readonly<Record<ScanHookName, string>>;

const TRACKED_PREPARE = "node .husky/install.mjs";

/** package.json with the tracked installer appended to its prepare script. */
function withTrackedPrepare(contents: string): string {
  const data: unknown = JSON.parse(contents);
  if (!isRecord(data))
    throw new Error(
      "Zedbee could not inspect package.json for hook integration.",
    );
  const scripts = data.scripts ?? {};
  if (!isRecord(scripts)) throw new Error("Invalid package scripts.");
  const prepare = scripts.prepare;
  if (prepare !== undefined && typeof prepare !== "string")
    throw new Error("Invalid prepare script.");
  scripts.prepare = prepare
    ? `${prepare} && ${TRACKED_PREPARE}`
    : TRACKED_PREPARE;
  data.scripts = scripts;
  return `${JSON.stringify(data, null, 2)}\n`;
}

async function trackedHookIntegration(
  repositoryRoot: string,
  commands: HookCommands,
  shareRuntime = true,
): Promise<DetectedHookIntegration> {
  const beforePath = await hooksPathValue(repositoryRoot);
  if (
    !shareRuntime &&
    (await trackedRuntimePolicy(repositoryRoot)) !== "untracked"
  )
    throw new Error(
      "Repository-only setup cannot safely change an existing tracked Husky runtime.",
    );
  if (beforePath !== null)
    throw new Error("Zedbee will not replace an existing hook integration.");
  const manifest = await existingFile(repositoryRoot, "package.json");
  if (manifest === undefined)
    throw new Error("Tracked hook setup requires package.json.");
  const manifestAfter = withTrackedPrepare(manifest.contents);
  const installer = await hookFile(repositoryRoot, ".husky/install.mjs");
  if (installer !== undefined && installer.contents !== TRACKED_INSTALL_SCRIPT)
    throw new Error("Existing hook installer must be preserved.");
  const changes = [
    initFileChange(
      "package.json",
      manifest.contents,
      manifestAfter,
      manifest.mode,
    ),
    initFileChange(
      ".husky/install.mjs",
      installer?.contents ?? null,
      TRACKED_INSTALL_SCRIPT,
      0o644,
    ),
  ];
  await validateLocalHookMigration(
    repositoryRoot,
    commands["pre-commit"],
    commands["pre-merge-commit"],
  );
  for (const name of ["pre-commit", "pre-merge-commit"] as const) {
    changes.push(
      await changedFile(
        repositoryRoot,
        `.husky/${name}`,
        (before) =>
          updateHuskyHook(
            before?.replaceAll("\r\n", "\n"),
            commands[name],
            name,
          ),
        0o755,
      ),
    );
  }
  const runtime = await trackedRuntimeChanges(repositoryRoot);
  if (runtime === undefined)
    throw new Error("Zedbee will not replace a customized Husky dispatcher.");
  if (shareRuntime) changes.push(await huskyLineEndingChange(repositoryRoot));
  changes.push(...runtime);
  return Object.freeze({
    hook: "husky",
    changes,
    hooksPathChange: { before: beforePath, after: ".husky/_" as const },
    activation: {
      status: "active" as const,
      message: "The proposed tracked hooks activate in this checkout.",
      runtimeTracking: shareRuntime
        ? ("tracked" as const)
        : ("ordinary" as const),
      ...(shareRuntime
        ? {
            worktreeSupport: true,
            remediation: `${TRACKED_HUSKY_STAGING}\nCommit the prepare script in package.json too. Teammates activate hooks during normal dependency installation.`,
            stagingDetails: {
              intro: TRACKED_HUSKY_STAGING_INTRO,
              commands: TRACKED_HUSKY_STAGING_COMMANDS,
              prepareScript: true,
            },
          }
        : {
            message:
              "The hooks activate in this checkout. Run the repository's normal hook setup in each fresh checkout; Git can accept commits without Swarm when dispatchers are missing.",
            interactiveMessage: "",
          }),
    },
  });
}

/** Explicit tracked setup may only replace no hooks path or the tracked one. */
async function assertTrackedHuskyTarget(
  repositoryRoot: string,
  existingPath: string | null,
  commands: HookCommands,
): Promise<void> {
  if (existingPath !== null && existingPath !== ".husky/_")
    throw new Error("Zedbee will not replace an existing hook integration.");
  if (existingPath === null)
    await validateLocalHookMigration(
      repositoryRoot,
      commands["pre-commit"],
      commands["pre-merge-commit"],
    );
}

function huskyHookChanges(
  repositoryRoot: string,
  normalizeLineEndings: boolean,
  commands: HookCommands,
): Promise<InitFileChange[]> {
  return Promise.all(
    (["pre-commit", "pre-merge-commit"] as const).map((name) =>
      changedFile(
        repositoryRoot,
        `.husky/${name}`,
        (before) =>
          updateHuskyHook(
            normalizeLineEndings ? before?.replaceAll("\r\n", "\n") : before,
            commands[name],
            name,
          ),
        0o755,
      ),
    ),
  );
}

function huskyUpdateNotices(
  changes: readonly InitFileChange[],
  command: string,
): string[] {
  return changes.flatMap((change, index) => {
    if (change.before === null) return [];
    const name = index === 0 ? "pre-commit" : "pre-merge-commit";
    const reason = managedUpdateReason(change.before, command, name);
    return reason === undefined
      ? []
      : [managedHookUpdateNotice(name, reason).message];
  });
}

function ordinaryHuskyActivation(
  activation: InitHookActivation,
  policy: "untracked" | "partial" | "tracked",
  notices: readonly string[],
  cli: string,
): InitHookActivation {
  const advice =
    policy === "tracked"
      ? ""
      : (policy === "partial"
          ? " The Husky runtime is partially tracked; ordinary refresh preserves it."
          : "") +
        ` In a fresh checkout, Git can accept commits without running Swarm if Husky's ignored dispatcher is missing. Run the repository's normal Husky setup in each fresh checkout. Where supported, run ${cli} init --hook tracked, review and commit the indicated stock runtime and hook files, then bring that commit into each worktree.`;
  return {
    ...activation,
    runtimeTracking: policy === "untracked" ? "ordinary" : policy,
    message: [`${activation.message}${advice}`, ...notices].join(" "),
    interactiveMessage: [
      ...(activation.status === "active" ? [] : [activation.message]),
      ...(policy === "tracked"
        ? []
        : [
            `Fresh worktrees need Husky setup. To track the runtime, run ${cli} init --hook tracked.`,
          ]),
      ...notices,
    ].join(" "),
  };
}

function trackedHuskyActivation(
  activation: InitHookActivation,
  settled: boolean,
  stageRuntime: boolean,
  notices: readonly string[],
): InitHookActivation {
  const message = [
    settled
      ? "The proposed tracked hooks activate in this checkout."
      : activation.message,
    ...notices,
  ].join(" ");
  if (settled)
    return {
      status: "active",
      runtimeTracking: "tracked",
      worktreeSupport: true,
      notices,
      message,
      ...(stageRuntime
        ? {
            remediation: TRACKED_HUSKY_STAGING,
            stagingDetails: {
              intro: TRACKED_HUSKY_STAGING_INTRO,
              commands: TRACKED_HUSKY_STAGING_COMMANDS,
              prepareScript: false,
            },
          }
        : {}),
    };
  return {
    status: activation.status,
    runtimeTracking: "tracked",
    message,
    ...(activation.remediation === undefined
      ? {}
      : { remediation: activation.remediation }),
    ...(stageRuntime
      ? {
          staging: TRACKED_HUSKY_STAGING,
          stagingDetails: {
            intro: TRACKED_HUSKY_STAGING_INTRO,
            commands: TRACKED_HUSKY_STAGING_COMMANDS,
            prepareScript: false,
          },
        }
      : {}),
  };
}

async function huskyHookIntegration(
  repositoryRoot: string,
  explicitTracked: boolean,
  commands: HookCommands,
  repositoryOnly = false,
): Promise<DetectedHookIntegration> {
  const owner = await sharedHuskyOwner(repositoryRoot).catch(() => undefined);
  if (owner !== undefined && !explicitTracked) {
    const names = ["pre-commit", "pre-merge-commit"] as const;
    const states = await Promise.all(
      names.map((name) =>
        readHuskyHook(owner, join(owner, ".husky", "_", name), name),
      ),
    );
    const active = states.every((state, index) => {
      const name = names[index]!;
      return (
        state?.reachable === true &&
        state.source !== undefined &&
        (hasZedbeeScanCommand(state.source, name) ||
          (name === "pre-merge-commit" &&
            delegatesToPreCommit(state.source) &&
            hasZedbeeScanCommand(states[0]?.source ?? "", "pre-commit"))) &&
        managedUpdateReason(state.source, commands["pre-commit"], name) ===
          undefined
      );
    });
    return Object.freeze({
      hook: "husky" as const,
      activation: Object.freeze({
        status: active ? ("active" as const) : ("pending" as const),
        message: active
          ? "Git uses the main checkout's Husky hooks, which are active and current; this worktree's copies are not used."
          : "Git selects the main checkout's Husky dispatcher path; this worktree's hook copies are not used. The shared hooks could not be confirmed active and current.",
        ...(active
          ? {}
          : {
              remediation:
                "Inspect the shared dispatcher and run zedbee init in the main checkout to review its hooks.",
            }),
      }),
    });
  }
  const existingPath = await hooksPathValue(repositoryRoot);
  const policy = await trackedRuntimePolicy(repositoryRoot);
  if (explicitTracked)
    await assertTrackedHuskyTarget(repositoryRoot, existingPath, commands);
  const runtime =
    !repositoryOnly && (explicitTracked || policy === "tracked")
      ? await trackedRuntimeChanges(repositoryRoot).catch(() => undefined)
      : undefined;
  if (explicitTracked && runtime === undefined)
    throw new Error("Zedbee will not replace a customized Husky dispatcher.");
  const installation = await resolveInstalledCliCommand(repositoryRoot).catch(
    () => undefined,
  );
  const cli =
    installation?.[1] === undefined
      ? "zedbee"
      : `node ${shellQuote(installation[1])}`;
  const activation = await huskyActivation(repositoryRoot);
  const stageRuntime =
    runtime !== undefined && (await trackedRuntimeNeedsStaging(repositoryRoot));
  const changes = await huskyHookChanges(
    repositoryRoot,
    runtime !== undefined,
    commands,
  );
  const notices = huskyUpdateNotices(changes, commands["pre-commit"]);
  return Object.freeze({
    hook: "husky",
    activation:
      runtime === undefined
        ? ordinaryHuskyActivation(activation, policy, notices, cli)
        : trackedHuskyActivation(
            activation,
            explicitTracked || existingPath === ".husky/_",
            stageRuntime,
            notices,
          ),
    ...(explicitTracked && existingPath === null
      ? { hooksPathChange: { before: null, after: ".husky/_" as const } }
      : {}),
    change: changes[0]!,
    changes: [
      ...changes.slice(1),
      ...(runtime === undefined
        ? []
        : [await huskyLineEndingChange(repositoryRoot), ...runtime]),
    ],
  });
}

async function directHookIntegration(
  repositoryRoot: string,
  hook: "custom" | "raw",
  commands: HookCommands,
): Promise<DetectedHookIntegration> {
  const changes = await Promise.all(
    (["pre-commit", "pre-merge-commit"] as const).map(async (name) => {
      const absolutePath =
        hook === "raw"
          ? await rawGitHookPath(repositoryRoot, name)
          : await customGitHookPath(repositoryRoot, name);
      if (absolutePath === undefined)
        throw new Error("No tracked Git hooks path is configured.");
      const relativePath =
        hook === "raw"
          ? `.git/hooks/${name}`
          : relative(repositoryRoot, absolutePath).split(sep).join("/");
      const file = await existingAbsoluteFile(absolutePath);
      return initFileChange(
        relativePath,
        file?.contents ?? null,
        updateRawGitHook(
          file?.contents,
          commands[name],
          name,
          hook === "raw"
            ? ".git/hooks/pre-commit"
            : relativePath.replace(/pre-merge-commit$/u, "pre-commit"),
        ),
        file?.mode ?? 0o755,
        absolutePath,
      );
    }),
  );
  const disabled = changes.filter(
    (change) => !hasHookExecutePermission(change.mode),
  );
  return Object.freeze({
    hook,
    change: changes[0]!,
    changes: changes.slice(1),
    activation:
      disabled.length === 0
        ? ACTIVE_DIRECT(hook)
        : {
            status: "pending" as const,
            message: "One or more configured hooks need executable permission.",
            remediation: `Make ${disabled.map((change) => change.relativePath).join(" and ")} executable to activate both hooks.`,
          },
  });
}

async function lefthookIntegration(
  repositoryRoot: string,
  commands: HookCommands,
): Promise<DetectedHookIntegration> {
  const relativePath = await lefthookFilename(repositoryRoot);
  return Object.freeze({
    hook: "lefthook",
    activation: await managerActivation(repositoryRoot, "lefthook", commands),
    change: await changedFile(
      repositoryRoot,
      relativePath,
      (before) =>
        updateLefthookConfig(
          updateLefthookConfig(before, commands["pre-commit"]),
          commands["pre-merge-commit"],
          "pre-merge-commit",
        ),
      0o644,
    ),
  });
}

async function simpleGitHooksIntegration(
  repositoryRoot: string,
  commands: HookCommands,
): Promise<DetectedHookIntegration> {
  const file = await existingFile(repositoryRoot, "package.json");
  if (file === undefined)
    throw new Error("simple-git-hooks integration requires package.json.");
  return Object.freeze({
    hook: "simple-git-hooks",
    activation: await managerActivation(
      repositoryRoot,
      "simple-git-hooks",
      commands,
    ),
    change: initFileChange(
      "package.json",
      file.contents,
      updateSimpleGitHooksManifest(
        updateSimpleGitHooksManifest(file.contents, commands["pre-commit"]),
        commands["pre-merge-commit"],
        "pre-merge-commit",
      ),
      file.mode,
    ),
  });
}

export async function detectHookIntegration(
  repositoryRoot: string,
  requested: InitHookChoice,
  command = ZEDBEE_COMMAND,
  mergeCommand = mergeHookCommand(command),
): Promise<DetectedHookIntegration> {
  repositoryRoot = await realpath(repositoryRoot);
  const commands: HookCommands = {
    "pre-commit": command,
    "pre-merge-commit": mergeCommand,
  };
  if (requested === "repository") {
    const existing = await detectHookChoice(repositoryRoot);
    if (existing === "raw" || existing === "none")
      return trackedHookIntegration(repositoryRoot, commands, false);
    if (existing !== "husky")
      throw new Error(
        "Repository hook setup cannot replace the existing hook manager.",
      );
    return huskyHookIntegration(repositoryRoot, false, commands, true);
  }
  if (requested === "tracked") {
    const existing = await detectHookChoice(repositoryRoot);
    if (existing === "raw" || existing === "none")
      return trackedHookIntegration(repositoryRoot, commands);
    if (existing !== "husky")
      return detectHookIntegration(
        repositoryRoot,
        existing,
        command,
        mergeCommand,
      );
    return huskyHookIntegration(repositoryRoot, true, commands);
  }
  const hook =
    requested === "auto" ? await detectHookChoice(repositoryRoot) : requested;
  if (hook === "none")
    return Object.freeze({
      hook,
      activation: Object.freeze({
        status: "not-requested",
        message: "No commit hook integration was requested.",
      }),
    });
  if (hook === "husky")
    return huskyHookIntegration(repositoryRoot, false, commands);
  if (hook === "custom" || hook === "raw")
    return directHookIntegration(repositoryRoot, hook, commands);
  if (hook === "lefthook") return lefthookIntegration(repositoryRoot, commands);
  return simpleGitHooksIntegration(repositoryRoot, commands);
}
