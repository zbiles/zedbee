import ts from "typescript";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import {
  captureSnapshotRegistry,
  hasIgnoredDirectorySegment,
  type SnapshotRegistry,
} from "../../project/snapshot-registry.js";
import type { WorkspaceInspection } from "../../project/types.js";
import { loadSnapshotProgramInput } from "./config.js";
import { URL_SCHEME } from "../project/import-specifier.js";

/** Engines strip asset queries/fragments before local resolution. */
export function normalizedAliasSpecifier(specifier: string): string {
  const start = specifier.replace(/^[!-]+/u, "");
  const delimiter = start.search(/[?!]|(?<!^)#/u);
  return delimiter < 0 ? start : start.slice(0, delimiter);
}

export interface SnapshotAliases {
  readonly patterns: readonly string[];
  readonly configPath?: string;
  /** Returns a captured repository-relative file, never a host resolution. */
  resolve(sourcePath: string, specifier: string): string | undefined;
}

/** Select only one TS paths key: exact first, then longest wildcard prefix. */
export function selectedTypeScriptPathMapping(
  paths: ts.MapLike<string[]>,
  specifier: string,
): { targets: readonly string[]; capture?: string } | undefined {
  if (Object.hasOwn(paths, specifier)) return { targets: paths[specifier]! };
  let selected: { targets: readonly string[]; capture: string } | undefined;
  let longestPrefix = -1;
  for (const [pattern, targets] of Object.entries(paths)) {
    const star = pattern.indexOf("*");
    if (star < 0 || star < longestPrefix) continue;
    const prefix = pattern.slice(0, star),
      suffix = pattern.slice(star + 1);
    if (
      specifier.length < prefix.length + suffix.length ||
      !specifier.startsWith(prefix) ||
      !specifier.endsWith(suffix)
    )
      continue;
    // TS keeps declaration order for equal-length prefixes.
    if (star === longestPrefix) continue;
    longestPrefix = star;
    selected = {
      targets,
      capture: specifier.slice(
        prefix.length,
        suffix.length === 0 ? undefined : -suffix.length,
      ),
    };
  }
  return selected;
}

/** Resolve using captured TS options and inventory; no engine reads host paths. */
export async function loadSnapshotAliases(
  snapshotRoot: string,
  workspace: WorkspaceInspection,
  registry?: SnapshotRegistry,
): Promise<SnapshotAliases> {
  if (workspace.tsconfigPaths.length === 0)
    return { patterns: [], resolve: () => undefined };
  const input = await loadSnapshotProgramInput(
    snapshotRoot,
    snapshotRoot,
    workspace,
  );
  const snapshotRegistry =
    registry ?? (await captureSnapshotRegistry(snapshotRoot));
  const paths = input.options.paths ?? {};
  const configFilePath = input.options.configFilePath;
  const pathsBasePath = input.options.pathsBasePath;
  const base =
    input.options.baseUrl ??
    (typeof pathsBasePath === "string"
      ? pathsBasePath
      : typeof configFilePath === "string"
        ? dirname(configFilePath)
        : snapshotRoot);
  const repositoryPath = (path: string): string => {
    const candidate = relative(snapshotRoot, resolve(path));
    if (
      isAbsolute(candidate) ||
      candidate === ".." ||
      candidate.startsWith(`..${sep}`)
    )
      throw new TypeError("TypeScript alias escaped the snapshot");
    return candidate.split(sep).join("/");
  };
  const entryFor = (path: string) => {
    try {
      return snapshotRegistry.resolve(repositoryPath(path));
    } catch {
      return undefined;
    }
  };
  const host: ts.ModuleResolutionHost = {
    fileExists: (path) => entryFor(path)?.targetKind === "file",
    directoryExists: (path) => entryFor(path)?.targetKind === "directory",
    readFile: (path) => {
      const entry = entryFor(path);
      return entry?.targetKind === "file"
        ? input.files[repositoryPath(entry.canonicalPath)]
        : undefined;
    },
    realpath: (path) => entryFor(path)?.canonicalPath ?? path,
    getCurrentDirectory: () => snapshotRoot,
    useCaseSensitiveFileNames: true,
  };
  const cache = ts.createModuleResolutionCache(
    snapshotRoot,
    (path) => path,
    input.options,
  );
  return {
    patterns: Object.keys(paths),
    ...(typeof configFilePath === "string"
      ? { configPath: repositoryPath(configFilePath) }
      : {}),
    resolve(sourcePath, rawSpecifier) {
      const specifier = normalizedAliasSpecifier(rawSpecifier);
      // `paths` applies only to bare module names. In particular, never feed a
      // captured absolute redirection back into a catch-all mapping.
      if (
        ts.isExternalModuleNameRelative(specifier) ||
        URL_SCHEME.test(specifier)
      )
        return undefined;
      const mapping = selectedTypeScriptPathMapping(paths, specifier);
      if (mapping === undefined) return undefined;
      const candidates = mapping.targets.map((target) => {
        const expanded =
          mapping.capture === undefined
            ? target
            : target.replaceAll("*", () => mapping.capture!);
        if (expanded.includes("\\") || /%(?:2e|2f|5c)/iu.test(expanded))
          throw new TypeError("Unsafe TypeScript alias target");
        const path = repositoryPath(resolve(base, expanded));
        if (hasIgnoredDirectorySegment(path))
          throw new TypeError("TypeScript alias targets an excluded path");
        return path;
      });
      const resolution = ts.resolveModuleName(
        specifier,
        resolve(snapshotRoot, sourcePath),
        input.options,
        host,
        cache,
      ).resolvedModule;
      if (resolution !== undefined) {
        const entry = entryFor(resolution.resolvedFileName);
        if (entry?.targetKind === "file")
          return repositoryPath(entry.canonicalPath);
      }
      // Stylesheets and other explicit asset imports have no TS module result.
      // Follow the selected mapping's ordered targets through the same inventory.
      return candidates.find(
        (path) =>
          /\.[^/]+$/u.test(path) &&
          snapshotRegistry.resolve(path)?.targetKind === "file",
      );
    },
  };
}
