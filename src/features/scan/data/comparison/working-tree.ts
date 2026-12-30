import { Environment } from "../../../../shared/settings/environment.js";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { GitClient } from "../../../../core/git/client.js";
import { GitCommandError } from "../../../../core/git/errors.js";
import {
  captureSelectedIndexComparison,
  SelectedIndexCleanupError,
  type SelectedIndexComparison,
} from "../../../../core/git/comparison/selected.js";

export class WorkingTreeCaptureError extends Error {
  constructor(cause: unknown) {
    super("Zedbee could not capture the working-tree changes.", { cause });
    this.name = "WorkingTreeCaptureError";
  }
}

/** Git reads this list like PATH; quoting keeps separators inside a path. */
function alternateObjectDirectories(objects: string): string {
  const inherited = Environment.current.gitAlternateObjectDirectories;
  const separator = process.platform === "win32" ? ";" : ":";
  return [
    JSON.stringify(objects),
    ...(inherited === undefined ? [] : [inherited]),
  ].join(separator);
}

/** Untracked, unignored files. Git lists a nested repository as "folder/". */
async function untrackedPaths(
  git: GitClient,
  signal: AbortSignal | undefined,
): Promise<readonly string[]> {
  const output = await git.run(
    ["ls-files", "--others", "--exclude-standard", "-z"],
    signal === undefined ? {} : { signal },
  );
  return output.stdout
    .split("\0")
    .filter((path) => path !== "" && !path.endsWith("/"));
}

async function stageWorkingFiles(
  git: GitClient,
  temporary: string,
  signal: AbortSignal | undefined,
): Promise<void> {
  const options = signal === undefined ? {} : { signal };
  // Conflicted entries must stay conflicted, so the scan reports them instead
  // of treating files with conflict markers as resolved.
  const unmerged = await git.run(["ls-files", "--unmerged", "-z"], options);
  if (unmerged.stdout !== "") return;
  const add = ["-c", "core.safecrlf=false", "--literal-pathspecs", "add"];
  await git.run([...add, "--update"], options);
  const untracked = await untrackedPaths(git, signal);
  if (untracked.length === 0) return;
  const pathList = join(temporary, "untracked");
  await writeFile(pathList, untracked.join("\0"), { mode: 0o600 });
  await git.run(
    [...add, `--pathspec-from-file=${pathList}`, "--pathspec-file-nul"],
    options,
  );
}

/**
 * Capture every current edit as if it had been staged, without staging it.
 * Entries go to the private index copy and new file contents to a private
 * object folder, so neither the user's index nor their repository changes.
 */
export async function captureWorkingTreeComparison(
  git: GitClient,
  signal?: AbortSignal,
): Promise<SelectedIndexComparison> {
  const selected = await captureSelectedIndexComparison(git, signal);
  try {
    const temporary = dirname(selected.bind(git).selectedComparison!.indexPath);
    const objects = join(temporary, "objects");
    await mkdir(objects, { mode: 0o700 });
    const shared = await git.run(
      ["rev-parse", "--git-path", "objects"],
      signal === undefined ? {} : { signal },
    );
    const environment = {
      GIT_OBJECT_DIRECTORY: objects,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: alternateObjectDirectories(
        resolve(git.repositoryRoot, shared.stdout),
      ),
    };
    const bind = (client: GitClient) =>
      selected.bind(client).withEnvironment(environment);
    await stageWorkingFiles(bind(git), temporary, signal);
    signal?.throwIfAborted();
    return { ...selected, objectEnvironment: environment, bind };
  } catch (error) {
    const failure =
      signal?.aborted === true ||
      (error instanceof GitCommandError && error.code !== "GIT_COMMAND_FAILED")
        ? error
        : new WorkingTreeCaptureError(error);
    try {
      await selected.cleanup();
    } catch {
      throw new SelectedIndexCleanupError(failure);
    }
    throw failure;
  }
}
