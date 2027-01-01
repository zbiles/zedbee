import { defined } from "../../shared/defined.js";
import { compareCodeUnits } from "../../shared/compare.js";
import { isRecord } from "../../shared/is-record.js";
import type { DependencyDeclaration, DependencySection } from "./types.js";
import { RepositoryInspectionError } from "../files/inspection-error.js";

const DEPENDENCY_SECTIONS = [
  "dependencies",
  "optionalDependencies",
  "devDependencies",
  "peerDependencies",
] as const satisfies readonly DependencySection[];

export interface PackageManifest {
  readonly name?: string;
  readonly packageManager?: string;
  readonly workspacePatterns: readonly string[];
  readonly dependencyNames: ReadonlySet<string>;
  readonly productionDependencyNames: ReadonlySet<string>;
  readonly developmentDependencyNames: ReadonlySet<string>;
  readonly dependencyDeclarations: readonly DependencyDeclaration[];
}

export function invalidData(path: string): RepositoryInspectionError {
  return new RepositoryInspectionError(
    "INVALID_SNAPSHOT_DATA",
    `Zedbee found invalid repository data in ${path}.`,
    { path, reason: "invalid-value" },
  );
}

export function readStringArray(
  value: unknown,
  path: string,
): readonly string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw invalidData(path);
  }
  return Object.freeze([...value]);
}

function optionalString(value: unknown, path: string): string | undefined {
  if (value === undefined || typeof value === "string") return value;
  throw invalidData(path);
}

function readWorkspacePatterns(
  value: Record<string, unknown>,
  path: string,
): readonly string[] {
  const workspaces = value.workspaces;
  if (workspaces === undefined) return [];
  if (Array.isArray(workspaces)) return readStringArray(workspaces, path);
  if (!isRecord(workspaces)) throw invalidData(path);
  // Yarn 1 also keeps other settings here, so there may be no list.
  return workspaces.packages === undefined
    ? []
    : readStringArray(workspaces.packages, path);
}

/** The newer place to name a package manager, written like the older one. */
function developmentManager(
  value: Record<string, unknown>,
): string | undefined {
  const engines = value.devEngines;
  const manager = isRecord(engines) ? engines.packageManager : undefined;
  return isRecord(manager) && typeof manager.name === "string"
    ? `${manager.name}@${typeof manager.version === "string" ? manager.version : "*"}`
    : undefined;
}

interface DependencySets {
  readonly names: Set<string>;
  readonly production: Set<string>;
  readonly development: Set<string>;
  readonly declarations: DependencyDeclaration[];
}

function readDependencySection(
  value: Record<string, unknown>,
  section: DependencySection,
  path: string,
  sets: DependencySets,
): void {
  const dependencies = value[section];
  // Package managers treat null and an empty list as no dependencies.
  if (
    dependencies === undefined ||
    dependencies === null ||
    (Array.isArray(dependencies) && dependencies.length === 0)
  )
    return;
  if (!isRecord(dependencies)) throw invalidData(path);
  const bucket =
    section === "devDependencies" ? sets.development : sets.production;
  for (const dependencyName of Object.keys(dependencies).sort(
    compareCodeUnits,
  )) {
    const specifier = dependencies[dependencyName];
    if (typeof specifier !== "string") throw invalidData(path);
    sets.names.add(dependencyName);
    bucket.add(dependencyName);
    sets.declarations.push(
      Object.freeze({ name: dependencyName, specifier, section }),
    );
  }
}

export function parsePackageManifest(
  value: unknown,
  path: string,
): PackageManifest {
  if (!isRecord(value)) {
    throw invalidData(path);
  }
  const name = optionalString(value.name, path);
  const packageManager =
    optionalString(value.packageManager, path) ?? developmentManager(value);
  const workspacePatterns = readWorkspacePatterns(value, path);
  const sets: DependencySets = {
    names: new Set(),
    production: new Set(),
    development: new Set(),
    declarations: [],
  };
  for (const section of DEPENDENCY_SECTIONS)
    readDependencySection(value, section, path, sets);

  return {
    ...defined({ name, packageManager }),
    workspacePatterns,
    dependencyNames: sets.names,
    productionDependencyNames: sets.production,
    developmentDependencyNames: sets.development,
    dependencyDeclarations: Object.freeze(sets.declarations),
  };
}
