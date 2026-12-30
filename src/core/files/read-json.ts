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

export async function readJsonData(
  registry: SnapshotRegistry,
  repositoryPath: string,
  hooks: ContainedFileReadHooks = {},
): Promise<unknown> {
  const contents = await readBoundedRepositoryData(
    registry,
    repositoryPath,
    hooks,
  );

  try {
    return JSON.parse(contents) as unknown;
  } catch {
    throw new RepositoryInspectionError(
      "INVALID_SNAPSHOT_DATA",
      `Zedbee could not parse ${normalizeRepositoryPath(repositoryPath)} as JSON.`,
    );
  }
}
