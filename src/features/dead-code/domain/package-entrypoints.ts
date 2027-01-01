import { leavesFolder } from "../../../shared/repository-path.js";
import { isRecord } from "../../../shared/is-record.js";
import { posix } from "node:path";
import { readJsonData } from "../../../core/files/read-json.js";
import type { SnapshotRegistry } from "../../../core/files/snapshot-registry.js";
import type { WorkspaceInspection } from "../../../core/project/types.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import { URL_SCHEME } from "../../../core/checks/project/import-specifier.js";
import { publishedSource } from "../../../core/checks/project/built-source.js";
import { packageExportTargets } from "../../../core/checks/project/package-export-targets.js";

function manifestRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new TypeError("Invalid package manifest");
  }
  return value;
}

export async function readManifest(
  workspace: WorkspaceInspection,
  registry: SnapshotRegistry,
): Promise<Record<string, unknown>> {
  return manifestRecord(await readJsonData(registry, workspace.manifestPath));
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
  if (leavesFolder(normalized)) {
    throw new TypeError("Package entrypoint escaped the workspace");
  }
  const repositoryPath =
    workspace.relativeRoot === "."
      ? normalized
      : posix.join(workspace.relativeRoot, normalized);
  return repositoryPath;
}

export function relativeToWorkspace(
  workspace: WorkspaceInspection,
  path: string,
): string {
  return workspace.relativeRoot === "."
    ? path
    : path.slice(workspace.relativeRoot.length + 1);
}

/**
 * Workspace-relative files the manifest publishes: those the snapshot holds, and
 * the sources that the rest are built from.
 */
export function declaredPackageEntrypoints(
  workspace: WorkspaceInspection,
  registry: SnapshotRegistry,
  manifest: Record<string, unknown>,
): readonly string[] {
  const sourceFiles = new Set(workspace.sourceFiles);
  return entrypointStrings(manifest)
    .map((path) => workspacePath(workspace, path))
    .flatMap((path) =>
      registry.resolve(path)?.targetKind === "file"
        ? path
        : (publishedSource(path, sourceFiles) ?? []),
    )
    .map((path) => relativeToWorkspace(workspace, path));
}
