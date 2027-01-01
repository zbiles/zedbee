import { posix } from "node:path";
import type { SnapshotRegistry } from "../../../core/files/snapshot-registry.js";
import { captureImportableRegistry } from "../../../core/files/capture-snapshot-registry.js";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../../../core/project/types.js";
import { owningWorkspace } from "../../../core/project/workspace-owner.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import type { SnapshotAliases } from "../../../core/checks/compiler/aliases.js";
import { prepareSnapshotAliases } from "../../../core/checks/compiler/prepare-aliases.js";
import { resolveFrameworkEntrypoints } from "./framework-entrypoints.js";
import {
  KnipImportValidator,
  validateWorkspaceImports,
} from "./import-boundary.js";
import { loadKnipHelpers, type KnipHelpers } from "./knip-helpers.js";
import { pinnedKnipModuleUrl } from "../../../core/checks/contract/managed-knip.js";
import type { MissingProbe } from "../data/missing-dependencies.js";
import {
  declaredPackageEntrypoints,
  readManifest,
  relativeToWorkspace,
} from "./package-entrypoints.js";
import {
  scriptPackages,
  scriptWords,
  toolEntrypoints,
} from "./tool-entrypoints.js";
import {
  ISSUE_TYPES,
  type WorkspacePaths,
  type ManagedKnipWorkspace,
  type ManagedKnipConfig,
} from "../contract/knip-config.js";
import { resolveViteEntrypoints } from "./vite-entrypoints.js";

const IGNORE = [
  "**/node_modules/**",
  "**/dist/**",
  "**/build/**",
  "**/coverage/**",
  "**/vendor/**",
] as const;

async function disabledPinnedPlugins(): Promise<
  Readonly<Record<string, false>>
> {
  const pluginModule = (await import(
    pinnedKnipModuleUrl("types", "PluginNames.js")
  )) as { readonly pluginNames?: unknown };
  if (
    !Array.isArray(pluginModule.pluginNames) ||
    pluginModule.pluginNames.some(
      (name) =>
        typeof name !== "string" ||
        name.length === 0 ||
        name.trim() !== name ||
        !/^[a-z0-9][a-z0-9-]*$/u.test(name),
    )
  ) {
    throw new TypeError("Invalid pinned Knip plugin inventory");
  }
  return Object.freeze(
    Object.fromEntries(
      [...pluginModule.pluginNames]
        .sort(compareCodeUnits)
        .map((name) => [name, false]),
    ),
  );
}

