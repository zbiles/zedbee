import { normalizeRepositoryPath } from "../../../../shared/repository-path.js";
import { type ParseError, parse } from "jsonc-parser";
import { resolve, posix, relative } from "node:path";
import * as ts from "typescript";
import { readContainedFile } from "../../../files/read-contained-file.js";
import { configCandidates } from "./config-candidates.js";
import { configExtensions } from "./config-requests.js";
import {
  containedRepositoryPath,
  ConfigContentError,
  SnapshotConfigurationError,
  validateConfigPaths,
  record,
} from "./config-validation.js";
import type { PreparedSnapshotProgramFiles } from "../program-files.js";
import { configHost } from "./config-host.js";

async function readConfigRequests(
  prepared: PreparedSnapshotProgramFiles,
  configPath: string,
  config: Record<string, unknown>,
  seen: Set<string>,
): Promise<void> {
  const registry = prepared.registry;
  const extensions = configExtensions(config) as string[];
  const references = (config.references ?? []) as { path: string }[];
  const requests = [
    ...extensions.map((path) => ({ path, kind: "extends" as const })),
    ...references.map(({ path }) => ({ path, kind: "reference" as const })),
  ];
  for (const { path, kind } of requests) {
    const base = containedRepositoryPath(configPath, path);
    const resolvedPath = configCandidates(base, kind).find(
      (candidate) => registry.resolve(candidate)?.targetKind === "file",
    );
    if (resolvedPath === undefined)
      throw new SnapshotConfigurationError(configPath, "missing", [5083]);
    const configs =
      kind === "reference"
        ? prepared.referencedConfigs
        : prepared.extendedConfigs;
    configs.add(resolvedPath);
    await readConfigGraph(prepared, resolvedPath, seen);
  }
}

async function readConfigGraph(
  prepared: PreparedSnapshotProgramFiles,
  configPath: string,
  seen = new Set<string>(),
): Promise<void> {
  if (seen.has(configPath) || prepared.validatedConfigs.has(configPath)) return;
  seen.add(configPath);
  const { registry, files: loaded } = prepared;
  const absolute = resolve(registry.snapshotRoot, ...configPath.split("/"));
  const source =
    loaded.get(absolute) ?? (await readContainedFile(registry, configPath));
  loaded.set(absolute, source);
  const errors: ParseError[] = [];
  const data = parse(source, errors, { allowTrailingComma: true });
  if (errors.length > 0)
    throw new SnapshotConfigurationError(configPath, "syntax");
  try {
    validateConfigPaths(configPath, data);
  } catch (error) {
    throw new SnapshotConfigurationError(
      configPath,
      error instanceof ConfigContentError ? error.problem : "shape",
    );
  }
  const config = record(data);
  if (
    config.files !== undefined ||
    config.include !== undefined ||
    (Array.isArray(config.references) && config.references.length > 0)
  ) {
    prepared.explicitProjects.add(configPath);
  }
  const optionErrors = ts.convertCompilerOptionsFromJson(
    config.compilerOptions ?? {},
    resolve(registry.snapshotRoot, posix.dirname(configPath)),
    configPath,
  ).errors;
  if (optionErrors.length > 0)
    throw new SnapshotConfigurationError(
      configPath,
      "rejected",
      optionErrors.map(({ code }) => code),
    );
  await readConfigRequests(prepared, configPath, config, seen);
  prepared.validatedConfigs.add(configPath);
}

export async function parsePreparedConfig(
  prepared: PreparedSnapshotProgramFiles,
  configPath: string,
): Promise<ts.ParsedCommandLine> {
  const { canonicalRoot, files } = prepared;
  const size = files.size;
  await readConfigGraph(prepared, configPath);
  if (files.size !== size) {
    const sources = { ...prepared.sources };
    for (const [absolute, text] of files)
      sources[normalizeRepositoryPath(relative(canonicalRoot, absolute))] =
        text;
    prepared.sources = Object.freeze(sources);
  }
  const configAbsolute = resolve(canonicalRoot, ...configPath.split("/"));
  const parsedText = ts.parseConfigFileTextToJson(
    configAbsolute,
    files.get(configAbsolute) ?? "",
  );
  if (parsedText.error !== undefined || parsedText.config === undefined) {
    throw new SnapshotConfigurationError(
      configPath,
      "syntax",
      parsedText.error === undefined ? [] : [parsedText.error.code],
    );
  }
  const parsed = ts.parseJsonConfigFileContent(
    parsedText.config,
    configHost(files, prepared.linkedFolders),
    resolve(configAbsolute, ".."),
    undefined,
    configAbsolute,
  );
  // Empty project roots are a coverage decision for the requesting analyzer.
  // Never substitute workspace files for an explicit files/include/exclude.
  const errors = parsed.errors.filter(
    ({ code }) => code !== 18002 && code !== 18003,
  );
  if (errors.length > 0)
    throw new SnapshotConfigurationError(
      configPath,
      "rejected",
      errors.map(({ code }) => code),
    );
  return parsed;
}
