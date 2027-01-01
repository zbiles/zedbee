import type { InstallManager } from "../../../core/project/install-manager.js";
import { namedPackageManager } from "../../../core/project/package-manager.js";
import { defined } from "../../../shared/defined.js";
import { posix } from "node:path";
import { LOCKFILE_MANAGERS } from "../../../core/project/package-manager.js";
import { readContainedFile } from "../../../core/files/read-contained-file.js";
import type { RepositoryInspection } from "../../../core/project/types.js";
import { captureWorkingTreeRegistry } from "../../../core/files/working-tree-registry.js";
import { parsePackageManifest } from "../../../core/project/package-manifest.js";
import { matchesWorkspacePattern } from "../../../core/project/workspace-patterns.js";
import { readPnpmWorkspacePatterns } from "../../../core/project/pnpm-workspace.js";
import type { SnapshotRegistry } from "../../../core/files/snapshot-registry.js";
import { folderLabel } from "../../../shared/repository-path.js";
import { isRecord } from "../../../shared/is-record.js";
import { compareCodeUnits } from "../../../shared/compare.js";

const BUN = "oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6";

/** Reads every lockfile Bun has written so far; releases before 1.4 do not. */
const DEFAULT_BUN = "1.5.0";

const LOCK_MANAGERS: Readonly<Record<string, InstallManager>> =
  LOCKFILE_MANAGERS;

export type Step = Record<string, unknown>;

/** Why a workflow cannot be written, worded for the person running setup. */
export class WorkflowRefusal extends Error {
  override readonly name = "WorkflowRefusal";
}

function safeWorkflowValue(value: string): string {
  if (value.includes("${{") || /[\x00-\x1f\x7f]/u.test(value))
    throw new WorkflowRefusal(
      "A project folder's name cannot be written safely in a GitHub workflow. Rename the folder.",
    );
  return value;
}

const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
/** Ranges that are safe to write in a shell command, such as ^10 or ~4.9. */
const SIMPLE_RANGE = /^[\^~]?\d+(?:\.\d+){0,2}$/u;

/** The manager's version from `packageManager`, or else from `devEngines`. */
function declaredVersion(
  directory: string,
  manifest: Record<string, unknown> | undefined,
  manager: InstallManager,
): string | undefined {
  if (manifest === undefined) return undefined;
  const value = parsePackageManifest(manifest, directory).packageManager;
  if (value === undefined || !value.startsWith(`${manager}@`)) return undefined;
  const version = value.slice(manager.length + 1).split("+")[0]!;
  if (EXACT_VERSION.test(version)) return version;
  if (manifest.packageManager === undefined)
    return SIMPLE_RANGE.test(version) ? version : undefined;
  throw new WorkflowRefusal(
    `"packageManager" in the package.json of ${folderLabel(directory)} needs an exact version, such as ${manager}@1.2.3.`,
  );
}

interface ProjectManifests {
  readonly registry: SnapshotRegistry;
  readonly manifests: ReadonlyMap<string, Record<string, unknown>>;
  readonly workspacePatterns: ReadonlyMap<string, readonly string[]>;
}

async function readManifests(
  root: string,
  inspection: RepositoryInspection,
): Promise<ProjectManifests> {
  const registry = await captureWorkingTreeRegistry(root);
  const manifests = new Map<string, Record<string, unknown>>();
  const workspacePatterns = new Map<string, readonly string[]>();
  for (const workspace of inspection.workspaces) {
    const parsed: unknown = JSON.parse(
      await readContainedFile(registry, workspace.manifestPath),
    );
    if (!isRecord(parsed))
      throw new Error("Invalid package manifest for workflow setup.");
    manifests.set(workspace.relativeRoot, parsed);
    workspacePatterns.set(
      workspace.relativeRoot,
      Object.freeze([
        ...parsePackageManifest(parsed, workspace.manifestPath)
          .workspacePatterns,
        ...(await readPnpmWorkspacePatterns(
          { registry, readHooks: () => undefined },
          workspace.relativeRoot,
        )),
      ]),
    );
  }
  return { registry, manifests, workspacePatterns };
}