function assertEntryPoints(
  inspection: RepositoryInspection,
  entryPoints: readonly string[],
): void {
  for (const path of entryPoints) {
    if (
      !path ||
      /[\\:*?#[\]{}\p{Cc}]/u.test(path) ||
      path.startsWith("/") ||
      path.split("/").some((part) => !part || part === "." || part === "..") ||
      owningWorkspace(inspection.workspaces, path) === undefined
    )
      throw new TypeError(
        "Invalid dead-code entry point: use an exact owned repository-relative path",
      );
  }
}

/** Per-run inputs for the managed Knip configuration. */
interface ManagedKnipConfigOptions {
  /** The one workspace under analysis; every workspace when omitted. */
  readonly selectedWorkspace?: WorkspaceInspection;
  /** Proves that an install Knip would look for is absent. */
  readonly probeMissing?: MissingProbe;
  /** Explicit repository-relative entry points. */
  readonly entryPoints?: readonly string[];
  /** Registry captured by the caller; a fresh one is taken when omitted. */
  readonly registry?: SnapshotRegistry;
  /** Per-run capture of watched entry inputs (spec §5.3). */
  readonly sourceCapture?: (path: string) => void;
  /** Whether explicit entry points may name files missing from the snapshot. */
  readonly allowMissingExplicit?: boolean;
}

interface ConfigInputs {
  readonly inspection: RepositoryInspection;
  readonly registry: SnapshotRegistry;
  readonly helpers: KnipHelpers;
  readonly options: ManagedKnipConfigOptions;
}

async function prepareAliases({
  inspection,
  registry,
  helpers,
  options: { selectedWorkspace },
}: ConfigInputs) {
  const prepared = await Promise.all(
    (selectedWorkspace === undefined
      ? inspection.workspaces
      : [selectedWorkspace]
    ).map((workspace) =>
      prepareSnapshotAliases(inspection.snapshotRoot, inspection, workspace, {
        registry,
        collectCommentImports: helpers.collectCommentImports,
      }),
    ),
  );
  return {
    aliases: new Map(prepared.flatMap((item) => [...item.workspaces])),
    paths: new Map(prepared.flatMap((item) => [...item.paths])),
  };
}

async function validateAliasedImports(
  { registry, helpers, options }: ConfigInputs,
  workspace: WorkspaceInspection,
  aliases: SnapshotAliases,
): Promise<void> {
  const validator = new KnipImportValidator({
    registry,
    sanitizeSpecifier: helpers.sanitizeSpecifier,
    probeMissing: options.probeMissing,
    resolveAlias: (sourcePath, specifier) =>
      aliases.resolve(sourcePath, specifier),
  });
  await validateWorkspaceImports(
    registry,
    workspace.sourceFiles,
    helpers.collectCommentImports,
    validator,
  );
}

/** Entries that take reading files to find, so only for what is analyzed. */
async function analyzedEntrypoints(
  { inspection, registry, options }: ConfigInputs,
  workspace: WorkspaceInspection,
) {
  const { selectedWorkspace } = options;
  if (
    selectedWorkspace !== undefined &&
    selectedWorkspace.relativeRoot !== workspace.relativeRoot
  )
    return { entry: [], ignoreDependencies: [] };
  const vite = await resolveViteEntrypoints({
    inspection,
    workspace,
    registry,
    explicit: options.entryPoints,
    capture: options.sourceCapture,
    allowMissingExplicit: options.allowMissingExplicit,
  });
  return {
    entry: [...vite.entry, ...(await toolEntrypoints(workspace, registry))],
    ignoreDependencies: vite.ignoreDependencies,
  };
}

function relativePaths(
  workspace: WorkspaceInspection,
  paths: WorkspacePaths = {},
): WorkspacePaths {
  const root = workspace.relativeRoot === "." ? "" : workspace.relativeRoot;
  return Object.fromEntries(
    Object.entries(paths).map(([specifier, targets]) => [
      specifier,
      targets.map((target) => posix.relative(root, target)),
    ]),
  );
}

/** What every workspace's manifest says about the files and packages it uses. */
async function readManifests({ inspection, registry }: ConfigInputs) {
  const manifests = await Promise.all(
    inspection.workspaces.map((workspace) => readManifest(workspace, registry)),
  );
  return {
    declared: new Map(
      inspection.workspaces.map((workspace, index) => [
        workspace,
        declaredPackageEntrypoints(workspace, registry, manifests[index]!),
      ]),
    ),
    // A workspace's scripts may run a tool that only the root declares.
    words: new Set(manifests.flatMap((manifest) => [...scriptWords(manifest)])),
  };
}

async function configureWorkspace(
  inputs: ConfigInputs,
  workspace: WorkspaceInspection,
  manifests: Awaited<ReturnType<typeof readManifests>>,
  { aliases, paths }: Awaited<ReturnType<typeof prepareAliases>>,
): Promise<ManagedKnipWorkspace> {
  const sourceEntries = workspace.sourceFiles
    .filter((path) => /(^|\/)src\/index\.(?:[cm]?[jt]sx?)$/iu.test(path))
    .map((path) => relativeToWorkspace(workspace, path));
  const project = workspace.sourceFiles
    .map((path) => relativeToWorkspace(workspace, path))
    .sort(compareCodeUnits);
  const framework = resolveFrameworkEntrypoints(workspace, inputs.registry);
  const analyzed = await analyzedEntrypoints(inputs, workspace);
  return {
    entry: [
      ...new Set([
        ...(manifests.declared.get(workspace) ?? []),
        ...sourceEntries,
        ...framework.entry,
        ...analyzed.entry,
      ]),
    ].sort(compareCodeUnits),
    ignoreDependencies: [
      ...framework.ignoreDependencies,
      ...analyzed.ignoreDependencies,
      ...scriptPackages(workspace, manifests.words),
      // Knip cannot follow an alias into a package, so it sees no use.
      ...(aliases.get(workspace.relativeRoot)?.installed.packages ?? []),
    ],
    project,
    ignore: [...IGNORE],
    paths: relativePaths(workspace, paths.get(workspace.relativeRoot)),
  };
}

export async function createManagedKnipConfig(
  snapshotRoot: string,
  inspection: RepositoryInspection,
  options: ManagedKnipConfigOptions = {},
): Promise<ManagedKnipConfig> {
  if (inspection.snapshotRoot !== snapshotRoot) {
    throw new TypeError("Inspection does not match Knip snapshot");
  }
  // A caller-supplied registry is reused, but each default capture must be a
  // fresh snapshot walk (spec §3.5).
  const registry =
    options.registry ?? (await captureImportableRegistry(snapshotRoot));
  assertEntryPoints(inspection, options.entryPoints ?? []);
  const helpers = await loadKnipHelpers();
  const inputs: ConfigInputs = { inspection, registry, helpers, options };
  const prepared = await prepareAliases(inputs);
  const manifests = await readManifests(inputs);
  const workspaces: Record<string, ManagedKnipWorkspace> = {};
  for (const workspace of inspection.workspaces) {
    const root = workspace.relativeRoot;
    const workspaceAliases = prepared.aliases.get(root);
    if (workspaceAliases !== undefined)
      await validateAliasedImports(inputs, workspace, workspaceAliases);
    workspaces[root] = await configureWorkspace(
      inputs,
      workspace,
      manifests,
      prepared,
    );
  }
  return Object.freeze({
    ...(await disabledPinnedPlugins()),
    include: Object.freeze([...ISSUE_TYPES]),
    ignore: Object.freeze([...IGNORE]),
    workspaces: Object.freeze(workspaces),
  });
}
