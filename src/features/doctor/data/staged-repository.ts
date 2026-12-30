import { loadConfigFromIndex } from "../../../core/configuration/git-config.js";
import { GitClient } from "../../../core/git/client.js";
import { readStagedChangeSet } from "../../../core/git/read-change-set.js";
import { resolveGitRepositoryRoot } from "../../../core/git/repository-root.js";
import { buildSnapshotPair } from "../../../core/git/snapshot/build.js";

/** Rejects unless Git runs and `cwd` is inside a repository. */
export async function requireGitRepository(cwd: string): Promise<void> {
  await new GitClient(cwd).run(["--version"]);
  await resolveGitRepositoryRoot(cwd);
}

/** Runs `operation` on a temporary copy of the staged files. */
export async function withSnapshots<T>(
  cwd: string,
  operation: (targetDir: string) => Promise<T>,
): Promise<T> {
  const root = await resolveGitRepositoryRoot(cwd);
  const snapshots = await buildSnapshotPair(root, new GitClient(root));
  try {
    return await operation(snapshots.targetDir);
  } finally {
    await snapshots.cleanup();
  }
}

/** The staged settings, and the staged changes they apply to. */
export async function readStagedSelection(
  root: string,
  configPath: string | undefined,
) {
  const git = new GitClient(root);
  const config = await loadConfigFromIndex(root, git, configPath);
  return { config, changeSet: await readStagedChangeSet(git) };
}
