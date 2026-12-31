import {
  isContainedPath,
  normalizeRepositoryPath,
} from "../../../shared/repository-path.js";
import type { SnapshotProgramInput } from "./host/compiler-host.js";
import ts from "typescript";
import { dirname, relative, resolve } from "node:path";
import type { SnapshotRegistry } from "../../files/snapshot-registry.js";
import { captureImportableRegistry } from "../../files/capture-snapshot-registry.js";
import { TOOL_DIRECTORY_SET } from "../../files/ignored-directories.js";
import type { WorkspaceInspection } from "../../project/types.js";
import { loadSnapshotProgramInput } from "./config/config.js";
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

/** Resolves aliases over a captured inventory; no engine reads host paths. */
class CapturedAliasResolver {
  private readonly paths: ts.MapLike<string[]>;
  private readonly base: string;
  private readonly host: ts.ModuleResolutionHost;
  private readonly cache: ts.ModuleResolutionCache;

  constructor(
    private readonly snapshotRoot: string,
    private readonly input: SnapshotProgramInput,
    private readonly registry: SnapshotRegistry,
  ) {
    this.paths = input.options.paths ?? {};
    this.base = aliasBase(snapshotRoot, input.options);
    this.host = this.createHost();
    this.cache = ts.createModuleResolutionCache(
      snapshotRoot,
      (path) => path,
      input.options,
    );
  }

  repositoryPath(path: string): string {
    const candidate = resolve(path);
    if (!isContainedPath(this.snapshotRoot, candidate))
      throw new TypeError("TypeScript alias escaped the snapshot");
    return normalizeRepositoryPath(relative(this.snapshotRoot, candidate));
  }

  resolve(sourcePath: string, rawSpecifier: string): string | undefined {
    const specifier = normalizedAliasSpecifier(rawSpecifier);
    // `paths` applies only to bare module names. In particular, never feed a
    // captured absolute redirection back into a catch-all mapping.
    if (
      ts.isExternalModuleNameRelative(specifier) ||
      URL_SCHEME.test(specifier)
    )
      return undefined;
    const mapping = selectedTypeScriptPathMapping(this.paths, specifier);
    if (mapping === undefined) return undefined;
    const candidates = mapping.targets.map((target) =>
      this.targetPath(target, mapping.capture),
    );
    const resolution = ts.resolveModuleName(
      specifier,
      resolve(this.snapshotRoot, sourcePath),
      this.input.options,
      this.host,
      this.cache,
    ).resolvedModule;
    if (resolution !== undefined) {
      const entry = this.entryFor(resolution.resolvedFileName);
      if (entry?.targetKind === "file")
        return this.repositoryPath(entry.canonicalPath);
    }
    // Stylesheets and other explicit asset imports have no TS module result.
    // Follow the selected mapping's ordered targets through the same inventory.
    return candidates.find(
      (path) =>
        /\.[^/]+$/u.test(path) &&
        this.registry.resolve(path)?.targetKind === "file",
    );
  }

  private targetPath(target: string, capture: string | undefined): string {
    const expanded =
      capture === undefined ? target : target.replaceAll("*", () => capture);
    if (expanded.includes("\\") || /%(?:2e|2f|5c)/iu.test(expanded))
      throw new TypeError("Unsafe TypeScript alias target");
    const path = this.repositoryPath(resolve(this.base, expanded));
    if (path.split("/").some((part) => TOOL_DIRECTORY_SET.has(part)))
      throw new TypeError("TypeScript alias targets an excluded path");
    return path;
  }

  private entryFor(path: string) {
    try {
      return this.registry.resolve(this.repositoryPath(path));
    } catch {
      return undefined;
    }
  }

  private createHost(): ts.ModuleResolutionHost {
    return {
      fileExists: (path) => this.entryFor(path)?.targetKind === "file",
      directoryExists: (path) =>
        this.entryFor(path)?.targetKind === "directory",
      readFile: (path) => {
        const entry = this.entryFor(path);
        return entry?.targetKind === "file"
          ? this.input.files[this.repositoryPath(entry.canonicalPath)]
          : undefined;
      },
      realpath: (path) => this.entryFor(path)?.canonicalPath ?? path,
      getCurrentDirectory: () => this.snapshotRoot,
      useCaseSensitiveFileNames: true,
    };
  }
}

/** The directory that `paths` targets are relative to. */
function aliasBase(snapshotRoot: string, options: ts.CompilerOptions): string {
  if (options.baseUrl !== undefined) return options.baseUrl;
  if (typeof options.pathsBasePath === "string") return options.pathsBasePath;
  return typeof options.configFilePath === "string"
    ? dirname(options.configFilePath)
    : snapshotRoot;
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
  const resolver = new CapturedAliasResolver(
    snapshotRoot,
    input,
    registry ?? (await captureImportableRegistry(snapshotRoot)),
  );
  const { configFilePath } = input.options;
  return {
    patterns: Object.keys(input.options.paths ?? {}),
    ...(typeof configFilePath === "string"
      ? { configPath: resolver.repositoryPath(configFilePath) }
      : {}),
    resolve: (sourcePath, specifier) => resolver.resolve(sourcePath, specifier),
  };
}
