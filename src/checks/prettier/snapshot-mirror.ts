import {
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { LIMITS } from "../../settings/limits.js";
import { compareCodeUnits } from "../../shared/compare.js";
import { isContainedPath } from "../../shared/repository-path.js";
import { ProjectWorkspaceLayoutError } from "./workspace-layout-error.js";

/** A path below the root, or undefined for the root itself and anything outside. */
export function repositoryRelative(
  root: string,
  absolute: string,
): string | undefined {
  const value = relative(root, absolute).split(sep).join("/");
  if (
    value === "" ||
    isAbsolute(value) ||
    value === ".." ||
    value.startsWith("../")
  ) {
    return undefined;
  }
  return value;
}

/** Copies a snapshot's own files and contained links into a new tree. */
class SnapshotMirror {
  private readonly copiedFiles = new Set<string>();
  private readonly links = new Map<string, string>();

  constructor(
    private readonly snapshotRoot: string,
    private readonly treeRoot: string,
    private readonly signal: AbortSignal,
  ) {}

  async build(): Promise<void> {
    await this.copyDirectory(this.snapshotRoot);
    for (const path of this.links.keys()) await this.copyLink(path);
  }

  private async copyDirectory(directory: string): Promise<void> {
    if (this.signal.aborted) throw new Error("Workspace build aborted");
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries.sort((left, right) =>
      compareCodeUnits(left.name, right.name),
    )) {
      const absolute = join(directory, entry.name);
      const metadata = await lstat(absolute);
      if (metadata.isSymbolicLink()) {
        this.links.set(absolute, await readlink(absolute));
      } else if (metadata.isDirectory()) {
        if (entry.name !== "node_modules") await this.copyDirectory(absolute);
      } else if (
        metadata.isFile() &&
        metadata.size <= LIMITS.mirror.fileBytes
      ) {
        await this.copyFile(absolute);
      }
    }
  }

  private async copyFile(absolute: string): Promise<void> {
    const path = repositoryRelative(this.snapshotRoot, absolute);
    if (path === undefined) return;
    const destination = join(this.treeRoot, ...path.split("/"));
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, await readFile(absolute), { mode: 0o600 });
    this.copiedFiles.add(absolute);
  }

  /**
   * Resolves only names from the snapshot inventory. Never follows a link into
   * the live checkout, installed dependencies, or another filesystem tree.
   */
  private linkedFile(path: string): string | undefined {
    let target = path;
    const seen = new Set<string>();
    while (this.links.has(target) && !seen.has(target)) {
      seen.add(target);
      const linkTarget = this.links.get(target)!;
      if (isAbsolute(linkTarget)) break;
      target = resolve(dirname(target), linkTarget);
      if (!isContainedPath(this.snapshotRoot, target)) break;
    }
    return this.copiedFiles.has(target) ? target : undefined;
  }

  private async copyLink(path: string): Promise<void> {
    const target = this.linkedFile(path);
    if (target === undefined) {
      throw new ProjectWorkspaceLayoutError(
        "A snapshot symlink cannot be reproduced as a contained file link; project formatting is incomplete.",
      );
    }
    const destination = join(this.treeRoot, relative(this.snapshotRoot, path));
    const mirroredTarget = join(
      this.treeRoot,
      relative(this.snapshotRoot, target),
    );
    await mkdir(dirname(destination), { recursive: true });
    await symlink(
      relative(dirname(destination), mirroredTarget),
      destination,
      "file",
    );
  }
}

export function mirrorSnapshot(
  snapshotRoot: string,
  treeRoot: string,
  signal: AbortSignal,
): Promise<void> {
  return new SnapshotMirror(snapshotRoot, treeRoot, signal).build();
}
