import { LIMITS } from "../../settings/limits.js";
import {
  isProjectPrettierVersionAccepted,
  manifestPrettierDeclaration,
} from "../../checks/prettier/project-version.js";
import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, posix, relative, resolve, sep } from "node:path";
import { parse as parseYaml } from "yaml";
import { compareCodeUnits } from "../../shared/compare.js";
import { canonicalizeSnapshotRoot } from "../../project/snapshot-root.js";
import { readJsonData } from "../../project/read-json.js";
import { isContainedPath } from "../../shared/repository-path.js";
import { openWithoutFollowing } from "../../project/open-contained-file.js";
import { readBoundedBytes } from "../../project/read-contained-bytes.js";
import { readContainedFile } from "../../project/read-contained-file.js";
import { captureWorkingTreeRegistry } from "../../project/working-tree-registry.js";
import { discoverWorkspaces } from "../../project/workspaces.js";
import type { SnapshotRegistry } from "../../project/snapshot-registry.js";

const PRETTIER_PACKAGE_NAME = "prettier";
const NODE_MODULES = "node_modules";

export interface ProjectPrettierDiscovery {
  /** Normalized repository-relative project root; "." for the repository root. */
  readonly projectRoot: string;
  readonly version?: string;
  /** Validated absolute realpath; internal only, never persisted to tracked config. */
  readonly packageRoot?: string;
  readonly declaredRange?: string;
  readonly configPaths: readonly string[];
  readonly executableConfig: boolean;
  readonly status: "available" | "missing" | "unsupported";
}

export const DATA_CONFIG_FILE_NAMES = [
  ".prettierrc",
  ".prettierrc.json",
  ".prettierrc.json5",
  ".prettierrc.yaml",
  ".prettierrc.yml",
  ".prettierrc.toml",
  ".prettierrc.js",
  ".prettierrc.cjs",
  ".prettierrc.mjs",
  ".prettierrc.ts",
  ".prettierrc.cts",
  ".prettierrc.mts",
  "prettier.config.js",
  "prettier.config.mjs",
  "prettier.config.cjs",
  "prettier.config.ts",
  "prettier.config.cts",
  "prettier.config.mts",
] as const;

const DATA_CONFIG_FILES: readonly string[] = [...DATA_CONFIG_FILE_NAMES];

export const EXECUTABLE_CONFIG_EXTENSIONS = new Set([
  ".js",
  ".cjs",
  ".mjs",
  ".ts",
  ".cts",
  ".mts",
]);

function executableConfigPath(path: string): boolean {
  const extension = path.slice(path.lastIndexOf("."));
  return EXECUTABLE_CONFIG_EXTENSIONS.has(extension);
}

async function readBoundedFile(
  path: string,
  maxBytes: number,
): Promise<string> {
  const entry = await lstat(path, { bigint: true });
  if (!entry.isFile() || entry.size > BigInt(maxBytes)) {
    throw new Error("File is not a bounded regular file");
  }
  const handle = await openWithoutFollowing(path);
  try {
    const metadata = await handle.stat({ bigint: true });
    if (
      !metadata.isFile() ||
      metadata.dev !== entry.dev ||
      metadata.ino !== entry.ino ||
      metadata.size > BigInt(maxBytes)
    ) {
      throw new Error("File is not a bounded regular file");
    }
    return (await readBoundedBytes(handle, path, maxBytes)).toString("utf8");
  } finally {
    await handle.close();
  }
}

interface InstalledPrettier {
  readonly packageRoot: string;
  readonly version: string;
}

async function installedPrettierAt(
  directory: string,
  canonicalRoot: string,
): Promise<InstalledPrettier | undefined> {
  const manifestPath = resolve(
    directory,
    NODE_MODULES,
    PRETTIER_PACKAGE_NAME,
    "package.json",
  );
  let canonicalManifest: string;
  try {
    canonicalManifest = await realpath(manifestPath);
  } catch {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      await readBoundedFile(canonicalManifest, LIMITS.files.manifestBytes),
    ) as unknown;
  } catch {
    return undefined;
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    typeof (parsed as { version?: unknown }).version !== "string"
  ) {
    return undefined;
  }
  return {
    packageRoot: dirname(canonicalManifest),
    version: (parsed as { version: string }).version,
  };
}

