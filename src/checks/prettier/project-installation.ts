import { LIMITS } from "../../settings/limits.js";
import {
  isProjectPrettierVersionAccepted,
  manifestPrettierDeclaration,
  SUPPORTED_PROJECT_PRETTIER_RANGE,
  type ManifestDeclaration,
} from "./project-version.js";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { lstat, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import semver from "semver";
import {
  ContainedFileSizeError,
  openWithoutFollowing,
} from "../../project/open-contained-file.js";
import { isContainedPath } from "../../shared/repository-path.js";
import { readBoundedBytes } from "../../project/read-contained-bytes.js";
import { ProjectPrettierFailureError } from "./project-error.js";
import type {
  ProjectPrettierFailure,
  ProjectPrettierInstallation,
} from "./project-types.js";

async function readBoundedFile(
  path: string,
  maxBytes: number,
): Promise<Buffer> {
  const handle = await openWithoutFollowing(path);
  try {
    return await readBoundedBytes(handle, path, maxBytes);
  } finally {
    await handle.close();
  }
}

async function readBounded(path: string, maxBytes: number): Promise<string> {
  const metadata = await lstat(path);
  if (!metadata.isFile()) {
    throw new Error("unbounded read");
  }
  return (await readBoundedFile(path, maxBytes)).toString("utf8");
}

function reportedProjectRoot(projectRoot: string): string {
  return projectRoot === "" ? "." : projectRoot;
}

function installationFailure(
  code: ProjectPrettierFailure["code"],
  message: string,
  projectRoot: string,
): ProjectPrettierFailureError {
  return new ProjectPrettierFailureError({
    code,
    message,
    projectRoot: reportedProjectRoot(projectRoot),
  });
}

/**
 * Resolves the Prettier declaration from the *selected snapshot*, never the
 * live working tree, so an unstaged manifest edit cannot change whether a
 * staged or committed scan may execute the formatter.
 */
async function snapshotPrettierDeclaration(
  snapshotRoot: string,
  projectRoot: string,
): Promise<ManifestDeclaration> {
  let directory = resolve(snapshotRoot, projectRoot);
  while (isContainedPath(snapshotRoot, directory)) {
    try {
      const manifest = JSON.parse(
        await readBounded(
          join(directory, "package.json"),
          LIMITS.files.manifestBytes,
        ),
      );
      const declaration = manifestPrettierDeclaration(manifest);
      if (declaration !== undefined) return declaration;
    } catch {
      /* Missing or unreadable manifest; keep walking upward. */
    }
    if (directory === snapshotRoot) break;
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  throw installationFailure(
    "PROJECT_PRETTIER_INSTALL_MISSING",
    "The selected snapshot does not declare Prettier for this project.",
    projectRoot,
  );
}

async function resolveEntryUrl(packageRoot: string): Promise<string> {
  const manifestPath = join(packageRoot, "package.json");
  const esmEntry = join(packageRoot, "index.mjs");
  try {
    const metadata = await lstat(esmEntry);
    if (metadata.isFile()) return pathToFileURL(esmEntry).href;
  } catch {
    /* Fall through to package exports. */
  }
  const require = createRequire(manifestPath);
  try {
    return pathToFileURL(require.resolve("prettier")).href;
  } catch {
    /* Fall through to declared entry points. */
  }
  const manifest = JSON.parse(
    await readBounded(manifestPath, LIMITS.files.manifestBytes),
  ) as {
    main?: string;
    module?: string;
  };
  const candidate =
    (typeof manifest.module === "string" &&
      join(packageRoot, manifest.module)) ||
    (typeof manifest.main === "string" && join(packageRoot, manifest.main));
  if (typeof candidate === "string") {
    return pathToFileURL(resolve(candidate)).href;
  }
  return pathToFileURL(join(packageRoot, "index.mjs")).href;
}

interface InstalledManifest {
  bytes: Buffer;
  canonicalPath: string;
  version: string;
}

/**
 * Reads `node_modules/prettier/package.json` at one hoist level. Returns
 * `undefined` when the manifest is missing, not a regular file, too large,
 * unreadable, or has no string version — every one of those means "keep
 * walking up", not a failure, matching the previous chain behaviour.
 */
async function installedManifestAt(
  directory: string,
): Promise<InstalledManifest | undefined> {
  const manifestPath = join(
    directory,
    "node_modules",
    "prettier",
    "package.json",
  );
  let canonicalManifest: string;
  try {
    canonicalManifest = await realpath(manifestPath);
  } catch {
    return undefined;
  }
  const metadata = await lstat(canonicalManifest);
  if (
    !metadata.isFile() ||
    metadata.size > BigInt(LIMITS.files.manifestBytes)
  ) {
    return undefined;
  }
  let bytes: Buffer;
  try {
    bytes = await readBoundedFile(manifestPath, LIMITS.files.manifestBytes);
  } catch {
    return undefined;
  }
  const manifest = JSON.parse(bytes.toString("utf8")) as {
    version?: unknown;
  };
  if (typeof manifest.version !== "string") return undefined;
  return { bytes, canonicalPath: canonicalManifest, version: manifest.version };
}

async function entryDigest(entryPath: string): Promise<string> {
  const handle = await openWithoutFollowing(entryPath);
  try {
    const hash = createHash("sha256");
    let read = 0;
    while (true) {
      const bytes = await readBoundedBytes(
        handle,
        entryPath,
        LIMITS.projectPrettier.entryBytes,
      );
      if (bytes.byteLength === 0) break;
      if (read + bytes.byteLength > LIMITS.projectPrettier.entryBytes) {
        throw new ContainedFileSizeError(
          entryPath,
          LIMITS.projectPrettier.entryBytes,
        );
      }
      hash.update(bytes);
      read += bytes.byteLength;
    }
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

function installationFrom(input: {
  projectRoot: string;
  packageRoot: string;
  entryUrl: string;
  version: string;
  declaredRange: string;
  entryHash: string;
  manifestBytes: Buffer;
}): ProjectPrettierInstallation {
  const identity = createHash("sha256")
    .update(input.entryHash, "utf8")
    .update("\0")
    .update(input.manifestBytes)
    .update("\0")
    .update(input.packageRoot, "utf8")
    .digest("hex");
  return Object.freeze({
    projectRoot: reportedProjectRoot(input.projectRoot),
    packageRoot: input.packageRoot,
    entryUrl: input.entryUrl,
    version: input.version,
    declaredRange: input.declaredRange,
    identity,
  });
}

export async function resolveProjectPrettierInstallation(
  repositoryRoot: string,
  projectRoot: string,
  snapshotRoot: string,
): Promise<ProjectPrettierInstallation> {
  const checkoutRoot = await realpath(repositoryRoot);
  const declaration = await snapshotPrettierDeclaration(
    snapshotRoot,
    projectRoot,
  );
  const projectDirectory = resolve(repositoryRoot, projectRoot);
  let current = await realpath(projectDirectory).catch(() => projectDirectory);
  while (true) {
    let installed: InstalledManifest | undefined;
    try {
      installed = await installedManifestAt(current);
    } catch {
      installed = undefined;
    }
    if (installed === undefined) {
      if (current === checkoutRoot) break;
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
      continue;
    }
    const packageRoot = dirname(installed.canonicalPath);
    const entryUrl = await resolveEntryUrl(packageRoot);
    const normalizedVersion = semver.valid(installed.version);
    if (
      normalizedVersion === null ||
      !isProjectPrettierVersionAccepted(normalizedVersion, declaration.range)
    ) {
      throw installationFailure(
        "PROJECT_PRETTIER_VERSION_UNSUPPORTED",
        `The installed Prettier ${installed.version} does not satisfy the supported range ${SUPPORTED_PROJECT_PRETTIER_RANGE} or the project's declared ${declaration.range}.`,
        projectRoot,
      );
    }
    const entryPath = fileURLToPath(entryUrl);
    const entryMetadata = await lstat(entryPath);
    if (
      !entryMetadata.isFile() ||
      entryMetadata.size > BigInt(LIMITS.projectPrettier.entryBytes)
    ) {
      throw installationFailure(
        "PROJECT_PRETTIER_INSTALL_MISSING",
        "The installed Prettier entry is unreadable or too large to validate.",
        projectRoot,
      );
    }
    const entryHash = await entryDigest(entryPath);
    return installationFrom({
      projectRoot,
      packageRoot,
      entryUrl,
      version: normalizedVersion,
      declaredRange: declaration.range,
      entryHash,
      manifestBytes: installed.bytes,
    });
  }
  throw installationFailure(
    "PROJECT_PRETTIER_INSTALL_MISSING",
    "No installed Prettier satisfying the project declaration was found.",
    projectRoot,
  );
}
