import { defined } from "../../../shared/defined.js";
import type { CheckExecutionResult } from "../../../core/checks/contract/adapter.js";
import { sanitizeAnalyzerDiagnostic } from "../../../core/checks/failures/analyzer-diagnostics.js";
import type { FixableCheckId } from "../../../core/catalog/fixable-checks.js";
import type { PolicyDecision } from "../../analysis/index.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import { freezeResult } from "../../../shared/freeze-result.js";
import type {
  FixPlan,
  FixPlanCheck,
  FixPlanCheckIssue,
  FixPlanFile,
  FixPlanItem,
  FixPlanSummary,
  WorkingFilePreview,
} from "../contract/types.js";

function totalFixes(items: readonly FixPlanItem[]): number {
  return items.reduce((total, item) => total + item.fixes, 0);
}

function planFile(
  path: string,
  hasUnstagedChanges: boolean,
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
    path,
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
    hasUnstagedChanges,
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
  return [...new Set([...workingFiles.keys(), ...itemsByFile.keys()])]
    .map((path) =>
      planFile(
        path,
        // A file without a preview is missing or unusable, unlike the staged one.
        workingFiles.get(path)?.hasUnstagedChanges ?? true,
        itemsByFile.get(path) ?? [],
      ),
    )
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
    ...defined({ path: issue.path, remediation: issue.remediation }),
  };
}

export function planChecks(
  selected: readonly FixableCheckId[],
  executions: readonly CheckExecutionResult[],
  items: readonly FixPlanItem[],
  hasStagedChanges: boolean,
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
      const fixes = totalFixes(
        items.filter(
          (item) => item.checkId === checkId && item.status !== "skipped",
        ),
      );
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
        reason: hasStagedChanges
          ? (reasons[0] ?? "No applicable target was found.")
          : "No changes are staged.",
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
    checks: plan.checks.map((check) => ({
      checkId: check.checkId,
      status: check.status,
      fixes: check.fixes,
      issues: check.issues.map(publicCheckIssue),
      ...defined({ reason: check.reason }),
    })),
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
      applicableFixes: file.applicableFixes,
      skippedFixes: file.skippedFixes,
      status: file.status,
      reasons: [...file.reasons],
      hasUnstagedChanges: file.hasUnstagedChanges,
    })),
    items: plan.items.map((item) => ({
      checkId: item.checkId,
      file: item.file,
      findingIds: [...item.findingIds],
      scope: item.scope,
      fixes: item.fixes,
      blocking: item.blocking,
      warnings: item.warnings,
      status: item.status,
      ...defined({ reason: item.reason }),
    })),
  };
}

export function renderFixPlanJson(plan: FixPlan): string {
  return `${JSON.stringify(projectPublicFixPlan(plan), null, 2)}\n`;
}
