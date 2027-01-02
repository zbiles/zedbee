import { loadConfigFromIndex } from "../../../core/configuration/git-config.js";
import { GitClient } from "../../../core/git/client.js";
import { discoverStagedChangeSet } from "../../../core/git/read-change-set.js";
import { resolveGitRepositoryRoot } from "../../../core/git/repository-root.js";
import { buildSnapshotPair } from "../../../core/git/snapshot/build.js";
import type { SnapshotPair } from "../../../core/git/snapshot/pair.js";
import { inspectRepository } from "../../../core/project/inspect-repository.js";
import type { RepositoryInspection } from "../../../core/project/types.js";

/** Rejects unless Git runs and `cwd` is inside a repository. */
export async function requireGitRepository(cwd: string): Promise<void> {
  await new GitClient(cwd).run(["--version"]);
  await resolveGitRepositoryRoot(cwd);
}

/**
 * One temporary copy of the staged files, made when first needed. Checks that
 * share it must only read it.
 */
export class StagedCopy {
  #pair: Promise<SnapshotPair> | undefined;
  #inspection: Promise<RepositoryInspection> | undefined;

  constructor(private readonly cwd: string) {}

  async directory(): Promise<string> {
    this.#pair ??= this.#build();
    return (await this.#pair).targetDir;
  }

  inspection(): Promise<RepositoryInspection> {
    this.#inspection ??= this.directory().then((directory) =>
      inspectRepository(directory),
    );
    return this.#inspection;
  }

  /** Removes the copy. A copy that could not be made leaves nothing behind. */
  async remove(): Promise<void> {
    const pair = await this.#pair?.catch(() => undefined);
    await pair?.cleanup();
  }

  async #build(): Promise<SnapshotPair> {
    const root = await resolveGitRepositoryRoot(this.cwd);
    return buildSnapshotPair(root, new GitClient(root));
  }
}

/** Runs `operation` on a copy of the staged files that nothing else uses. */
export async function withStagedCopy<T>(
  cwd: string,
  operation: (copy: StagedCopy) => Promise<T>,
): Promise<T> {
  const copy = new StagedCopy(cwd);
  try {
    return await operation(copy);
  } finally {
    await copy.remove();
  }
}

/** The staged settings, and the staged changes they apply to. */
export async function readStagedSelection(
  root: string,
  configPath: string | undefined,
) {
  const git = new GitClient(root);
  const config = await loadConfigFromIndex(root, git, configPath);
  return { config, changeSet: await discoverStagedChangeSet(git) };
}
