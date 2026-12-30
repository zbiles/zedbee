import { isFileNotFound } from "../../shared/path-errors.js";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { GitClient } from "../client.js";
import { isGitObjectId } from "./base-ref.js";
import { invalidSelection, resolveIndexBaseline } from "./index-baseline.js";
import { type IndexState, indexState, sameIndexState } from "./index-state.js";

export interface SelectedIndexComparison {
  readonly baselineCommit: string | null;
  /** Lets clients not bound to this index read contents stored outside the repository. */
  readonly objectEnvironment?: Readonly<Record<string, string>>;
  bind(client: GitClient): GitClient;
  cleanup(): Promise<void>;
}

export class SelectedIndexCleanupError extends Error {
  constructor(readonly originalError: unknown) {
    super("Zedbee could not remove its private selected index.", {
      cause: originalError,
    });
    this.name = "SelectedIndexCleanupError";
  }
}

async function mergeHeads(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isFileNotFound(error)) return undefined;
    throw error;
  }
}

type RunOptions = { readonly signal?: AbortSignal };

async function readSelectionSources(
  git: GitClient,
  options: RunOptions,
  signal: AbortSignal | undefined,
) {
  const [baseline, merge, index] = await Promise.allSettled([
    resolveIndexBaseline(git, signal),
    git.run(["rev-parse", "--git-path", "MERGE_HEAD"], options),
    git.run(["rev-parse", "--git-path", "index"], options),
  ]);
  // These reads are independent, but all Git children must settle before this
  // owner can fail or create the private selection directory.
  if (baseline.status === "rejected") throw baseline.reason;
  if (merge.status === "rejected") throw merge.reason;
  if (index.status === "rejected") throw index.reason;
  return {
    baselineCommit: baseline.value,
    mergePath: resolve(git.repositoryRoot, merge.value.stdout),
    indexPath: resolve(git.repositoryRoot, index.value.stdout),
  };
}

/** Fill the private index that `bound` already points at. */
async function writePrivateIndex(
  bound: GitClient,
  privateIndex: string,
  selected: IndexState | undefined,
  options: RunOptions,
): Promise<void> {
  if (selected === undefined) {
    await bound.run(["read-tree", "--empty"], options);
    return;
  }
  await writeFile(privateIndex, selected.bytes, { mode: 0o600, flag: "wx" });
  // Git rechecks files as new as the index. Keep the original time so an
  // edit made right after staging is not mistaken for unchanged content.
  await utimes(privateIndex, selected.modifiedAt, selected.modifiedAt);
  // Resolve split-index dependencies using Git's own hash validation, and
  // remove the link extension only in our private index. Preserve ITA/stages.
  await bound.run(["update-index", "--no-split-index"], options);
}

/** Copy staging metadata once; source blobs stay in Git until materialization. */
export async function captureSelectedIndexComparison(
  git: GitClient,
  signal?: AbortSignal,
): Promise<SelectedIndexComparison> {
  signal?.throwIfAborted();
  const options = signal ? { signal } : {};
  const { baselineCommit, mergePath, indexPath } = await readSelectionSources(
    git,
    options,
    signal,
  );
  const incoming = await mergeHeads(mergePath);
  const before = await indexState(indexPath);
  const temporary = await mkdtemp(join(tmpdir(), "zedbee-selection-"));
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    await rm(temporary, { recursive: true, force: true });
    cleaned = true;
  };
  try {
    const privateIndex = join(temporary, "index");
    const diffBase =
      baselineCommit ??
      (await git.run(["hash-object", "-t", "tree", "--stdin"], options)).stdout;
    if (!isGitObjectId(diffBase)) return invalidSelection();
    const parents = incoming?.trim().split(/\r?\n/u);
    const bind = (client: GitClient) =>
      client.withSelectedIndex(privateIndex, baselineCommit, diffBase, parents);
    await writePrivateIndex(bind(git), privateIndex, before, options);
    const after = await indexState(indexPath);
    if (
      baselineCommit !== (await resolveIndexBaseline(git, signal)) ||
      incoming !== (await mergeHeads(mergePath)) ||
      !sameIndexState(before, after)
    )
      return invalidSelection();
    signal?.throwIfAborted();
    return { baselineCommit, bind, cleanup };
  } catch (error) {
    try {
      await cleanup();
    } catch {
      throw new SelectedIndexCleanupError(error);
    }
    throw error;
  }
}
