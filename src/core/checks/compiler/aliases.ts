import {
  isContainedPath,
  normalizeRepositoryPath,
} from "#src/shared/repository-path.js";
import type { SnapshotProgramInput } from "./host/compiler-host.js";
import ts from "typescript";
import { relative, resolve } from "node:path";
import type { SnapshotRegistry } from "#src/core/files/snapshot-registry.js";
import { captureImportableRegistry } from "#src/core/files/capture-snapshot-registry.js";
import { TOOL_DIRECTORY_SET } from "#src/core/files/ignored-directories.js";
import type { WorkspaceInspection } from "#src/core/project/types.js";
import { loadSnapshotProgramInput } from "./config/config.js";
import {
  installedAliases,
  type InstalledAliases,
  pathMappingBase,
  selectedTypeScriptPathMapping,
} from "./path-mapping.js";
import { URL_SCHEME } from "../project/import-specifier.js";

/** Engines strip asset queries/fragments before local resolution. */
export function normalizedAliasSpecifier(specifier: string): string {
  const start = specifier.replace(/^[!-]+/u, "");
  const delimiter = start.search(/[?!]|(?<!^)#/u);
  return delimiter < 0 ? start : start.slice(0, delimiter);
}

export interface SnapshotAliases {
  readonly patterns: readonly string[];
  readonly installed: InstalledAliases;
  readonly configPath?: string;
  /** Returns a captured repository-relative file, never a host resolution. */
  resolve(sourcePath: string, specifier: string): string | undefined;
}

function isInToolDirectory(path: string): boolean {
  return path.split("/").some((part) => TOOL_DIRECTORY_SET.has(part));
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
    this.base = pathMappingBase(snapshotRoot, input.options);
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
    const candidates = mapping.targets
      .map((target) => this.targetPath(target, mapping.capture))
      .filter((path) => !isInToolDirectory(path));
    // Installed packages are not captured, so they stay package imports.
    if (candidates.length === 0) return undefined;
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
    return this.repositoryPath(resolve(this.base, expanded));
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

/** Resolve using captured TS options and inventory; no engine reads host paths. */
export async function loadSnapshotAliases(
  snapshotRoot: string,
  workspace: WorkspaceInspection,
  registry?: SnapshotRegistry,
): Promise<SnapshotAliases> {
  if (workspace.tsconfigPaths.length === 0)
    return {
      patterns: [],
      installed: installedAliases(),
      resolve: () => undefined,
    };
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
  const { configFilePath, paths = {} } = input.options;
  return {
    patterns: Object.keys(paths),
    installed: installedAliases(paths),
    ...(typeof configFilePath === "string"
      ? { configPath: resolver.repositoryPath(configFilePath) }
      : {}),
    resolve: (sourcePath, specifier) => resolver.resolve(sourcePath, specifier),
  };
}
