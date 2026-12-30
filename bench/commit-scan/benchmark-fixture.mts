import { createHash } from "node:crypto";
import { readdir, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { execa } from "execa";
import { isContainedPath } from "../../scripts/shared/contained-path.mjs";
import type { CommitBenchmarkOptions } from "./arguments.mjs";

type Git = (args: string[]) => Promise<string>;

export async function installationDigest(root: string): Promise<string> {
  const hash = createHash("sha256");
  hash.update(await readFile(join(root, "package.json")));
  const walk = async (directory: string) => {
    for (const entry of (
      await readdir(directory, { withFileTypes: true })
    ).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) {
        hash.update(relative(root, path));
        hash.update(await readFile(path));
      } else
        throw Error("Benchmark installation contains unsupported entries.");
    }
  };
  await walk(join(root, "dist"));
  return hash.digest("hex");
}

function repositoryGit(repository: string): Git {
  return async (args) => {
    const result = await execa("git", args, {
      cwd: repository,
      reject: false,
      stdin: "ignore",
    });
    if (result.exitCode !== 0)
      throw Error("Benchmark Git identity validation failed.");
    return result.stdout;
  };
}

async function resolvePaths(options: CommitBenchmarkOptions) {
  const cli = await realpath(options.cli);
  const repository = await realpath(options.repository);
  const installation = dirname(dirname(cli));
  const requestedOutput = resolve(options.output);
  const output = join(
    await realpath(dirname(requestedOutput)),
    basename(requestedOutput),
  );
  if (
    isContainedPath(repository, output) ||
    isContainedPath(installation, output)
  )
    throw Error(
      "Benchmark output must be outside the measured repository and CLI installation.",
    );
  return { cli, repository, installation, output };
}

async function assertNoActiveMerge(repository: string, git: Git) {
  const mergeHead = resolve(
    repository,
    await git(["rev-parse", "--git-path", "MERGE_HEAD"]),
  );
  try {
    await readFile(mergeHead);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  throw Error("The benchmark checkout must have no active merge.");
}

async function resolveComparison(options: CommitBenchmarkOptions, git: Git) {
  const commit = (revision: string) =>
    git(["rev-parse", "--verify", `${revision}^{commit}`]);
  const baseline = await commit(options.baseline);
  const target = await commit(options.target);
  if ((await git(["rev-parse", "HEAD"])) !== baseline)
    throw Error(
      "The disposable repository HEAD must be the requested baseline.",
    );
  await git(["diff", "--cached", "--quiet", target, "--"]);
  const comparison = options.comparison ?? "commit";
  const parents = (await git(["show", "-s", "--format=%P", target])).split(" ");
  if (comparison === "merge" && (parents.length < 2 || parents[0] !== baseline))
    throw Error(
      "The target must be a merge commit whose first parent is the baseline.",
    );
  return {
    baseline,
    target,
    comparison,
    comparisonParents: comparison === "merge" ? parents : [baseline],
  };
}

/** Prove the checkout stages exactly the target before anything is timed. */
export async function validateBenchmarkFixture(
  options: CommitBenchmarkOptions,
) {
  const paths = await resolvePaths(options);
  const git = repositoryGit(paths.repository);
  const compared = await resolveComparison(options, git);
  await assertNoActiveMerge(paths.repository, git);
  const parentPaths = await Promise.all(
    compared.comparisonParents.map(async (parent) =>
      (await git(["diff", "--name-only", "-z", parent, compared.target, "--"]))
        .split("\0")
        .filter(Boolean),
    ),
  );
  const index = await git(["diff", "--cached", "--raw"]);
  const digest = await installationDigest(paths.installation);
  return {
    ...paths,
    ...compared,
    parentPaths,
    installationDigest: digest,
    /** Reject the run if the measured files moved underneath it. */
    async assertUnchanged() {
      if (
        (await git(["rev-parse", "HEAD"])) !== compared.baseline ||
        (await git(["diff", "--cached", "--raw"])) !== index ||
        (await installationDigest(paths.installation)) !== digest
      )
        throw Error(
          "Benchmark source/index or installation changed during measurement; discard this run.",
        );
      await assertNoActiveMerge(paths.repository, git);
    },
  };
}

export type BenchmarkFixture = Awaited<
  ReturnType<typeof validateBenchmarkFixture>
>;
