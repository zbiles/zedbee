import { PNPM_WORKSPACE_FILE } from "./package-manager.js";
import { posix } from "node:path";
import { parse as parseYaml } from "yaml";
import { isRecord } from "../../shared/is-record.js";
import type { ContainedFileReadHooks } from "../files/open-contained-file.js";
import { invalidData, readStringArray } from "./package-manifest.js";
import { readBoundedRepositoryData } from "../files/read-json.js";
import {
  type SnapshotRegistry,
  pathExists,
} from "../files/snapshot-registry.js";
import { RepositoryInspectionError } from "../files/inspection-error.js";

export type ReadHooksResolver = (
  repositoryPath: string,
) => ContainedFileReadHooks | undefined;

export async function readPnpmWorkspacePatterns(
  registry: SnapshotRegistry,
  readHooks: ReadHooksResolver,
  relativeRoot = ".",
): Promise<readonly string[]> {
  const repositoryPath = posix.join(relativeRoot, PNPM_WORKSPACE_FILE);
  if (!pathExists(registry, repositoryPath)) {
    return [];
  }
  const contents = await readBoundedRepositoryData(
    registry,
    repositoryPath,
    readHooks(repositoryPath),
  );
  let parsed: unknown;
  try {
    parsed = parseYaml(contents);
  } catch {
    throw new RepositoryInspectionError(
      "INVALID_SNAPSHOT_DATA",
      `Zedbee could not parse ${repositoryPath} as YAML.`,
    );
  }
  if (!isRecord(parsed) || parsed.packages === undefined) {
    throw invalidData(repositoryPath);
  }
  return readStringArray(parsed.packages, repositoryPath);
}
