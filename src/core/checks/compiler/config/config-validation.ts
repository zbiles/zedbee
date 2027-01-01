import type { ConfigProblem } from "./config-problem.js";
import { isRecord } from "../../../../shared/is-record.js";
import { containedRelativeRequest } from "./config-requests.js";

/** What is wrong with a file's contents, before it is known which file. */
export class ConfigContentError extends TypeError {
  constructor(readonly problem: ConfigProblem) {
    super("Invalid TypeScript configuration");
  }
}

/** Internal config failures retain only repository paths and numeric TS codes. */
export class SnapshotConfigurationError extends Error {
  readonly codes: readonly number[];
  constructor(
    readonly configPath: string,
    readonly problem: ConfigProblem,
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
  if (result === undefined) throw new ConfigContentError("outside");
  return result;
}

export function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new ConfigContentError("shape");
  return value;
}

function stringList(configPath: string, value: unknown): void {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new ConfigContentError("shape");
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
      throw new ConfigContentError("shape");
    }
    for (const item of values as string[]) {
      if (!item.startsWith(".")) {
        throw new ConfigContentError("package-extends");
      }
      containedRepositoryPath(configPath, item);
    }
  }
  if (config.references !== undefined) {
    if (!Array.isArray(config.references)) {
      throw new ConfigContentError("shape");
    }
    for (const reference of config.references) {
      const path = record(reference).path;
      if (typeof path !== "string") {
        throw new ConfigContentError("shape");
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
    if (typeof path !== "string") throw new ConfigContentError("shape");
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