async function findInstalledPrettier(
  projectRootAbsolute: string,
  canonicalRoot: string,
): Promise<InstalledPrettier | undefined> {
  let current = projectRootAbsolute;
  while (isContainedPath(canonicalRoot, current)) {
    const found = await installedPrettierAt(current, canonicalRoot);
    if (found !== undefined) return found;
    if (current === canonicalRoot) break;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return undefined;
}

async function declaredPrettierRangeForProject(
  registry: SnapshotRegistry,
  projectRoot: string,
  projectManifest: unknown,
): Promise<string | undefined> {
  let current = projectRoot;
  while (true) {
    let value: unknown = projectManifest;
    if (current !== projectRoot) {
      const manifestPath =
        current === "." ? "package.json" : posix.join(current, "package.json");
      if (registry.resolve(manifestPath)?.targetKind === "file") {
        try {
          value = await readJsonData(registry, manifestPath);
        } catch {
          value = undefined;
        }
      } else {
        value = undefined;
      }
    }
    const declaredRange = manifestPrettierDeclaration(value)?.range;
    if (declaredRange !== undefined) return declaredRange;
    if (current === ".") return undefined;
    current = posix.dirname(current);
  }
}

function manifestPrettierConfig(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return (value as { prettier?: unknown }).prettier;
}

async function configPathsForProject(
  registry: SnapshotRegistry,
  projectRoot: string,
  projectRoots: readonly string[],
): Promise<readonly string[]> {
  const prefix = projectRoot === "." ? "" : `${projectRoot}/`;
  const nestedRoots = projectRoots
    .filter(
      (root) =>
        root !== projectRoot &&
        (projectRoot === "." || root.startsWith(`${projectRoot}/`)),
    )
    .map((root) => `${root}/`);
  const names = new Set<string>(DATA_CONFIG_FILES);
  const paths: string[] = [];
  const packageYamlPaths: string[] = [];
  for (const entry of registry.entries()) {
    if (
      entry.targetKind !== "file" ||
      !entry.repositoryPath.startsWith(prefix) ||
      nestedRoots.some((root) => entry.repositoryPath.startsWith(root))
    )
      continue;
    const name = posix.basename(entry.repositoryPath);
    if (names.has(name)) paths.push(entry.repositoryPath);
    else if (name === "package.yaml")
      packageYamlPaths.push(entry.repositoryPath);
  }
  for (const path of packageYamlPaths) {
    try {
      const manifest = parseYaml(
        await readContainedFile(registry, path, {
          maxBytes: LIMITS.files.configBytes,
        }),
      ) as unknown;
      if (manifestPrettierConfig(manifest) !== undefined) paths.push(path);
    } catch {
      // Native Prettier skips package manifests it cannot parse while searching.
    }
  }
  return Object.freeze(paths.sort(compareCodeUnits));
}

async function discoveryForProject(
  registry: SnapshotRegistry,
  canonicalRoot: string,
  projectRoot: string,
  manifestPath: string,
  manifest: {
    dependencyDeclarations: readonly {
      readonly name: string;
      readonly specifier: string;
    }[];
  },
  projectRoots: readonly string[],
): Promise<ProjectPrettierDiscovery | undefined> {
  const rawManifest = await readJsonData(registry, manifestPath);
  const prettierField = manifestPrettierConfig(rawManifest);
  const prettierFieldIsString = typeof prettierField === "string";
  const configPaths = await configPathsForProject(
    registry,
    projectRoot,
    projectRoots,
  );
  const executableConfig =
    configPaths.some(executableConfigPath) || prettierFieldIsString;
  const declaredRange = await declaredPrettierRangeForProject(
    registry,
    projectRoot,
    rawManifest,
  );
  const installed = await findInstalledPrettier(
    resolve(canonicalRoot, projectRoot),
    canonicalRoot,
  );
  // An installed copy alone is not a project setup: npm can hoist Zedbee's own
  // transitive Prettier into the repository root, and that must never be
  // offered as the project's formatter. A project setup exists only when the
  // project declares Prettier or configures it natively.
  const hasSetup =
    declaredRange !== undefined ||
    prettierField !== undefined ||
    configPaths.length > 0;
  if (!hasSetup) return undefined;

  const usableInstallation =
    declaredRange === undefined ? undefined : installed;
  const status: ProjectPrettierDiscovery["status"] =
    usableInstallation === undefined
      ? "missing"
      : isProjectPrettierVersionAccepted(
            usableInstallation.version,
            declaredRange,
          )
        ? "available"
        : "unsupported";

  return Object.freeze({
    projectRoot,
    ...(usableInstallation === undefined
      ? {}
      : { version: usableInstallation.version }),
    ...(usableInstallation === undefined
      ? {}
      : { packageRoot: usableInstallation.packageRoot }),
    ...(declaredRange === undefined ? {} : { declaredRange }),
    configPaths,
    executableConfig,
    status,
  });
}

export async function discoverProjectPrettier(
  repositoryRoot: string,
): Promise<readonly ProjectPrettierDiscovery[]> {
  const canonicalRoot = await canonicalizeSnapshotRoot(repositoryRoot);
  const registry = await captureWorkingTreeRegistry(canonicalRoot);
  const workspaces = await discoverWorkspaces(registry);
  const projectRoots = workspaces.map((workspace) => workspace.relativeRoot);
  const results: ProjectPrettierDiscovery[] = [];
  // Retain parallel discovery while limiting simultaneous reads in monorepos.
  // Join each batch before exposing a failure or starting more work.
  const batchSize = 4;
  for (let index = 0; index < workspaces.length; index += batchSize) {
    const discovered = await Promise.allSettled(
      workspaces
        .slice(index, index + batchSize)
        .map((workspace) =>
          discoveryForProject(
            registry,
            canonicalRoot,
            workspace.relativeRoot,
            workspace.manifestPath,
            workspace.manifest,
            projectRoots,
          ),
        ),
    );
    for (const discovery of discovered) {
      if (discovery.status === "rejected") throw discovery.reason;
      if (discovery.value !== undefined) results.push(discovery.value);
    }
  }
  return Object.freeze(
    results.sort((left, right) =>
      compareCodeUnits(left.projectRoot, right.projectRoot),
    ),
  );
}

/** Internal helper for tests and Task 4; never exported through the CLI surface. */
export function repositoryRelativePath(
  canonicalRoot: string,
  path: string,
): string | undefined {
  const fromRoot = relative(canonicalRoot, path).split(sep).join("/");
  if (
    fromRoot === "" ||
    isAbsolute(fromRoot) ||
    fromRoot === ".." ||
    fromRoot.startsWith("../")
  ) {
    return undefined;
  }
  return fromRoot;
}

export async function inspectProjectPrettierDiscovery(
  root: string,
  discover = discoverProjectPrettier,
) {
  try {
    return { status: "completed" as const, entries: await discover(root) };
  } catch {
    return { status: "failed" as const, entries: [] as const };
  }
}
