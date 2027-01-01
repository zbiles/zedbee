import { LIMITS } from "../../shared/settings/limits.js";
import { normalizeRepositoryPath } from "../../shared/repository-path.js";
import type { ContainedFileReadHooks } from "./open-contained-file.js";
import { readContainedFile } from "./read-contained-file.js";
import type { SnapshotRegistry } from "./snapshot-registry.js";
import { RepositoryInspectionError } from "./inspection-error.js";

export async function readBoundedRepositoryData(
  registry: SnapshotRegistry,
  repositoryPath: string,
  hooks: ContainedFileReadHooks = {},
): Promise<string> {
  return readContainedFile(registry, repositoryPath, {
    ...hooks,
    maxBytes: LIMITS.files.repositoryDataBytes,
  });
}

export function parseJsonData(
  contents: string,
  repositoryPath: string,
): unknown {
  try {
    return JSON.parse(contents) as unknown;
  } catch {
    const path = normalizeRepositoryPath(repositoryPath);
    throw new RepositoryInspectionError(
      "INVALID_SNAPSHOT_DATA",
      `Zedbee could not parse ${path} as JSON.`,
      { path, reason: "invalid-json" },
    );
  }
}

export async function readJsonData(
  registry: SnapshotRegistry,
  repositoryPath: string,
  hooks: ContainedFileReadHooks = {},
): Promise<unknown> {
  return parseJsonData(
    await readBoundedRepositoryData(registry, repositoryPath, hooks),
    repositoryPath,
  );
}
