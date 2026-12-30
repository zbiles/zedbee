import { packageExportTargets } from "../project/package-export-targets.js";
import { entryOwner, resolveViteEntrypoints } from "./vite-entrypoints.js";
import { resolveFrameworkEntrypoints } from "./framework-entrypoints.js";
import { prepareSnapshotAliases } from "../typescript/aliases.js";
import {
  createKnipImportValidator,
  validateWorkspaceImports,
} from "./import-boundary.js";
import { pinnedKnipModuleUrl } from "./managed-knip.js";
import { posix } from "node:path";
import { ISSUE_TYPES } from "./parse-report.js";
import { compareCodeUnits } from "../../shared/compare.js";
import { readJsonData } from "../../project/read-json.js";
import { captureSnapshotRegistry } from "../../project/capture-snapshot-registry.js";
import { type SnapshotRegistry } from "../../project/snapshot-registry.js";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../../project/types.js";
import { URL_SCHEME } from "../project/import-specifier.js";

const IGNORE = [
  "**/node_modules/**",
  "**/dist/**",
  "**/build/**",
  "**/coverage/**",
  "**/vendor/**",
] as const;

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("Invalid package manifest");
  }
  return value as Record<string, unknown>;
}

function strings(value: unknown, depth = 0): readonly string[] {
  if (depth > 8)
    throw new TypeError("Package entrypoints are too deeply nested");
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) {
    return value.flatMap((candidate) => strings(candidate, depth + 1));
  }
  if (typeof value === "object" && value !== null) {
    return Object.keys(value as Record<string, unknown>)
      .sort(compareCodeUnits)
      .flatMap((key) =>
        strings((value as Record<string, unknown>)[key], depth + 1),
      );
  }
  if (value === undefined || value === null || value === false) return [];
  throw new TypeError("Invalid package entrypoint");
}

function entrypointStrings(
  manifest: Record<string, unknown>,
): readonly string[] {
  const bin = manifest.bin;
  const binEntries =
    typeof bin === "object" && bin !== null && !Array.isArray(bin)
      ? Object.values(bin as Record<string, unknown>)
      : strings(bin);
  return [
    ...strings(manifest.main),
    ...strings(manifest.module),
    ...strings(manifest.types),
    ...(manifest.exports === undefined
      ? []
      : packageExportTargets(manifest.exports).filter(
          (target): target is string => target !== null,
        )),
    ...binEntries.flatMap((candidate) => strings(candidate)),
  ];
}

function workspacePath(workspace: WorkspaceInspection, path: string): string {
  if (
    path.length === 0 ||
    path.includes("\\") ||
    posix.isAbsolute(path) ||
    URL_SCHEME.test(path)
  ) {
    throw new TypeError("Package entrypoint escaped the workspace");
  }
  const normalized = posix.normalize(path.replace(/^\.\//u, ""));
  if (normalized === ".." || normalized.startsWith("../")) {
    throw new TypeError("Package entrypoint escaped the workspace");
  }
  const repositoryPath =
    workspace.relativeRoot === "."
      ? normalized
      : posix.join(workspace.relativeRoot, normalized);
  return repositoryPath;
}

function relativeToWorkspace(
  workspace: WorkspaceInspection,
  path: string,
): string {
  return workspace.relativeRoot === "."
    ? path
    : path.slice(workspace.relativeRoot.length + 1);
}

export interface ManagedKnipConfig {
  readonly [key: string]: unknown;
  readonly include: readonly string[];
  readonly ignore: readonly string[];
  readonly workspaces: Readonly<
    Record<
      string,
      {
        readonly entry: readonly string[];
        readonly ignoreDependencies: readonly string[];
        readonly project: readonly string[];
        readonly ignore: readonly string[];
        readonly paths?: Readonly<Record<string, readonly string[]>>;
      }
    >
  >;
}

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
      entryOwner(inspection, path) === undefined
    )
      throw new TypeError(
        "Invalid dead-code entry point: use an exact owned repository-relative path",
      );
  }
}

/** Per-run inputs for the managed Knip configuration. */
export interface ManagedKnipConfigOptions {
  /** Registry captured by the caller; a fresh one is taken when omitted. */
  readonly registry?: SnapshotRegistry;
  /** Per-run capture of watched entry inputs (spec §5.3). */
  readonly sourceCapture?: (path: string) => void;
  /** Whether explicit entry points may name files missing from the snapshot. */
  readonly allowMissingExplicit?: boolean;
}