interface Install {
  readonly manager: InstallManager;
  readonly locked: boolean;
}

/** The manager whose lockfile counts when a folder has several. */
function lockfileOwner(
  directory: string,
  managers: ReadonlySet<InstallManager>,
  declared: InstallManager | undefined,
): InstallManager {
  if (declared !== undefined && managers.has(declared)) return declared;
  // A stray `npm install` leaves an npm lockfile beside another manager's.
  const [first, second] = [...managers].filter(
    (manager) => managers.size === 1 || manager !== "npm",
  );
  if (second !== undefined)
    throw new WorkflowRefusal(
      `There are lockfiles from ${first} and ${second} in ${folderLabel(directory)}. Keep one, or name the package manager in "packageManager" in its package.json.`,
    );
  return first!;
}

function lockedInstalls(
  lockfiles: readonly string[],
  declaredManager: (directory: string) => InstallManager | undefined,
): Map<string, Install> {
  const managers = new Map<string, Set<InstallManager>>();
  for (const lock of lockfiles) {
    const directory = safeWorkflowValue(posix.dirname(lock));
    const manager = LOCK_MANAGERS[posix.basename(lock)];
    if (manager === undefined) continue;
    managers.set(
      directory,
      (managers.get(directory) ?? new Set()).add(manager),
    );
  }
  return new Map(
    [...managers].map(([directory, found]) => [
      directory,
      {
        manager: lockfileOwner(directory, found, declaredManager(directory)),
        locked: true,
      },
    ]),
  );
}

/** Whether an install in a parent folder already covers this workspace. */
function isInstalledByParent(
  relativeRoot: string,
  directories: Iterable<string>,
  workspacePatterns: ReadonlyMap<string, readonly string[]>,
): boolean {
  return [...directories].some(
    (directory) =>
      (directory === "." || relativeRoot.startsWith(`${directory}/`)) &&
      matchesWorkspacePattern(
        posix.relative(directory, relativeRoot),
        workspacePatterns.get(directory) ?? [],
      ),
  );
}

/** Every folder that needs its own install, by lockfile or declaration. */
function requiredInstalls(
  inspection: RepositoryInspection,
  { manifests, workspacePatterns }: ProjectManifests,
): ReadonlyMap<string, Install> {
  const declaredManager = (directory: string) => {
    const manifest = manifests.get(directory);
    return manifest === undefined
      ? undefined
      : namedPackageManager(
          parsePackageManifest(manifest, directory).packageManager ?? "",
        );
  };
  const installs = lockedInstalls(inspection.lockfiles, declaredManager);
  const fallback =
    inspection.packageManager === "unknown" ? "npm" : inspection.packageManager;
  for (const {
    relativeRoot,
    dependencyDeclarations,
  } of inspection.workspaces) {
    if (
      installs.has(relativeRoot) ||
      isInstalledByParent(relativeRoot, installs.keys(), workspacePatterns)
    )
      continue;
    if (
      dependencyDeclarations.length === 0 &&
      (workspacePatterns.get(relativeRoot)?.length ?? 0) === 0
    )
      continue;
    installs.set(relativeRoot, {
      manager: declaredManager(relativeRoot) ?? fallback,
      locked: false,
    });
  }
  return installs;
}

interface InstallCommand {
  readonly run: string;
  /** The exact package `npm exec` runs the command with. */
  readonly tool?: string;
  readonly env?: Readonly<Record<string, string>>;
}

function yarnCommand(
  locked: boolean,
  version: string | undefined,
): InstallCommand {
  const major = version === undefined ? 1 : Number(/\d+/u.exec(version)![0]);
  if (major < 2)
    return {
      run: `yarn install${locked ? " --frozen-lockfile" : ""} --ignore-scripts`,
      tool: `yarn@${version ?? "1.22.22"}`,
    };
  return {
    run: `yarn install${locked ? " --immutable" : ""} ${major === 2 ? "--skip-builds" : "--mode=skip-build"}`,
    tool: `@yarnpkg/cli-dist@${version}`,
    env: {
      YARN_ENABLE_SCRIPTS: "false",
      YARN_ENABLE_IMMUTABLE_INSTALLS: locked ? "true" : "false",
      YARN_NODE_LINKER: "node-modules",
    },
  };
}

