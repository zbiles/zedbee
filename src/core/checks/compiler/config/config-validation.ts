import { containedRelativeRequest } from "./config-requests.js";

/** Internal config failures retain only repository paths and numeric TS codes. */
export class SnapshotConfigurationError extends Error {
  readonly codes: readonly number[];
  constructor(
    readonly configPath: string,
    codes: readonly number[] = [],
  ) {
    super("Invalid TypeScript configuration");
    this.name = "SnapshotConfigurationError";
    this.codes = Object.freeze([...new Set(codes)].sort((a, b) => a - b));
  }
}

export function containedRepositoryPath(
  from: string,
  requested: string,
): string {
  const result = containedRelativeRequest(from, requested);
  if (result === undefined) {
    throw new TypeError("Unsafe TypeScript configuration path");
  }
  return result;
}

export function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("Invalid TypeScript configuration");
  }
  return value as Record<string, unknown>;
}

function stringList(configPath: string, value: unknown): void {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new TypeError("Invalid TypeScript configuration path list");
  }
  for (const item of value as string[]) {
    containedRepositoryPath(configPath, item.replaceAll("*", "placeholder"));
  }
}

export function validateConfigPaths(configPath: string, value: unknown): void {
  const config = record(value);
  for (const field of ["files", "include", "exclude"] as const) {
    stringList(configPath, config[field]);
  }
  const extension = config.extends;
  if (extension !== undefined) {
    const values = Array.isArray(extension) ? extension : [extension];
    if (values.some((item) => typeof item !== "string")) {
      throw new TypeError("Invalid TypeScript configuration extension");
    }
    for (const item of values as string[]) {
      if (!item.startsWith(".")) {
        throw new TypeError("Package TypeScript configuration is not allowed");
      }
      containedRepositoryPath(configPath, item);
    }
  }
  if (config.references !== undefined) {
    if (!Array.isArray(config.references)) {
      throw new TypeError("Invalid TypeScript project references");
    }
    for (const reference of config.references) {
      const path = record(reference).path;
      if (typeof path !== "string") {
        throw new TypeError("Invalid TypeScript project reference");
      }
      containedRepositoryPath(configPath, path);
    }
  }
  if (config.compilerOptions === undefined) return;
  const options = record(config.compilerOptions);
  for (const field of [
    "baseUrl",
    "rootDir",
    "outDir",
    "declarationDir",
    "tsBuildInfoFile",
    "outFile",
  ] as const) {
    const path = options[field];
    if (path === undefined) continue;
    if (typeof path !== "string")
      throw new TypeError("Invalid TypeScript path");
    containedRepositoryPath(configPath, path);
  }
  stringList(configPath, options.typeRoots);
  stringList(configPath, options.rootDirs);
  if (options.paths !== undefined) {
    for (const substitutions of Object.values(record(options.paths))) {
      stringList(configPath, substitutions);
    }
  }
}
