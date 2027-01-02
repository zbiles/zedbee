import { isGitObjectId } from "../../../core/git/comparison/base-ref.js";
import {
  type LineRange,
  intersectRanges,
} from "../../../core/git/change-set.js";
import { sha256Hex } from "../../../shared/sha256.js";
import type { CheckResult, Finding } from "../../../core/findings/types.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import type { ScanReport } from "../../reports/index.js";

/** Leaves out the message, which can quote a value from one parent. */
function findingKey(finding: Finding): string {
  return JSON.stringify([finding.id, finding.location]);
}

/** A scan's own failures share one check, so each keeps the file it names. */
function checkKey({ checkId, target = ".", error }: CheckResult): string {
  return JSON.stringify(
    checkId === "zedbee" && error !== undefined
      ? [checkId, target, error.code, error.path]
      : [checkId, target],
  );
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

/**
 * Each parent's results by check and target. Files a check left out are listed
 * beside what it found at the same target, so the two are kept apart.
 */
function indexChecks(report: ScanReport): Map<string, CheckResult> {
  const index = new Map<string, CheckResult>();
  const add = (key: string, check: CheckResult) => {
    if (!index.has(key)) index.set(key, check);
  };
  const ran = report.checks.filter(({ status }) => status !== "skipped");
  for (const check of ran) add(checkKey(check), check);
  for (const check of report.checks) {
    if (check.status !== "skipped") continue;
    const key = checkKey(check);
    add(index.has(key) ? `${key}:left-out` : key, check);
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

/** Whether a finding covers just the changed lines, which differ by parent. */
function coversChangedLines(finding: Finding): boolean {
  return finding.attribution.kind === "transformation-diff";
}

function reportedLines(check: CheckResult, like: Finding): LineRange[] {
  return check.findings.flatMap(({ rule, attribution, location }) =>
    rule === like.rule &&
    attribution.kind === like.attribution.kind &&
    location?.file === like.location?.file &&
    location?.startLine !== undefined
      ? [
          {
            start: location.startLine,
            end: location.endLine ?? location.startLine,
          },
        ]
      : [],
  );
}

/** The parts of a finding on lines that every other parent reports too. */
function sharedLineFindings(
  finding: Finding,
  others: readonly CheckResult[],
): Finding[] {
  const { location } = finding;
  if (location?.startLine === undefined) return [];
  const { file, startLine, endLine = startLine } = location;
  return others
    .reduce(
      (lines, other) => intersectRanges(lines, reportedLines(other, finding)),
      [{ start: startLine, end: endLine }],
    )
    .map(({ start, end }) =>
      start === startLine && end === endLine
        ? finding
        : {
            ...finding,
            id: sha256Hex(
              [finding.check, finding.rule, file, start, end].join("\0"),
            ),
            location: { file, startLine: start, endLine: end },
            attribution: {
              ...finding.attribution,
              evidence: [`Every merge parent reports lines ${start}-${end}`],
            },
          },
    );
}

/** Findings of the first result that every other parent also reports. */
function sharedFindings(
  first: CheckResult,
  others: readonly CheckResult[],
  parentEvidence: readonly string[],
): Finding[] {
  const counts = others.map((check) => countFindingKeys(check.findings));
  return first.findings
    .flatMap((finding) => {
      if (coversChangedLines(finding))
        return sharedLineFindings(finding, others);
      const key = findingKey(finding);
      if (counts.some((count) => (count.get(key) ?? 0) === 0)) return [];
      for (const count of counts) count.set(key, count.get(key)! - 1);
      return [finding];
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
