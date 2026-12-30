import { execa } from "execa";
import type { MatrixSelection } from "./matrix-selection.mjs";

import { GIT_OBJECT_ID } from "./matrix-values.mjs";

interface MeasuredCheckouts {
  baseRoot: string;
  root: string;
  baseline: string;
  output: string;
}

/** Resolve the ref to one commit, so that it cannot move during the job. */
export async function resolveBaseline(
  reference: string | undefined,
): Promise<string> {
  if (!reference)
    throw new Error("An explicit snapshot baseline ref is required");
  const { stdout } = await execa("git", [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${reference}^{commit}`,
  ]);
  if (!GIT_OBJECT_ID.test(stdout)) throw new Error("Invalid baseline identity");
  return stdout;
}

/**
 * Install the baseline, then build both checkouts. The workflow has already
 * installed the candidate, whose node_modules this script is running from.
 */
export async function buildCheckouts({
  baseRoot,
  root,
}: MeasuredCheckouts): Promise<void> {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const run = (cwd: string, args: string[]) =>
    execa(npm, args, { cwd, stdio: "inherit" });
  await run(baseRoot, ["ci", "--ignore-scripts"]);
  await run(baseRoot, ["run", "build"]);
  await run(root, ["run", "build"]);
}

function runBenchmark(entryPoint: string, args: string[]) {
  return execa(
    process.execPath,
    ["--experimental-strip-types", entryPoint, ...args],
    { stdio: "inherit" },
  );
}

/** Measure the selected cell in both checkouts, then apply its gate. */
export async function measureAndGate(
  { baseRoot, root, baseline, output }: MeasuredCheckouts,
  { size, scenario, cli, matrix }: MatrixSelection,
): Promise<void> {
  const head = await execa("git", ["rev-parse", "HEAD"], { cwd: root });
  await runBenchmark("bench/snapshot-preparation.mts", [
    ...["--baseline-root", baseRoot],
    ...["--implementation-root", root],
    ...["--baseline-commit", baseline],
    ...["--candidate-commit", head.stdout],
    ...["--kind", cli ? "cli" : "preparation"],
    ...["--sizes", size],
    ...["--scenarios", scenario],
    ...(cli
      ? ["--cache-modes", cli.cache, "--executor-modes", cli.executor]
      : []),
    ...["--output", output],
  ]);
  await runBenchmark("bench/snapshot-gates.mts", [
    output,
    ...(matrix ? ["--matrix"] : []),
  ]);
}
