import { dirname, resolve } from "node:path";
import * as ts from "typescript";
import { packageName } from "../project/package-name.js";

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

/** The directory that `paths` targets are relative to. */
export function pathMappingBase(
  snapshotRoot: string,
  options: ts.CompilerOptions,
): string {
  if (options.baseUrl !== undefined) return options.baseUrl;
  if (typeof options.pathsBasePath === "string") return options.pathsBasePath;
  return typeof options.configFilePath === "string"
    ? dirname(options.configFilePath)
    : snapshotRoot;
}

/** What follows `node_modules/` in a target such as `./node_modules/preact`. */
function installedPart(target: string): string | undefined {
  return /(?:^|\/)node_modules\/(.+)$/u.exec(target)?.[1];
}

/** How `paths` refers to installed packages. */
export interface InstalledAliases {
  /** The patterns that can lead to one. */
  readonly patterns: readonly string[];
  /** The packages they name. */
  readonly packages: readonly string[];
}

export function installedAliases(
  paths: ts.MapLike<string[]> = {},
): InstalledAliases {
  const isInstalled = (target: string) => installedPart(target) !== undefined;
  return {
    patterns: Object.keys(paths).filter((key) => paths[key]!.some(isInstalled)),
    packages: Object.values(paths)
      .flat()
      .flatMap((target) => packageName(installedPart(target) ?? "") ?? []),
  };
}

/** Whether `paths` can give the import a file of an installed package. */
export function leadsToInstalledPackage(
  paths: ts.MapLike<string[]>,
  specifier: string,
): boolean {
  return (
    !ts.isExternalModuleNameRelative(specifier) &&
    selectedTypeScriptPathMapping(paths, specifier)?.targets.some(
      (target) => installedPart(target) !== undefined,
    ) === true
  );
}

/** The absolute paths that `paths` gives an import, in the order to try them. */
export function typeScriptPathTargets(
  snapshotRoot: string,
  options: ts.CompilerOptions,
  specifier: string,
): readonly string[] {
  const mapping = selectedTypeScriptPathMapping(options.paths ?? {}, specifier);
  if (mapping === undefined) return [];
  const base = pathMappingBase(snapshotRoot, options);
  return mapping.targets.map((target) =>
    resolve(
      base,
      target.replace("*", () => mapping.capture ?? "*"),
    ),
  );
}