/** Installs without lifecycle scripts, from the lockfile when there is one. */
const INSTALL_COMMANDS: Readonly<
  Record<
    InstallManager,
    (locked: boolean, version: string | undefined) => InstallCommand
  >
> = {
  npm: (locked, version) => ({
    run: locked ? "npm ci --ignore-scripts" : "npm install --ignore-scripts",
    ...(version === undefined ? {} : { tool: `npm@${version}` }),
  }),
  pnpm: (locked, version) => ({
    run: `pnpm install${locked ? " --frozen-lockfile" : ""} --ignore-scripts`,
    tool: `pnpm@${version ?? "10.18.0"}`,
  }),
  yarn: yarnCommand,
  bun: (locked) => ({
    run: `bun install${locked ? " --frozen-lockfile" : ""} --ignore-scripts --network-concurrency=8`,
  }),
};

async function assertYarnVersionKnown(
  registry: SnapshotRegistry,
  directory: string,
): Promise<void> {
  const path = posix.join(directory, "yarn.lock");
  if (registry.resolve(path)?.targetKind !== "file") return;
  if (/^__metadata:\s*$/mu.test(await readContainedFile(registry, path)))
    throw new WorkflowRefusal(
      `The yarn.lock in ${folderLabel(directory)} needs Yarn 2 or later. Name the exact version in "packageManager" in its package.json, such as yarn@4.9.2.`,
    );
}

/** pnpm writes its own version in the lockfile of a project that names one. */
const RECORDED_PNPM =
  /^ +packageManagerDependencies:[^]*?^ +pnpm:\s+specifier:.*\s+version: ['"]?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/mu;

/** A pnpm release that reads the lockfile. Older ones than wrote it can fail. */
async function pnpmVersionForLockfile(
  registry: SnapshotRegistry,
  directory: string,
): Promise<string | undefined> {
  const path = posix.join(directory, "pnpm-lock.yaml");
  if (registry.resolve(path)?.targetKind !== "file") return undefined;
  const lockfile = await readContainedFile(registry, path);
  const recorded = RECORDED_PNPM.exec(lockfile)?.[1];
  if (recorded !== undefined) return recorded;
  const format = /^lockfileVersion:\s*['"]?(\d+)/mu.exec(lockfile)?.[1];
  if (format === "5") return "7.33.7";
  return format === "6" ? "8.15.9" : undefined;
}

function installSteps(
  directory: string,
  { manager, locked }: Install,
  version: string | undefined,
): Step[] {
  const { run, tool, env } = INSTALL_COMMANDS[manager](locked, version);
  return [
    ...(manager === "bun"
      ? [
          {
            name: `Use Bun (${directory})`,
            uses: BUN,
            with: { "bun-version": version ?? DEFAULT_BUN },
          },
        ]
      : []),
    {
      name: `Install project dependencies (${directory})`,
      "working-directory": directory,
      run:
        tool === undefined
          ? run
          : // From outside the project: npm refuses to run in one whose
            // `devEngines` names another package manager.
            `npm exec --yes --prefix "$RUNNER_TEMP" --package=${tool} -- ${run}`,
      ...defined({ env }),
    },
  ];
}

/** Workflow steps that install what the repository declares, or a refusal. */
export async function dependencySteps(
  root: string,
  inspection: RepositoryInspection,
): Promise<Step[]> {
  const project = await readManifests(root, inspection);
  const steps: Step[] = [];
  for (const [directory, install] of [
    ...requiredInstalls(inspection, project),
  ].sort(([a], [b]) => compareCodeUnits(a, b))) {
    safeWorkflowValue(directory);
    let version = declaredVersion(
      directory,
      project.manifests.get(directory),
      install.manager,
    );
    if (install.manager === "yarn" && version === undefined)
      await assertYarnVersionKnown(project.registry, directory);
    if (install.manager === "pnpm")
      version ??= await pnpmVersionForLockfile(project.registry, directory);
    steps.push(...installSteps(directory, install, version));
  }
  return steps;
}