export async function createManagedKnipConfig(
  snapshotRoot: string,
  inspection: RepositoryInspection,
  selectedWorkspace?: WorkspaceInspection,
  missing?: (path: string) => Promise<void>,
  entryPoints: readonly string[] = [],
  options?: ManagedKnipConfigOptions,
): Promise<ManagedKnipConfig> {
  if (inspection.snapshotRoot !== snapshotRoot) {
    throw new TypeError("Inspection does not match Knip snapshot");
  }
  // A caller-supplied registry is reused, but each default capture must be a
  // fresh snapshot walk (spec §3.5).
  const registry =
    options?.registry ?? (await captureSnapshotRegistry(snapshotRoot));
  assertEntryPoints(inspection, entryPoints);
  const workspaces: Record<
    string,
    {
      entry: readonly string[];
      project: readonly string[];
      ignoreDependencies: readonly string[];
      ignore: readonly string[];
      paths?: Readonly<Record<string, readonly string[]>>;
    }
  > = {};
  const { collectCommentImports } = await createKnipImportValidator(registry);
  const prepared = await Promise.all(
    (selectedWorkspace === undefined
      ? inspection.workspaces
      : [selectedWorkspace]
    ).map((workspace) =>
      prepareSnapshotAliases(
        snapshotRoot,
        inspection,
        workspace,
        collectCommentImports,
        { registry },
      ),
    ),
  );
  const aliasesByWorkspace = new Map(
    prepared.flatMap((item) => [...item.workspaces]),
  );
  const pathsByWorkspace = new Map(prepared.flatMap((item) => [...item.paths]));
  for (const workspace of inspection.workspaces) {
    const aliases = aliasesByWorkspace.get(workspace.relativeRoot);
    if (aliases !== undefined) {
      const { validateImport } = await createKnipImportValidator(
        registry,
        missing,
        (sourcePath, specifier) => aliases.resolve(sourcePath, specifier),
      );
      await validateWorkspaceImports(
        registry,
        workspace.sourceFiles,
        collectCommentImports,
        validateImport,
      );
    }
    const manifest = record(
      await readJsonData(registry, workspace.manifestPath),
    );
    const declaredEntries = entrypointStrings(manifest)
      .map((path) => workspacePath(workspace, path))
      .filter((path) => registry.resolve(path)?.targetKind === "file")
      .map((path) => relativeToWorkspace(workspace, path));
    const sourceEntries = workspace.sourceFiles
      .filter((path) => /(^|\/)src\/index\.(?:[cm]?[jt]sx?)$/iu.test(path))
      .map((path) => relativeToWorkspace(workspace, path));
    const project = workspace.sourceFiles
      .map((path) => relativeToWorkspace(workspace, path))
      .sort(compareCodeUnits);
    const framework = resolveFrameworkEntrypoints(workspace, registry);
    const vite =
      selectedWorkspace === undefined ||
      selectedWorkspace.relativeRoot === workspace.relativeRoot
        ? await resolveViteEntrypoints(
            inspection,
            workspace,
            registry,
            entryPoints,
            options?.sourceCapture,
            options?.allowMissingExplicit === true,
          )
        : { entry: [], ignoreDependencies: [] };
    const entry = [
      ...new Set([
        ...declaredEntries,
        ...sourceEntries,
        ...framework.entry,
        ...vite.entry,
      ]),
    ].sort(compareCodeUnits);
    workspaces[workspace.relativeRoot] = {
      entry,
      ignoreDependencies: [
        ...framework.ignoreDependencies,
        ...vite.ignoreDependencies,
      ],
      project,
      ignore: [...IGNORE],
      paths: Object.fromEntries(
        Object.entries(pathsByWorkspace.get(workspace.relativeRoot) ?? {}).map(
          ([specifier, targets]) => [
            specifier,
            targets.map((target) =>
              posix.relative(
                workspace.relativeRoot === "." ? "" : workspace.relativeRoot,
                target,
              ),
            ),
          ],
        ),
      ),
    };
  }
  return Object.freeze({
    ...(await disabledPinnedPlugins()),
    include: Object.freeze([...ISSUE_TYPES]),
    ignore: Object.freeze([...IGNORE]),
    workspaces: Object.freeze(workspaces),
  });
}
