import assert from "node:assert/strict";
import { assertUpgradeCommit, parseHookReport } from "./hook-report.mjs";

/** Stage exactly these paths, commit them, and check the hook's report. */
export function commitThroughHook({ git, version }, paths, expected) {
  git(["add", "--", ...paths]);
  assert.deepEqual(
    git(["diff", "--cached", "--name-only"]).split("\n").sort(),
    [...paths].sort(),
  );
  const before = git(["rev-parse", "HEAD"]);
  const output = git(
    ["commit", "--no-gpg-sign", "--message", "upgrade smoke"],
    {
      expectedStatuses: [expected.error ? 1 : 0],
      combinedOutput: true,
    },
  );
  assert.ok(
    output.includes("{"),
    `Missing hook report from ${paths.join(", ")}.\n${output}`,
  );
  const report = parseHookReport(output);
  assertUpgradeCommit(report, { ...expected, files: paths.length });
  assert.ok(
    report.checks.some(
      (check) => check.comparisonContext?.swarmVersion === version,
    ),
  );
  const after = git(["rev-parse", "HEAD"]);
  assert.equal(after === before, Boolean(expected.error));
}

/** Commit what is already staged and return the hook's report. */
export function commitStaged({ git }, message, overrides = {}) {
  return parseHookReport(
    git(["commit", "--no-gpg-sign", "-m", message], {
      combinedOutput: true,
      ...overrides,
    }),
  );
}
