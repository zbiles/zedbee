import type { CheckExecutionResult } from "../checks/contract/adapter.js";
import { sanitizeAnalyzerDiagnostic } from "../checks/results/diagnostics.js";
import type { FixableCheckId } from "../checks/results/fix-candidate.js";
import type { PolicyDecision } from "../scan/policy.js";
import { compareCodeUnits } from "../shared/compare.js";
import { freezeResult } from "../shared/freeze-result.js";
import type {
  FixPlan,
  FixPlanCheck,
  FixPlanCheckIssue,
  FixPlanFile,
  FixPlanItem,
  FixPlanSummary,
  WorkingFilePreview,
} from "./types.js";

export function fixesFor(item: FixPlanItem): number {
  return item.fixes ?? (item.scope === "finding" ? item.findingIds.length : 1);
}

function totalFixes(items: readonly FixPlanItem[]): number {
  return items.reduce((total, item) => total + fixesFor(item), 0);
}

function planFile(
  preview: WorkingFilePreview,
  items: readonly FixPlanItem[],
): FixPlanFile {
  const skipped = items.filter((item) => item.status === "skipped");
  const fixes = totalFixes(items);
  const skippedFixes = totalFixes(skipped);
  const applicableFixes = fixes - skippedFixes;
  const reasons = new Set(
    skipped.flatMap(({ reason }) => (reason === undefined ? [] : [reason])),
  );
  return Object.freeze({
    path: preview.path,
    fixes,
    applicableFixes,
    skippedFixes,
    status:
      skippedFixes === 0
        ? ("applicable" as const)
        : applicableFixes === 0
          ? ("skipped" as const)
          : ("partial" as const),
    reasons: Object.freeze([...reasons]),
    hasUnstagedChanges: preview.hasUnstagedChanges,
  });
}

export function groupItemsByFile(
  items: readonly FixPlanItem[],
): Map<string, FixPlanItem[]> {
  const itemsByFile = new Map<string, FixPlanItem[]>();
  for (const item of items) {
    const group = itemsByFile.get(item.file);
    if (group === undefined) itemsByFile.set(item.file, [item]);
    else group.push(item);
  }
  return itemsByFile;
}

function planFiles(
  workingFiles: ReadonlyMap<string, WorkingFilePreview>,
  items: readonly FixPlanItem[],
): readonly FixPlanFile[] {
  const itemsByFile = groupItemsByFile(items);
  return [...workingFiles.values()]
    .map((preview) => planFile(preview, itemsByFile.get(preview.path) ?? []))
    .sort((left, right) => compareCodeUnits(left.path, right.path));
}

/** True when a blocking finding would remain after every applicable fix. */
function leavesBlockingFinding(
  items: readonly FixPlanItem[],
  decision: PolicyDecision | undefined,
): boolean {
  const fixable = new Set(
    items
      .filter((item) => item.status !== "skipped")
      .flatMap((item) => item.findingIds),
  );
  return (
    decision?.summary.findings.some(
      (finding) => finding.severity === "error" && !fixable.has(finding.id),
    ) ?? false
  );
}

export function createPublicPlan({
  selected,
  items,
  workingFiles,
  checks,
  decision,
}: {
  readonly selected: readonly FixableCheckId[];
  readonly items: readonly FixPlanItem[];
  readonly workingFiles: ReadonlyMap<string, WorkingFilePreview>;
  readonly checks: readonly FixPlanCheck[];
  readonly decision?: PolicyDecision | undefined;
}): FixPlan {
  const files = planFiles(workingFiles, items);
  const summary: FixPlanSummary = Object.freeze({
    fixes: totalFixes(items),
    files: files.length,
    blocking: items.reduce((total, item) => total + item.blocking, 0),
    warnings: items.reduce((total, item) => total + item.warnings, 0),
    skipped: totalFixes(items.filter((item) => item.status === "skipped")),
  });
  return freezeResult({
    target: "index" as const,
    selectedChecks: selected,
    exitCode:
      checks.some((check) => check.status === "incomplete") ||
      leavesBlockingFinding(items, decision)
        ? (1 as const)
        : (0 as const),
    checks,
    summary,
    files,
    items,
  });
}

