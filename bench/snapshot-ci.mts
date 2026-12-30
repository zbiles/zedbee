import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { execa } from "execa";
import type * as Checkouts from "./snapshot/checkout-measurement.mjs";
import type * as Selection from "./snapshot/matrix-selection.mjs";
import { loadModule } from "./support/load-module.mjs";

const { buildCheckouts, measureAndGate, resolveBaseline } = await loadModule<
  typeof Checkouts
>(import.meta.url, "./snapshot/checkout-measurement.mts");
const { readMatrixSelection } = await loadModule<typeof Selection>(
  import.meta.url,
  "./snapshot/matrix-selection.mts",
);

const temporary = resolve(
  process.env.RUNNER_TEMP ?? process.env.TMPDIR ?? ".snapshot-ci",
);
const selection = readMatrixSelection(process.env);
const checkouts = {
  root: process.cwd(),
  baseRoot: join(temporary, "zedbee-snapshot-baseline"),
  output: join(temporary, "snapshot-performance.json"),
  baseline: await resolveBaseline(process.env.SNAPSHOT_BASELINE_REF),
};
await mkdir(temporary, { recursive: true });
await execa("git", [
  "worktree",
  "add",
  "--detach",
  checkouts.baseRoot,
  checkouts.baseline,
]);
try {
  await buildCheckouts(checkouts);
  await measureAndGate(checkouts, selection);
} finally {
  await execa("git", ["worktree", "remove", "--force", checkouts.baseRoot]);
}
