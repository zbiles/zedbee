import { isFileNotFound } from "../../../../shared/path-errors.js";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { GitClient } from "../../../../core/git/client.js";
import { isGitObjectId } from "../../../../core/git/comparison/base-ref.js";

export class MergeComparisonError extends Error {
  constructor(
    readonly code:
      | "MERGE_PARENTS_UNAVAILABLE"
      | "MERGE_PARENTS_INVALID"
      | "MERGE_INDEX_UNRESOLVED",
  ) {
    super(
      code === "MERGE_INDEX_UNRESOLVED"
        ? "The merge index still contains unresolved conflicts."
        : code === "MERGE_PARENTS_INVALID"
          ? "Zedbee could not validate the merge parent commits."
          : "Zedbee could not identify the incoming merge parent commits.",
    );
    this.name = "MergeComparisonError";
  }
}

function githeadParents(
  environment: Readonly<Record<string, string | undefined>>,
): string[] {
  return Object.keys(environment)
    .filter((key) => /^GITHEAD_/u.test(key))
    .map((key) => key.slice("GITHEAD_".length));
}

async function readIncomingMergeHeads(
  git: GitClient,
  environment: Readonly<Record<string, string | undefined>>,
  options: { signal?: AbortSignal },
): Promise<string[]> {
  const selected = git.selectedComparison;
  if (selected !== undefined) {
    return selected.mergeHeads === undefined
      ? githeadParents(environment)
      : [...selected.mergeHeads];
  }
  const path = (
    await git.run(["rev-parse", "--git-path", "MERGE_HEAD"], options)
  ).stdout;
  try {
    return (await readFile(resolve(git.repositoryRoot, path), "utf8"))
      .trim()
      .split(/\r?\n/u);
  } catch (error) {
    if (!isFileNotFound(error)) throw error;
    return githeadParents(environment);
  }
}

async function resolveParentCommits(
  git: GitClient,
  refs: readonly string[],
  options: { signal?: AbortSignal },
): Promise<string[]> {
  const parents = new Set<string>();
  // Join a bounded batch before validating or starting the next group.
  // This keeps ordinary two-parent merges concurrent while limiting Git
  // processes for octopus merges.
  const batchSize = 4;
  for (let index = 0; index < refs.length; index += batchSize) {
    const outputs = await Promise.allSettled(
      refs
        .slice(index, index + batchSize)
        .map((ref) =>
          git.tryRun(
            ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`],
            options,
          ),
        ),
    );
    for (const output of outputs) {
      if (output.status === "rejected") throw output.reason;
      if (output.value.exitCode !== 0 || !isGitObjectId(output.value.stdout))
        throw new MergeComparisonError("MERGE_PARENTS_INVALID");
      parents.add(output.value.stdout);
    }
  }
  return [...parents];
}

/** Git writes MERGE_HEAD after the automatic merge hook, but supplies GITHEAD_<oid> before it. */
export async function resolveMergeComparison(
  git: GitClient,
  environment: Readonly<Record<string, string | undefined>>,
  required: boolean,
  signal?: AbortSignal,
): Promise<{ parents: readonly string[]; tree: string } | undefined> {
  const options = signal === undefined ? {} : { signal };
  const incoming = await readIncomingMergeHeads(git, environment, options);
  if (incoming.length === 0) {
    if (required) throw new MergeComparisonError("MERGE_PARENTS_UNAVAILABLE");
    return undefined;
  }
  if (incoming.length > 100 || incoming.some((id) => !isGitObjectId(id)))
    throw new MergeComparisonError("MERGE_PARENTS_INVALID");
  const parents = await resolveParentCommits(
    git,
    [git.selectedComparison?.baselineCommit ?? "HEAD", ...incoming],
    options,
  );
  if (parents.length < 2)
    throw new MergeComparisonError("MERGE_PARENTS_INVALID");
  const unresolved = await git.run(["ls-files", "--unmerged", "-z"], options);
  if (unresolved.stdout !== "")
    throw new MergeComparisonError("MERGE_INDEX_UNRESOLVED");
  const tree = (await git.run(["write-tree"], options)).stdout;
  if (!isGitObjectId(tree))
    throw new MergeComparisonError("MERGE_PARENTS_INVALID");
  return { parents: Object.freeze(parents), tree };
}
