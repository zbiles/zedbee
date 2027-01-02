import { relativeRepositoryPath } from "#src/shared/repository-path.js";
import { sha256Hex } from "#src/shared/sha256.js";
import { LIMITS } from "#src/shared/settings/limits.js";
import { joinSnapshotReaders } from "#src/core/git/snapshot/work.js";
import { findProjectEslintConfig } from "./config-file.js";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import {
  createProjectWorkspace,
  type ProjectWorkspace,
} from "#src/features/formatting/index.js";
import { isContainedPath } from "#src/shared/repository-path.js";
import {
  ProjectEslintFailureError,
  type ProjectEslintInput,
} from "#src/features/lint/contract/project/types.js";

interface PendingDigest {
  readonly name: string;
  readonly path: string;
  readonly size: number;
  /** Identity prefix: `file:<size>` or `symlink:<target path>`. */
  readonly kind: string;
}

interface InventoryWalk {
  readonly root: string;
  readonly signal: AbortSignal;
  readonly installedDependencies: boolean;
  readonly files: Map<string, string>;
  readonly pending: PendingDigest[];
}

function repositoryPathOf(root: string, path: string): string {
  return relativeRepositoryPath(root, path);
}

async function digestFile(
  path: string,
  size: number,
  signal: AbortSignal,
): Promise<string> {
  // The reused formatter mirror omits larger files. ESLint rules may inspect any
  // captured data file, so omission must instead make this check incomplete.
  if (size > LIMITS.mirror.fileBytes) throw new Error("Oversized input");
  const bytes = await readFile(path, { signal });
  if (bytes.length !== size) throw new Error("Input changed during capture");
  return sha256Hex(bytes);
}

async function linkDigest(
  root: string,
  name: string,
  path: string,
): Promise<PendingDigest> {
  const target = await realpath(path);
  if (!isContainedPath(root, target)) throw new Error("External link");
  const metadata = await lstat(target);
  if (!metadata.isFile()) throw new Error("Unsupported link");
  return {
    name,
    path: target,
    size: metadata.size,
    kind: `symlink:${repositoryPathOf(root, target)}`,
  };
}

async function walkCaptured(
  walk: InventoryWalk,
  directory: string,
): Promise<void> {
  walk.signal.throwIfAborted();
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules") {
      if (walk.installedDependencies) continue;
      throw new Error("Captured dependencies cannot be omitted");
    }
    const path = join(directory, entry.name);
    const metadata = await lstat(path);
    const name = repositoryPathOf(walk.root, path);
    if (metadata.isDirectory()) {
      walk.files.set(name, "directory");
      await walkCaptured(walk, path);
    } else if (metadata.isFile())
      walk.pending.push({
        name,
        path,
        size: metadata.size,
        kind: `file:${metadata.size}`,
      });
    else if (metadata.isSymbolicLink())
      walk.pending.push(await linkDigest(walk.root, name, path));
    else throw new Error("Unsupported captured input");
  }
}

async function inventory(
  root: string,
  signal: AbortSignal,
  installedDependencies: boolean,
): Promise<ReadonlyMap<string, string>> {
  const walk: InventoryWalk = {
    root,
    signal,
    installedDependencies,
    files: new Map<string, string>(),
    pending: [],
  };
  await walkCaptured(walk, root);
  for (
    let start = 0;
    start < walk.pending.length;
    start += LIMITS.concurrency.fileDigests
  ) {
    signal.throwIfAborted();
    await joinSnapshotReaders(
      walk.pending
        .slice(start, start + LIMITS.concurrency.fileDigests)
        .map(async (file) => {
          const digest = await digestFile(file.path, file.size, signal);
          walk.files.set(file.name, `${file.kind}:${digest}`);
        }),
    );
  }
  return walk.files;
}

export async function createProjectEslintWorkspace(
  input: ProjectEslintInput,
): Promise<{ workspace: ProjectWorkspace; configFile: string }> {
  let workspace: ProjectWorkspace | undefined;
  try {
    const captured = await inventory(
      await realpath(input.snapshotRoot),
      input.signal,
      false,
    );
    if (
      input.files.some((file) => {
        const value = captured.get(file);
        return value === undefined || value === "directory";
      })
    )
      throw new Error("Requested input is not captured");
    workspace = await createProjectWorkspace(
      {
        repositoryRoot: input.checkoutRoot,
        snapshotRoot: input.snapshotRoot,
        projectRoot: input.projectRoot,
        typePackages: true,
      },
      input.signal,
    );
    const mirrored = await inventory(workspace.treeRoot, input.signal, true);
    if (
      captured.size !== mirrored.size ||
      [...captured].some(([path, identity]) => mirrored.get(path) !== identity)
    )
      throw new Error("The mirror does not preserve captured inputs");
  } catch {
    await workspace?.dispose().catch(() => undefined);
    throw new ProjectEslintFailureError(
      input.signal.aborted
        ? "PROJECT_ESLINT_CANCELLED"
        : "PROJECT_ESLINT_LAYOUT_UNSUPPORTED",
    );
  }
  try {
    const selected = await findProjectEslintConfig(
      workspace.treeRoot,
      input.projectRoot,
      "mirror",
    );
    if (selected.supported && selected.path !== undefined)
      return { workspace, configFile: selected.path };
  } catch (error) {
    await workspace.dispose();
    throw error;
  }
  await workspace.dispose();
  throw new ProjectEslintFailureError("PROJECT_ESLINT_CONFIG_UNSUPPORTED");
}
