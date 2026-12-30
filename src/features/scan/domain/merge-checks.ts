import { isGitObjectId } from "../../../core/git/comparison/base-ref.js";
import type { CheckResult, Finding } from "../../../core/findings/types.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import type { ScanReport } from "../../reports/index.js";

function findingKey(finding: Finding): string {
  return JSON.stringify([finding.id, finding.message, finding.location]);
}

function checkKey(check: CheckResult): string {
  return JSON.stringify([check.checkId, check.target ?? "."]);
}

function totalDurationMs(checks: readonly CheckResult[]): number {
  return checks.reduce((sum, check) => sum + check.durationMs, 0);
}

function countFindingKeys(findings: readonly Finding[]): Map<string, number> {
  const count = new Map<string, number>();
  for (const finding of findings) {
    const key = findingKey(finding);
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  return count;
}

/** The first result for each check and target in one parent report. */
function indexChecks(report: ScanReport): Map<string, CheckResult> {
  const index = new Map<string, CheckResult>();
  for (const check of report.checks) {
    const key = checkKey(check);
    if (!index.has(key)) index.set(key, check);
  }
  return index;
}

/** A blocking incomplete result outranks every other incomplete one. */
function findIncomplete(
  present: readonly CheckResult[],
): CheckResult | undefined {
  return (
    present.find(
      (check) =>
        check.status === "incomplete" &&
        check.incompleteDisposition === "block",
    ) ?? present.find((check) => check.status === "incomplete")
  );
}

function incompleteForParent(
  incomplete: CheckResult,
  parent: string | null | undefined,
  durationMs: number,
): CheckResult {
  const { error } = incomplete;
  return {
    ...incomplete,
    ...(error?.snapshot === "last-commit" && isGitObjectId(parent)
      ? { error: { ...error, comparisonParent: parent } }
      : {}),
    durationMs,
  };
}

/** Findings of the first result that every other parent also reports. */
function sharedFindings(
  first: CheckResult,
  others: readonly CheckResult[],
  parentEvidence: readonly string[],
): Finding[] {
  const counts = others.map((check) => countFindingKeys(check.findings));
  return first.findings
    .filter((finding) => {
      const key = findingKey(finding);
      if (counts.some((count) => (count.get(key) ?? 0) === 0)) return false;
      for (const count of counts) count.set(key, count.get(key)! - 1);
      return true;
    })
    .map((finding) => ({
      ...finding,
      attribution: {
        ...finding.attribution,
        evidence: [...finding.attribution.evidence, ...parentEvidence].sort(
          compareCodeUnits,
        ),
      },
    }));
}

/** Combine one check's result from each parent, `undefined` where missing. */
function mergeCheck(
  checks: readonly (CheckResult | undefined)[],
  reports: readonly ScanReport[],
  parentEvidence: readonly string[],
): CheckResult {
  const present = checks.filter(
    (check): check is CheckResult => check !== undefined,
  );
  const incomplete = findIncomplete(present);
  if (incomplete !== undefined)
    return incompleteForParent(
      incomplete,
      reports[checks.indexOf(incomplete)]?.baseline,
      totalDurationMs(present),
    );
  const first =
    present.find((check) => check.status === "completed") ?? present[0]!;
  if (checks.some((check) => check === undefined))
    return {
      ...first,
      status: "incomplete",
      findings: [],
      incompleteDisposition: "block",
      error: {
        code: "MERGE_COMPARISON_INCOMPLETE",
        message: "A merge check could not be compared against every parent.",
        remediation: "Resolve the missing parent analysis and scan again.",
      },
    };
  if (present.every((check) => check.status === "skipped")) return first;
  // A legitimate not-applicable parent comparison cannot introduce a finding.
  if (present.some((check) => check.status === "skipped"))
    return {
      ...first,
      durationMs: totalDurationMs(present),
      findings: [],
    };
  return {
    ...first,
    durationMs: totalDurationMs(present),
    findings: sharedFindings(first, present.slice(1), parentEvidence),
  };
}

export function mergeChecks(reports: readonly ScanReport[]): CheckResult[] {
  const indexes = reports.map(indexChecks);
  const keys = [...new Set(indexes.flatMap((index) => [...index.keys()]))].sort(
    compareCodeUnits,
  );
  const parentEvidence = reports.map(
    (report) => `merge-parent:${report.baseline}`,
  );
  return keys.map((key) =>
    mergeCheck(
      indexes.map((index) => index.get(key)),
      reports,
      parentEvidence,
    ),
  );
}
