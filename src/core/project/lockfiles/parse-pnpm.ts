import { isRecord } from "../../../shared/is-record.js";
import { defined } from "../../../shared/defined.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { isCollection, isMap, isNode, isPair, isScalar, type Node } from "yaml";
import { inventoryError } from "./errors.js";
import {
  finalizeDependencyRecords,
  plainRecord,
  validateDependencyRecordCount,
  validateExactVersion,
  validateLockfileInput,
  splitLocator,
  validatePackageName,
} from "./normalize.js";
import { lineAt, lineStarts } from "../../../shared/line-starts.js";
import type { DependencyInventory, DependencyRecord } from "./types.js";
import {
  parseYamlLockfileDocument,
  readYamlLockfileData,
  type YamlLockfileDocument,
} from "./yaml-document.js";

function validateYamlTree(root: Node | null): void {
  let count = 0;
  const visit = (node: Node | null, depth: number): void => {
    if (node === null) return;
    count += 1;
    if (count > LIMITS.lockfiles.nodes || depth > LIMITS.lockfiles.nesting) {
      throw inventoryError(
        "LOCKFILE_LIMIT_EXCEEDED",
        "The pnpm lockfile exceeds structural safety limits.",
      );
    }
    if (
      isScalar(node) &&
      typeof node.value === "string" &&
      node.value.length > LIMITS.lockfiles.stringLength
    ) {
      throw inventoryError(
        "LOCKFILE_LIMIT_EXCEEDED",
        "The pnpm lockfile contains an oversized string.",
      );
    }
    if (isCollection(node)) {
      for (const item of node.items) {
        if (isPair(item)) {
          visit(item.key as Node | null, depth + 1);
          visit(item.value as Node | null, depth + 1);
        } else if (isNode(item)) visit(item, depth + 1);
      }
    }
  };
  visit(root, 1);
}

function locatorPackage(value: string): { name: string; version: string } {
  const cleaned = value.replace(/^\//u, "").replace(/\(.+\)$/u, "");
  const locator = splitLocator(cleaned);
  if (locator === undefined || locator.rest === "") {
    throw inventoryError(
      "LOCKFILE_VERSION_MISSING",
      "The pnpm lockfile contains an ambiguous package key.",
    );
  }
  return {
    name: validatePackageName(locator.name),
    version: validateExactVersion(locator.rest),
  };
}

/** The version of a package, which Git and URL packages record separately. */
function packageVersion(locatorVersion: string, rawPackage: unknown): string {
  return !locatorVersion.startsWith("file:") &&
    isRecord(rawPackage) &&
    typeof rawPackage.version === "string"
    ? validateExactVersion(rawPackage.version)
    : locatorVersion;
}

function directDependency(
  declaredName: string,
  rawValue: unknown,
): { readonly name: string; readonly version: string } | undefined {
  const dependency =
    typeof rawValue === "string"
      ? { version: rawValue }
      : plainRecord(rawValue);
  const rawVersion = dependency.version;
  if (
    typeof rawVersion !== "string" ||
    rawVersion.startsWith("link:") ||
    rawVersion.startsWith("workspace:")
  )
    return undefined;
  if (rawVersion.startsWith("/")) return locatorPackage(rawVersion);
  const version = rawVersion.replace(/\(.+\)$/u, "");
  const specifier = dependency.specifier;
  if (typeof specifier !== "string" || !specifier.startsWith("npm:")) {
    return { name: declaredName, version: validateExactVersion(version) };
  }
  // pnpm 9 records an aliased dependency's version as "<real-name>@<version>".
  if (version.lastIndexOf("@") > 0) return locatorPackage(version);
  return {
    name: locatorPackage(specifier.slice(4)).name,
    version: validateExactVersion(version),
  };
}

function directContexts(data: Record<string, unknown>, format: "6.0" | "9.0") {
  const contexts = new Map<
    string,
    Array<{ importer: string; dependencyPath: readonly string[] }>
  >();
  const importers =
    format === "6.0"
      ? { ".": data }
      : plainRecord(
          data.importers ?? {},
          "The pnpm lockfile importers must be an object.",
        );
  for (const [importer, importerValue] of Object.entries(importers)) {
    const importerData = plainRecord(importerValue);
    for (const section of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
    ] as const) {
      const dependencies = importerData[section];
      if (dependencies === undefined) continue;
      for (const [declaredName, rawValue] of Object.entries(
        plainRecord(dependencies),
      )) {
        const resolved = directDependency(declaredName, rawValue);
        if (resolved === undefined) continue;
        const key = `${resolved.name}\0${resolved.version}`;
        const current = contexts.get(key) ?? [];
        current.push({
          importer,
          dependencyPath: Object.freeze([validatePackageName(declaredName)]),
        });
        contexts.set(key, current);
      }
    }
  }
  return contexts;
}

function packageValueOffsets(
  document: YamlLockfileDocument,
): ReadonlyMap<string, number> {
  const offsets = new Map<string, number>();
  const packages = document.get("packages", true);
  if (!isMap(packages)) return offsets;
  for (const pair of packages.items) {
    if (!isScalar(pair.key) || typeof pair.key.value !== "string") continue;
    if (offsets.has(pair.key.value)) continue;
    const value = pair.value;
    if (isNode(value) && value.range != null)
      offsets.set(pair.key.value, value.range[0]);
  }
  return offsets;
}

export function parsePnpmLockfile(
  contents: string,
  repositoryPath: string,
): DependencyInventory {
  const lockfilePath = validateLockfileInput(contents, repositoryPath);
  const document = parseYamlLockfileDocument(contents, "pnpm");
  validateYamlTree(document.contents);
  const rawData = readYamlLockfileData(document, "pnpm");
  const data = plainRecord(rawData);
  const format = data.lockfileVersion;
  if (format !== "6.0" && format !== "9.0") {
    throw inventoryError(
      "LOCKFILE_VERSION_UNSUPPORTED",
      "The pnpm lockfile version is not supported by this Zedbee release.",
    );
  }
  const packages = plainRecord(
    data.packages ?? {},
    "The pnpm lockfile packages must be an object.",
  );
  const starts = lineStarts(contents);
  const offsets = packageValueOffsets(document);
  const contexts = directContexts(data, format);
  const records: DependencyRecord[] = [];
  for (const [key, rawPackage] of Object.entries(packages)) {
    const { name, version } = locatorPackage(key);
    const offset = offsets.get(key);
    const line = offset === undefined ? undefined : lineAt(starts, offset);
    const matches = contexts.get(`${name}\0${version}`) ?? [];
    const scopes =
      matches.length === 0
        ? [{ dependencyPath: Object.freeze([name]) }]
        : matches;
    for (const scope of scopes) {
      records.push({
        name,
        version: packageVersion(version, rawPackage),
        ecosystem: "npm",
        lockfilePath,
        ...defined({ line }),
        ...scope,
      });
    }
    validateDependencyRecordCount(records.length, "pnpm");
  }
  return finalizeDependencyRecords(records);
}
