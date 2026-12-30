import assert from "node:assert/strict";

/** The checks every upgrade commit must run in the affected workspaces. */
export const COMPARED_CHECKS = Object.freeze(["lint", "types"]);

/** Make an installed hook print a JSON report that a rehearsal can read. */
export function reportingHook(body) {
  return body.replace(
    "scan --hook-invocation",
    "scan --hook-invocation --format json --no-color --no-animations --no-service",
  );
}

/** Pick the JSON report out of everything a commit printed. */
export function parseHookReport(output) {
  return JSON.parse(
    output.slice(output.indexOf("{"), output.lastIndexOf("}") + 1),
  );
}

export function findCheck(report, checkId, target) {
  return report.checks.find(
    (check) => check.checkId === checkId && check.target === target,
  );
}

export function assertChecksSkipped(report, target) {
  for (const id of COMPARED_CHECKS)
    assert.ok(
      report.checks.some(
        (check) =>
          check.checkId === id &&
          check.target === target &&
          check.status === "skipped",
      ),
    );
}

function assertHealthySibling(report, target) {
  for (const id of COMPARED_CHECKS) {
    const sibling = findCheck(report, id, target);
    assert.ok(
      sibling?.status === "skipped" ||
        (sibling?.status === "completed" &&
          sibling.comparisonContext?.status === "comparable"),
    );
  }
}

function assertExpectedFindings(report, expected) {
  if (!expected.error) {
    assert.ok(report.checks.every((check) => check.findings.length === 0));
    return;
  }
  assert.ok(
    report.checks.some(
      (check) =>
        check.target === expected.workspace &&
        check.findings.some((finding) => finding.rule === "typescript/TS2322"),
    ),
  );
}

export function assertUpgradeCommit(report, expected) {
  assert.equal(report.mode, "index");
  assert.equal(report.changedFileCount, expected.files);
  assert.equal(report.exitCode, expected.error ? 1 : 0);
  assert.equal(report.outcome, expected.error ? "blocked" : "pass");
  assert.ok(report.checks.every((check) => check.status !== "incomplete"));
  for (const id of COMPARED_CHECKS) {
    const check = findCheck(report, id, expected.workspace);
    assert.equal(
      check?.status,
      "completed",
      `${id} must run in ${expected.workspace}`,
    );
    assert.equal(check.comparisonContext?.status, "comparable");
  }
  if (expected.healthySibling)
    assertHealthySibling(report, expected.healthySibling);
  if (expected.skipped) assertChecksSkipped(report, expected.skipped);
  assertExpectedFindings(report, expected);
}
