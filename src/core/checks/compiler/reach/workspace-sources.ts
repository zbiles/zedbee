import { posix } from "node:path";
import { LIMITS } from "../../../../shared/settings/limits.js";
import { captureImportableRegistry } from "../../../files/capture-snapshot-registry.js";
import { readContainedFile } from "../../../files/read-contained-file.js";
import type { SnapshotRegistry } from "../../../files/snapshot-registry.js";
import { joinSnapshotReaders } from "../../../git/snapshot/work.js";
import { relativeRepositoryPath } from "../../../../shared/repository-path.js";
import { findLinkedFolders } from "../linked-folders.js";
import { SOURCE_PATH } from "../../../project/source-paths.js";
import {
  addManifestMentions,
  addSourceMentions,
  mayDeclareGlobals,
  noMentions,
  type SourceMentions,
} from "./mentions.js";

interface ImportableFiles {
  readonly registry: SnapshotRegistry;
  readonly byOwner: ReadonlyMap<string, readonly string[]>;
  /** Folders that each workspace has links to. */
  readonly linkedFolders: ReadonlyMap<string, readonly string[]>;
}

function addTo(
  lists: Map<string, string[]>,
  owner: string,
  path: string,
): void {
  const paths = lists.get(owner) ?? [];
  paths.push(path);
  lists.set(owner, paths);
}

interface WorkspaceMentions extends SourceMentions {
  /** What the files that may declare globals mention. */
  readonly byGlobals: SourceMentions;
}

const isManifest = (path: string) => posix.basename(path) === "package.json";

/** Reads what each workspace's files import, once per workspace. */
export class WorkspaceSources {
  private files: Promise<ImportableFiles> | undefined;
  private readonly mentions = new Map<string, Promise<WorkspaceMentions>>();

  constructor(
    private readonly snapshotRoot: string,
    private readonly ownerOf: (path: string) => string,
    private readonly signal: AbortSignal | undefined,
  ) {}

  mentionsOf(owner: string): Promise<WorkspaceMentions> {
    let pending = this.mentions.get(owner);
    if (pending === undefined) {
      pending = this.readMentions(owner);
      this.mentions.set(owner, pending);
    }
    return pending;
  }

  /** Includes folders such as `generated`, whose files are only imported. */
  private async listFiles(): Promise<ImportableFiles> {
    const registry = await captureImportableRegistry(this.snapshotRoot);
    const byOwner = new Map<string, string[]>();
    const linkedFolders = new Map<string, string[]>();
    const { targets } = findLinkedFolders(registry, undefined);
    for (const [link, folder] of targets)
      addTo(
        linkedFolders,
        this.ownerOf(relativeRepositoryPath(registry.snapshotRoot, link)),
        relativeRepositoryPath(registry.snapshotRoot, folder) || ".",
      );
    for (const { kind, repositoryPath } of registry.entries()) {
      if (kind !== "file") continue;
      if (!SOURCE_PATH.test(repositoryPath) && !isManifest(repositoryPath))
        continue;
      addTo(byOwner, this.ownerOf(repositoryPath), repositoryPath);
    }
    return { registry, byOwner, linkedFolders };
  }

  private async readMentions(owner: string): Promise<WorkspaceMentions> {
    this.files ??= this.listFiles();
    const { registry, byOwner, linkedFolders } = await this.files;
    const mentions = { ...noMentions(), byGlobals: noMentions() };
    for (const folder of linkedFolders.get(owner) ?? [])
      mentions.folders.add(folder);
    const read = async (path: string) => {
      const text = await readContainedFile(registry, path, {
        maxBytes: LIMITS.compilerScope.sourceBytes,
      });
      if (isManifest(path)) return addManifestMentions(mentions, path, text);
      addSourceMentions(mentions, path, text);
      if (mayDeclareGlobals(path, text))
        addSourceMentions(mentions.byGlobals, path, text);
    };
    const paths = byOwner.get(owner) ?? [];
    const batch = LIMITS.concurrency.fileReads;
    for (let start = 0; start < paths.length; start += batch) {
      this.signal?.throwIfAborted();
      await joinSnapshotReaders(paths.slice(start, start + batch).map(read));
    }
    return mentions;
  }
}
