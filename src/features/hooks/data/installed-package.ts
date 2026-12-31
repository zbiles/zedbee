import {
  relativeRepositoryPath,
  isContainedPath,
} from "../../../shared/repository-path.js";
import { isFileNotFound } from "../../../shared/path-errors.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { open, realpath, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { compareCodeUnits } from "../../../shared/compare.js";
import { isRecord } from "../../../shared/is-record.js";
import { readBoundedBytes } from "../../../core/project/read-contained-bytes.js";
import { captureWorkingTreeRegistry } from "../../../core/project/working-tree-registry.js";
import { discoverWorkspaces } from "../../../core/project/workspaces.js";

/** A usable copy of Zedbee inside the repository. */
interface InstalledPackage {
  readonly packageRoot: string;
  /** Relative to the repository root, starting with `./`. */
  readonly cliPath: string;
}

/** The bound applies to the bytes read, not only to an earlier stat. */
async function readInstalledManifest(manifestPath: string): Promise<unknown> {
  const handle = await open(manifestPath, "r");
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size > LIMITS.files.manifestBytes)
      throw new RangeError("Unsupported Zedbee package manifest");
    const bytes = await readBoundedBytes(
      handle,
      manifestPath,
      LIMITS.files.manifestBytes,
    );
    return JSON.parse(bytes.toString("utf8"));
  } finally {
    await handle.close();
  }
}

function manifestBin(manifest: unknown): string | undefined {
  if (!isRecord(manifest) || manifest.name !== "zedbee") return undefined;
  const bin = isRecord(manifest.bin) ? manifest.bin.zedbee : manifest.bin;
  return typeof bin === "string" ? bin : undefined;
}

async function installationAt(
  repositoryRoot: string,
  packageRoot: string,
): Promise<InstalledPackage | undefined> {
  const bin = manifestBin(
    await readInstalledManifest(join(packageRoot, "package.json")),
  );
  if (bin === undefined) return undefined;
  const path = resolve(packageRoot, bin);
  if (!isContainedPath(packageRoot, path) || !(await stat(path)).isFile())
    return undefined;
  if (!isContainedPath(await realpath(packageRoot), await realpath(path)))
    return undefined;
  const repositoryPath = `./${relativeRepositoryPath(repositoryRoot, path)}`;
  if (/[\r\n\0]/u.test(repositoryPath)) return undefined;
  return {
    packageRoot,
    cliPath: repositoryPath,
  };
}

/** Read installed package metadata only; never execute packages during setup. */
async function installedPackage(
  repositoryRoot: string,
  projectRoot: string,
): Promise<InstalledPackage | undefined> {
  let directory = resolve(repositoryRoot, projectRoot);
  while (isContainedPath(repositoryRoot, directory)) {
    try {
      return await installationAt(
        repositoryRoot,
        join(directory, "node_modules", "zedbee"),
      );
    } catch (error) {
      if (!isFileNotFound(error)) return undefined;
    }
    if (directory === repositoryRoot) break;
    directory = dirname(directory);
  }
  return undefined;
}

export async function installationCandidates(repositoryRoot: string) {
  const root = await realpath(repositoryRoot);
  const projects = await discoverWorkspaces(
    await captureWorkingTreeRegistry(root),
  );
  const declared = projects.filter((project) =>
    project.manifest.dependencyNames.has("zedbee"),
  );
  // Prefer the repository root, then stable discovery order. Any selected copy
  // remains repository-relative so the hook also works in clones/worktrees.
  declared.sort((a, b) =>
    a.relativeRoot === "."
      ? -1
      : b.relativeRoot === "."
        ? 1
        : compareCodeUnits(a.relativeRoot, b.relativeRoot),
  );
  return { root, projects, declared };
}

export async function firstInstallation(
  root: string,
  declared: ReadonlyArray<{ readonly relativeRoot: string }>,
): Promise<InstalledPackage | undefined> {
  for (const project of declared) {
    const installation = await installedPackage(root, project.relativeRoot);
    if (installation !== undefined) return installation;
  }
  return undefined;
}

/** The schema shipped with an installation, when it is a contained file. */
export async function installedSchemaReference(
  root: string,
  packageRoot: string,
): Promise<string | undefined> {
  const schema = join(packageRoot, "schema", "zedbee.schema.json");
  try {
    if (
      !(await stat(schema)).isFile() ||
      !isContainedPath(await realpath(packageRoot), await realpath(schema))
    )
      return undefined;
    return `./${relativeRepositoryPath(root, schema)}`;
  } catch {
    return undefined;
  }
}
