import { leavesFolder } from "../../../shared/repository-path.js";
import { isRecord } from "../../../shared/is-record.js";
import { join, posix } from "node:path";
import { readJsonData } from "../../../core/files/read-json.js";
import type { SnapshotRegistry } from "../../../core/files/snapshot-registry.js";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../../../core/project/types.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import {
  URL_SCHEME,
  WINDOWS_PATH,
} from "../../../core/checks/project/import-specifier.js";
import { packageExportTargetsForConditions } from "../../../core/checks/project/package-export-targets.js";

function entrypointRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new TypeError("Invalid workspace package entrypoints");
  }
  return value;
}

// Match dependency-cruiser's shared resolver conditions rather than
// treating every package condition as an unconditional alias.
export const GRAPH_CONDITIONS = [
  "import",
  "require",
  "node",
  "default",
  "types",
] as const;

const graphConditions = new Set<string>(GRAPH_CONDITIONS);

/** Entrypoint targets by export key, in the order the graph resolver tries them. */
function manifestEntrypoints(
  value: unknown,
): ReadonlyMap<string, readonly (string | null)[]> {
  const manifest = entrypointRecord(value);
  const result = new Map<string, readonly (string | null)[]>();
  const exportsValue = manifest.exports;
  if (exportsValue !== undefined) {
    if (
      typeof exportsValue === "object" &&
      exportsValue !== null &&
      !Array.isArray(exportsValue) &&
      Object.keys(exportsValue).some((key) => key.startsWith("."))
    ) {
      const exportsRecord = exportsValue as Record<string, unknown>;
      for (const key of Object.keys(exportsRecord).sort(compareCodeUnits)) {
        if (key === "." || (/^\.\/[^*]+$/u.test(key) && !key.includes(".."))) {
          result.set(
            key,
            packageExportTargetsForConditions(
              exportsRecord[key],
              graphConditions,
            ),
          );
        }
      }
    } else {
      result.set(
        ".",
        packageExportTargetsForConditions(exportsValue, graphConditions),
      );
    }
  }
  const legacy = [manifest.module, manifest.main, manifest.types].filter(
    (candidate): candidate is string => typeof candidate === "string",
  );
  if (exportsValue === undefined && legacy.length > 0) {
    result.set(".", [...(result.get(".") ?? []), ...legacy]);
  }
  return result;
}

const ENTRY_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
] as const;

function containedEntrypoint(
  workspace: WorkspaceInspection,
  sourceFiles: ReadonlySet<string>,
  target: string,
): string | undefined {
  if (
    target.length === 0 ||
    target.includes("\\") ||
    posix.isAbsolute(target) ||
    WINDOWS_PATH.test(target) ||
    URL_SCHEME.test(target)
  ) {
    throw new TypeError("Workspace entrypoint escaped the snapshot");
  }
  const root = workspace.relativeRoot === "." ? "" : workspace.relativeRoot;
  const stripped = target.replace(/^\.\//u, "");
  const base = posix.normalize(posix.join(root, stripped));
  if (leavesFolder(base)) {
    throw new TypeError("Workspace entrypoint escaped the snapshot");
  }
  const candidates = new Set<string>([
    base,
    base.replace(/(^|\/)dist\//u, "$1src/"),
  ]);
  for (const candidate of [...candidates]) {
    const withoutExtension = candidate.replace(
      /\.(?:[cm]?js|jsx|d\.ts)$/iu,
      "",
    );
    for (const extension of ENTRY_EXTENSIONS) {
      candidates.add(`${withoutExtension}${extension}`);
      candidates.add(`${candidate}/index${extension}`);
    }
  }
  return [...candidates].find((candidate) => sourceFiles.has(candidate));
}

function workspaceAliasEntries(
  workspace: WorkspaceInspection,
  name: string,
  manifest: Record<string, unknown>,
  snapshotRoot: string,
): readonly (readonly [string, string])[] {
  const entries: (readonly [string, string])[] = [];
  const sourceFiles = new Set(workspace.sourceFiles);
  const entrypoints = manifestEntrypoints(manifest);
  const root =
    workspace.relativeRoot === "." ? "" : `${workspace.relativeRoot}/`;
  const rootFallbacks = [
    ...ENTRY_EXTENSIONS.flatMap((extension) => [
      `${root}src/index${extension}`,
      `${root}src/main${extension}`,
      `${root}index${extension}`,
    ]),
    ...(workspace.sourceFiles.length === 1 ? workspace.sourceFiles : []),
  ];
  for (const exportKey of [".", ...entrypoints.keys()].sort(compareCodeUnits)) {
    const entry =
      (entrypoints.get(exportKey) ?? [])
        .filter((target): target is string => target !== null)
        .map((target) => containedEntrypoint(workspace, sourceFiles, target))
        .find((candidate) => candidate !== undefined) ??
      (exportKey === "." && manifest.exports === undefined
        ? rootFallbacks.find((candidate) => sourceFiles.has(candidate))
        : undefined);
    if (entry === undefined) continue;
    const specifier =
      exportKey === "." ? name : `${name}/${exportKey.slice(2)}`;
    entries.push([`${specifier}$`, join(snapshotRoot, entry)]);
  }
  return entries;
}

/** Resolves workspace packages to their sources, since no install exists. */
export async function workspaceAliases(
  inspection: RepositoryInspection,
  snapshotRoot: string,
  registry: SnapshotRegistry,
): Promise<Readonly<Record<string, string>>> {
  const aliases: Record<string, string> = {};
  for (const workspace of inspection.workspaces) {
    if (workspace.name === undefined) continue;
    const name = workspace.name;
    const manifest = entrypointRecord(
      await readJsonData(registry, workspace.manifestPath),
    );
    for (const [key, value] of workspaceAliasEntries(
      workspace,
      name,
      manifest,
      snapshotRoot,
    ))
      aliases[key] = value;
  }
  return aliases;
}
