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
import { isRecord } from "../../../shared/is-record.js";
import { compareCodeUnits } from "../../../shared/compare.js";

const BUN = "oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6";

const LOCK_MANAGERS: Readonly<Record<string, InstallManager>> =
  LOCKFILE_MANAGERS;

export type Step = Record<string, unknown>;

function safeWorkflowValue(value: string): string {
  if (value.includes("${{") || /[\x00-\x1f\x7f]/u.test(value))
    throw new Error(
      "A project folder cannot be represented safely in the GitHub workflow.",
    );
  return value;
}

function managerVersion(value: unknown, manager: string): string | undefined {
  if (typeof value !== "string" || !value.startsWith(`${manager}@`))
    return undefined;
  const version = value.slice(manager.length + 1).split("+")[0]!;
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version))
    throw new Error(
      "The declared package manager must have an exact version for GitHub setup.",
    );
  return version;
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

function lockedInstalls(lockfiles: readonly string[]): Map<string, Install> {
  const installs = new Map<string, Install>();
  for (const lock of lockfiles) {
    const directory = posix.dirname(lock);
    const manager = LOCK_MANAGERS[posix.basename(lock)];
    if (manager === undefined) continue;
    const previous = installs.get(directory);
    if (previous !== undefined && previous.manager !== manager)
      throw new Error(
        "Multiple package-manager lockfiles share a folder; choose one before generating a workflow.",
      );
    installs.set(directory, { manager, locked: true });
  }
  return installs;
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
  const installs = lockedInstalls(inspection.lockfiles);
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
    const { packageManager } = manifests.get(relativeRoot)!;
    const declared =
      typeof packageManager === "string"
        ? namedPackageManager(packageManager)
        : undefined;
    installs.set(relativeRoot, {
      manager: declared ?? fallback,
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
  const major = version === undefined ? 1 : Number(version.split(".")[0]);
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
    throw new Error("Modern Yarn needs an exact packageManager version.");
}

/** A pnpm release that reads the lockfile; from pnpm 9, older ones fail. */
async function pnpmVersionForLockfile(
  registry: SnapshotRegistry,
  directory: string,
): Promise<string | undefined> {
  const path = posix.join(directory, "pnpm-lock.yaml");
  if (registry.resolve(path)?.targetKind !== "file") return undefined;
  const format = /^lockfileVersion:\s*['"]?(\d+)/mu.exec(
    await readContainedFile(registry, path),
  )?.[1];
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
            with: { "bun-version": version ?? "1.2.23" },
          },
        ]
      : []),
    {
      name: `Install project dependencies (${directory})`,
      "working-directory": directory,
      run:
        tool === undefined ? run : `npm exec --yes --package=${tool} -- ${run}`,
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
    let version = managerVersion(
      project.manifests.get(directory)?.packageManager,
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
