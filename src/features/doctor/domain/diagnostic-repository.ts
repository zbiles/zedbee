import { GitClient } from "../../../core/git/client.js";
import { resolveGitRepositoryRoot } from "../../../core/git/repository-root.js";
import { buildSnapshotPair } from "../../../core/git/snapshot/build.js";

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
