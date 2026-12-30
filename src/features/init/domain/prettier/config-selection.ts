import { posix } from "node:path";
import semver from "semver";
import type { SnapshotRegistry } from "../../../../core/project/snapshot-registry.js";
import { readPackagePrettierValue } from "./config-data.js";
import type { ProjectPrettierDiscovery } from "../../data/prettier/discovery.js";

/** Prettier configuration precedence; first existing file wins in each project. */
const LEGACY_CONFIG_PRECEDENCE = [
  "package.json",
  ".prettierrc",
  ".prettierrc.json",
  ".prettierrc.yaml",
  ".prettierrc.yml",
  ".prettierrc.json5",
  ".prettierrc.js",
  ".prettierrc.mjs",
  ".prettierrc.cjs",
  "prettier.config.js",
  "prettier.config.mjs",
  "prettier.config.cjs",
  ".prettierrc.toml",
] as const;

const MODERN_CONFIG_PRECEDENCE = [
  "package.json",
  "package.yaml",
  ".prettierrc",
  ".prettierrc.json",
  ".prettierrc.yml",
  ".prettierrc.yaml",
  ".prettierrc.json5",
  ".prettierrc.js",
  "prettier.config.js",
  ".prettierrc.ts",
  "prettier.config.ts",
  ".prettierrc.mjs",
  "prettier.config.mjs",
  ".prettierrc.mts",
  "prettier.config.mts",
  ".prettierrc.cjs",
  "prettier.config.cjs",
  ".prettierrc.cts",
  "prettier.config.cts",
  ".prettierrc.toml",
] as const;

const PACKAGE_YAML_CONFIG_PRECEDENCE = [
  "package.json",
  "package.yaml",
  ...LEGACY_CONFIG_PRECEDENCE.slice(1),
] as const;

function configPrecedence(version: string): readonly string[] {
  if (semver.gte(version, "3.5.0")) return MODERN_CONFIG_PRECEDENCE;
  if (semver.gte(version, "3.3.0")) return PACKAGE_YAML_CONFIG_PRECEDENCE;
  return LEGACY_CONFIG_PRECEDENCE;
}

/** The first configuration a directory's precedence order would load. */
async function selectConfig({
  registry,
  projectRoot,
  directory,
  available,
  precedence,
}: {
  readonly registry: SnapshotRegistry;
  readonly projectRoot: string;
  readonly directory: string;
  readonly available: ReadonlySet<string>;
  readonly precedence: readonly string[];
}): Promise<string | undefined> {
  for (const name of precedence) {
    const path = directory === "." ? name : posix.join(directory, name);
    if (name === "package.json" || name === "package.yaml") {
      if (name === "package.json" && directory !== projectRoot) continue;
      if (registry.resolve(path)?.targetKind === "file") {
        try {
          if ((await readPackagePrettierValue(registry, path)) !== undefined)
            return path;
        } catch {
          // Native search skips package manifests it cannot parse.
        }
      }
    } else if (available.has(path)) return path;
  }
  return undefined;
}

/** Every directory that may hold a project's configuration, shallowest first. */
function configDirectories(discovery: ProjectPrettierDiscovery): string[] {
  const directories = new Set(
    discovery.configPaths.map((path) => posix.dirname(path)),
  );
  directories.add(discovery.projectRoot);
  return [...directories].sort((left, right) => {
    const depth = left.split("/").length - right.split("/").length;
    return depth === 0 ? left.localeCompare(right) : depth;
  });
}

export async function selectedConfigPaths(
  registry: SnapshotRegistry,
  discovery: ProjectPrettierDiscovery,
  limitations: string[],
): Promise<readonly string[]> {
  const available = new Set(discovery.configPaths);
  const selected: string[] = [];
  for (const directory of configDirectories(discovery)) {
    const select = (precedence: readonly string[]) =>
      selectConfig({
        registry,
        projectRoot: discovery.projectRoot,
        directory,
        available,
        precedence,
      });
    const exactDeclaredVersion = semver.valid(discovery.declaredRange ?? "");
    const knownVersion = discovery.version ?? exactDeclaredVersion ?? undefined;
    if (knownVersion !== undefined) {
      const path = await select(configPrecedence(knownVersion));
      if (path !== undefined) selected.push(path);
      continue;
    }
    const candidates = new Set(
      await Promise.all([
        select(LEGACY_CONFIG_PRECEDENCE),
        select(PACKAGE_YAML_CONFIG_PRECEDENCE),
        select(MODERN_CONFIG_PRECEDENCE),
      ]),
    );
    if (candidates.size > 1) {
      limitations.push(
        `Prettier configuration precedence in ${directory} cannot be determined until the declared formatter version is installed.`,
      );
      continue;
    }
    const path = [...candidates][0];
    if (path !== undefined) selected.push(path);
  }
  return Object.freeze(selected);
}
