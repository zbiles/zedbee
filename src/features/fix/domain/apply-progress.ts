import { sanitizeAnalyzerDiagnostic } from "../../../core/checks/failures/analyzer-diagnostics.js";
import type { AnalyzerDiagnostic } from "../../../core/findings/analyzer-diagnostic.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import { freezeResult } from "../../../shared/freeze-result.js";
import type { FileCandidates } from "./file-candidates.js";
import type {
  FixIssue,
  FixResult,
  PreparedFixPlan,
} from "../contract/types.js";

export function fixIssue(
  { file, checkIds }: Pick<FileCandidates, "file" | "checkIds">,
  problem: {
    readonly kind: FixIssue["kind"];
    readonly message: string;
    readonly remediation: string;
    readonly diagnostic?: AnalyzerDiagnostic | undefined;
  },
): FixIssue {
  return Object.freeze({
    kind: problem.kind,
    ...(problem.diagnostic === undefined
      ? {}
      : { diagnostic: sanitizeAnalyzerDiagnostic(problem.diagnostic) }),
    file,
    checkIds: Object.freeze([...new Set(checkIds)].sort(compareCodeUnits)),
    message: problem.message,
    remediation: problem.remediation,
  });
}

/** What an apply has done so far, readable at any point of an interruption. */
export class ApplyFixProgress {
  readonly issues: FixIssue[] = [];
  private readonly changedFiles: string[] = [];
  private readonly unchangedFiles: string[] = [];
  private appliedFixes = 0;

  get changedAnyFile(): boolean {
    return this.changedFiles.length > 0;
  }

  recordChanged(file: string, fixes: number): void {
    this.changedFiles.push(file);
    this.appliedFixes += fixes;
  }

  leaveUnchanged(file: string, issue?: FixIssue): void {
    this.unchangedFiles.push(file);
    if (issue !== undefined) this.issues.push(issue);
  }

  recordSkippedPlan({ publicPlan }: PreparedFixPlan): void {
    for (const item of publicPlan.items) {
      if (item.status !== "skipped") continue;
      this.issues.push(
        fixIssue(
          { file: item.file, checkIds: [item.checkId] },
          {
            kind: "conflict",
            message: item.reason ?? "Zedbee skipped a managed exact fix.",
            remediation:
              "Stage or undo the unstaged changes in this file, then run zedbee fix again.",
          },
        ),
      );
    }
    for (const file of publicPlan.files) {
      if (file.status === "skipped") {
        this.unchangedFiles.push(file.path);
      }
    }
  }

  result(interrupted = false): FixResult {
    return freezeResult({
      exitCode:
        this.issues.length === 0 && !interrupted ? (0 as const) : (1 as const),
      appliedFixes: this.appliedFixes,
      changedFiles: [...this.changedFiles].sort(compareCodeUnits),
      unchangedFiles: [...this.unchangedFiles].sort(compareCodeUnits),
      issues: [...this.issues].sort(
        (left, right) =>
          compareCodeUnits(left.file, right.file) ||
          compareCodeUnits(left.kind, right.kind),
      ),
    });
  }
}
