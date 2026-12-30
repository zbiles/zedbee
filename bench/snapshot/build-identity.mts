import { execa } from "execa";
import type { CoordinatorOptions } from "./coordinator-options.mjs";

async function readIdentities(roots: readonly string[]) {
  return Promise.all(
    roots.map(async (root) => {
      const git = async (args: string[]) =>
        (await execa("git", args, { cwd: root })).stdout;
      return {
        root,
        commit: await git(["rev-parse", "HEAD"]),
        tree: await git(["rev-parse", "HEAD^{tree}"]),
        dirty: await git(["status", "--porcelain"]),
      };
    }),
  );
}

/** Identify the measured builds, and refuse any that are dirty or the same. */
export async function selectBuilds({
  roots,
  baselineCommit,
  candidateCommit,
}: CoordinatorOptions) {
  const identities = await readIdentities(roots);
  const [baseline, candidate] = identities;
  const selectedRevisions =
    baseline && candidate
      ? {
          baseline: baselineCommit || baseline.commit,
          candidate: candidateCommit || candidate.commit,
        }
      : undefined;
  if (
    identities.some((identity) => identity.dirty !== "") ||
    (selectedRevisions &&
      (selectedRevisions.baseline !== baseline!.commit ||
        selectedRevisions.candidate !== candidate!.commit ||
        selectedRevisions.baseline === selectedRevisions.candidate))
  )
    throw new Error(
      "Benchmark requires distinct clean selected implementation revisions",
    );
  return {
    identities,
    selectedRevisions,
    async assertUnchanged() {
      if (
        JSON.stringify(await readIdentities(roots)) !==
        JSON.stringify(identities)
      )
        throw new Error(
          "Benchmark implementation revisions changed during measurement",
        );
    },
  };
}
