import { PNPM_WORKSPACE_FILE } from "./package-manager.js";
import { posix } from "node:path";
import { parse as parseYaml } from "yaml";
import { isRecord } from "../../shared/is-record.js";
import { invalidData, readStringArray } from "./package-manifest.js";
import { type ProjectSources, readProjectData } from "./project-data.js";
import { pathExists } from "../files/snapshot-registry.js";
import { RepositoryInspectionError } from "../files/inspection-error.js";

export async function readPnpmWorkspacePatterns(
  sources: ProjectSources,
  relativeRoot = ".",
): Promise<readonly string[]> {
  const repositoryPath = posix.join(relativeRoot, PNPM_WORKSPACE_FILE);
  return pathExists(sources.registry, repositoryPath)
    ? readProjectData(sources, repositoryPath, parseWorkspacePatterns)
    : [];
}

function parseWorkspacePatterns(
  contents: string,
  repositoryPath: string,
): readonly string[] {
  let parsed: unknown;
  try {
    parsed = parseYaml(contents);
  } catch {
    throw new RepositoryInspectionError(
      "INVALID_SNAPSHOT_DATA",
      `Zedbee could not parse ${repositoryPath} as YAML.`,
      { path: repositoryPath, reason: "invalid-yaml" },
    );
  }
  // pnpm also keeps settings here, so the file may be empty or list no packages.
  if (parsed === null) return [];
  if (!isRecord(parsed)) throw invalidData(repositoryPath);
  if (parsed.packages === undefined || parsed.packages === null) return [];
  return readStringArray(parsed.packages, repositoryPath);
}
