import type { ContainedFileReadHooks } from "../files/open-contained-file.js";
import { RepositoryInspectionError } from "../files/inspection-error.js";
import { readBoundedRepositoryData } from "../files/read-json.js";
import {
  type SnapshotRegistry,
  pathExists,
} from "../files/snapshot-registry.js";

export type ReadHooksResolver = (
  repositoryPath: string,
) => ContainedFileReadHooks | undefined;

/** Where the files that describe a repository's projects are read from. */
export interface ProjectSources {
  readonly registry: SnapshotRegistry;
  readonly readHooks: ReadHooksResolver;
  /** Opens the new version of a repository whose old version is being read. */
  readonly openRepaired?: (() => Promise<SnapshotRegistry>) | undefined;
  /** Opens the old version of a repository whose new version is being read. */
  readonly openPrevious?: (() => Promise<SnapshotRegistry>) | undefined;
}

export function isInvalidData(error: unknown): boolean {
  return (
    error instanceof RepositoryInspectionError &&
    error.code === "INVALID_SNAPSHOT_DATA"
  );
}

/**
 * Reads one file that describes a project. A broken old file must not block the
 * commit that repairs it, so its new version is used instead. When that is gone
 * or broken too, the old project counts as an empty one.
 */
export async function readProjectData<Data>(
  { registry, readHooks, openRepaired }: ProjectSources,
  path: string,
  parse: (contents: string, path: string) => Data,
): Promise<Data> {
  try {
    return parse(
      await readBoundedRepositoryData(registry, path, readHooks(path)),
      path,
    );
  } catch (error) {
    if (openRepaired === undefined || !isInvalidData(error)) throw error;
  }
  const repaired = await openRepaired();
  try {
    if (pathExists(repaired, path))
      return parse(await readBoundedRepositoryData(repaired, path), path);
  } catch (error) {
    if (!isInvalidData(error)) throw error;
  }
  return parse("{}", path);
}

/** True when a file that is broken now could be read before the change. */
export async function wasReadableBefore(
  { openPrevious }: ProjectSources,
  path: string,
  parse: (contents: string, path: string) => unknown,
): Promise<boolean> {
  if (openPrevious === undefined) return false;
  const previous = await openPrevious();
  if (!pathExists(previous, path)) return false;
  try {
    parse(await readBoundedRepositoryData(previous, path), path);
    return true;
  } catch (error) {
    if (!isInvalidData(error)) throw error;
    return false;
  }
}
