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
import {
  publishedSource,
  publishedSources,
} from "../../../core/checks/project/built-source.js";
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
        if (
          key === "." ||
          (/^\.\/[^*]*\*?[^*]*$/u.test(key) && !key.includes(".."))
        ) {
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

function containedTarget(
  workspace: WorkspaceInspection,
  target: string,
): string {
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
  return base;
}

/** The export pattern Node applies: the one with the longest part before `*`. */
function patternFor(key: string, patterns: readonly string[]) {
  return patterns
    .filter((pattern) => {
      const [before = "", after = ""] = pattern.split("*");
      return (
        key.length >= pattern.length &&
        key.startsWith(before) &&
        key.endsWith(after)
      );
    })
    .sort(
      (left, right) =>
        right.indexOf("*") - left.indexOf("*") || right.length - left.length,
    )[0];
}

/** Each import a workspace's `*` exports allow, with the source it reaches. */
function patternEntries(
  workspace: WorkspaceInspection,
  sourceFiles: ReadonlySet<string>,
  entrypoints: ReturnType<typeof manifestEntrypoints>,
): readonly (readonly [string, string])[] {
  const patterns = [...entrypoints.keys()].filter((key) => key.includes("*"));
  const reached = (pattern: string) =>
    (entrypoints.get(pattern) ?? [])
      .filter((target): target is string => target?.includes("*") === true)
      .flatMap((target) => [
        ...publishedSources(containedTarget(workspace, target), sourceFiles),
      ])
      .map(([capture, source]) => ({
        key: pattern.replace("*", () => capture),
        source,
      }))
      .filter(
        ({ key }) =>
          !entrypoints.has(key) && patternFor(key, patterns) === pattern,
      );
  // Later entries replace earlier ones, and the first target listed wins.
  return patterns.flatMap((pattern) =>
    reached(pattern)
      .reverse()
      .map(({ key, source }) => [key, source] as const),
  );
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
  const add = (exportKey: string, entry: string): void => {
    const specifier =
      exportKey === "." ? name : `${name}/${exportKey.slice(2)}`;
    entries.push([`${specifier}$`, join(snapshotRoot, entry)]);
  };
  for (const [key, entry] of patternEntries(
    workspace,
    sourceFiles,
    entrypoints,
  ))
    add(key, entry);
  const exact = [...entrypoints.keys()].filter((key) => !key.includes("*"));
  for (const exportKey of [".", ...exact].sort(compareCodeUnits)) {
    const entry =
      (entrypoints.get(exportKey) ?? [])
        .filter((target): target is string => target !== null)
        .map((target) =>
          publishedSource(containedTarget(workspace, target), sourceFiles),
        )
        .find((candidate) => candidate !== undefined) ??
      (exportKey === "." && manifest.exports === undefined
        ? rootFallbacks.find((candidate) => sourceFiles.has(candidate))
        : undefined);
    if (entry !== undefined) add(exportKey, entry);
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