function publicCheckIssue(issue: FixPlanCheckIssue): FixPlanCheckIssue {
  return {
    code: issue.code,
    ...(issue.diagnostic === undefined
      ? {}
      : { diagnostic: sanitizeAnalyzerDiagnostic(issue.diagnostic) }),
    message: issue.message,
    ...(issue.path === undefined ? {} : { path: issue.path }),
    ...(issue.remediation === undefined
      ? {}
      : { remediation: issue.remediation }),
  };
}

export function planChecks(
  selected: readonly FixableCheckId[],
  executions: readonly CheckExecutionResult[],
  items: readonly FixPlanItem[],
): readonly FixPlanCheck[] {
  return Object.freeze(
    selected.map((checkId): FixPlanCheck => {
      const checkExecutions = executions.filter(
        (execution) => execution.result.checkId === checkId,
      );
      const incomplete = checkExecutions.filter(
        (execution) => execution.result.status === "incomplete",
      );
      const completed = checkExecutions.some(
        (execution) => execution.result.status === "completed",
      );
      const fixes = items
        .filter((item) => item.checkId === checkId && item.status !== "skipped")
        .reduce((total, item) => total + fixesFor(item), 0);
      const issues = incomplete.flatMap((execution) => {
        const error = execution.result.error;
        return error === undefined
          ? [
              {
                code: "CHECK_INCOMPLETE",
                message: "The check could not finish.",
              },
            ]
          : [publicCheckIssue(error)];
      });
      if (incomplete.length > 0) {
        return Object.freeze({
          checkId,
          status: "incomplete" as const,
          fixes,
          issues: Object.freeze(issues),
        });
      }
      if (completed || fixes > 0) {
        return Object.freeze({
          checkId,
          status: "completed" as const,
          fixes,
          issues: Object.freeze([]),
        });
      }
      const reasons = checkExecutions.flatMap((execution) =>
        execution.result.skipReason === undefined
          ? []
          : [execution.result.skipReason],
      );
      return Object.freeze({
        checkId,
        status: "not-applicable" as const,
        fixes: 0,
        issues: Object.freeze([]),
        reason: reasons[0] ?? "No applicable target was found.",
      });
    }),
  );
}

/** Serializes only the public, source-free plan projection. */
export function projectPublicFixPlan(plan: FixPlan): FixPlan {
  return {
    target: plan.target,
    selectedChecks: [...plan.selectedChecks],
    exitCode: plan.exitCode,
    ...(plan.checks === undefined
      ? {}
      : {
          checks: plan.checks.map((check) => ({
            checkId: check.checkId,
            status: check.status,
            fixes: check.fixes,
            issues: check.issues.map(publicCheckIssue),
            ...(check.reason === undefined ? {} : { reason: check.reason }),
          })),
        }),
    summary: {
      fixes: plan.summary.fixes,
      files: plan.summary.files,
      blocking: plan.summary.blocking,
      warnings: plan.summary.warnings,
      skipped: plan.summary.skipped,
    },
    files: plan.files.map((file) => ({
      path: file.path,
      fixes: file.fixes,
      ...(file.applicableFixes === undefined
        ? {}
        : { applicableFixes: file.applicableFixes }),
      ...(file.skippedFixes === undefined
        ? {}
        : { skippedFixes: file.skippedFixes }),
      ...(file.status === undefined ? {} : { status: file.status }),
      ...(file.reasons === undefined ? {} : { reasons: [...file.reasons] }),
      hasUnstagedChanges: file.hasUnstagedChanges,
    })),
    items: plan.items.map((item) => ({
      checkId: item.checkId,
      file: item.file,
      findingIds: [...item.findingIds],
      scope: item.scope,
      ...(item.fixes === undefined ? {} : { fixes: item.fixes }),
      blocking: item.blocking,
      warnings: item.warnings,
      ...(item.status === undefined ? {} : { status: item.status }),
      ...(item.reason === undefined ? {} : { reason: item.reason }),
    })),
  };
}

export function renderFixPlanJson(plan: FixPlan): string {
  return `${JSON.stringify(projectPublicFixPlan(plan), null, 2)}\n`;
}
