import { countLabel } from "../../../shared/count-label.js";
import { coverageEvidence } from "../../../core/findings/coverage-evidence.js";
import { inspectManagedCheck } from "../../../core/checks/applicability/inspect-check.js";
import type {
  CheckRunContext,
  AttributedCheckAdapter,
  CheckApplicability,
  InspectionContext,
} from "../../../core/checks/contract/adapter.js";
import type { CheckResult, Finding } from "../../../core/findings/types.js";
import { planPrettierFixes } from "./fix-provider.js";
import type { FormattingProvenance } from "../../../core/checks/contract/project-prettier.js";
import {
  candidateFiles,
  splitFilesByEngine,
  targetFiles,
} from "../data/target-files.js";
import { checkManagedFiles } from "./check-managed-files.js";
import { checkProjectFiles } from "./check-project-files.js";

function skipped(reason: string): CheckResult {
  return {
    checkId: "formatting",
    status: "skipped",
    durationMs: 0,
    findings: [],
    skipReason: reason,
  };
}

function formattingCoverageOf(
  checkedFiles: number,
  ignored: readonly { readonly reason: string }[],
) {
  return Object.freeze({
    checkedFiles,
    ignoredFiles: ignored.filter((entry) => entry.reason !== "unsupported")
      .length,
    unsupportedFiles: ignored.filter((entry) => entry.reason === "unsupported")
      .length,
  });
}

function mayUseProjectEngine(
  context: Pick<CheckRunContext, "config"> | InspectionContext,
): boolean {
  return (
    context.config.checks.formatting.engine === "project" ||
    context.config.overrides.some(
      (override) => override.checks.formatting?.engine === "project",
    )
  );
}

function allIgnored(count: number): CheckResult {
  return skipped(
    `All ${countLabel(count, "target file")} were ignored or unsupported under the project formatter`,
  );
}

// Managed and project engines both return formatted text to the same
// staged-diff attribution path.
export const prettierAdapter: AttributedCheckAdapter = {
  id: "formatting",
  output: "attributed-result",

  async planFixes(context, findings) {
    return planPrettierFixes(context, findings);
  },

  inspect: (context: InspectionContext): Promise<CheckApplicability> =>
    inspectManagedCheck("formatting", context),

  async check(context) {
    const mayUseProject = mayUseProjectEngine(context);

    const candidates = await candidateFiles(context, mayUseProject);
    if (!Array.isArray(candidates)) return candidates;

    const files = targetFiles(context, candidates);
    if (files.length === 0) {
      return skipped("No supported target files");
    }

    const findings: Finding[] = [];
    const { managedFiles, projectFiles } = splitFilesByEngine(context, files);

    const evidence =
      context.baseComparison === true ? new Set<string>() : undefined;
    const managedChecked = await checkManagedFiles(
      context,
      managedFiles,
      findings,
      evidence,
    );
    if (typeof managedChecked !== "number") return managedChecked;

    const provenance: FormattingProvenance[] = [];
    const ignored: { file: string; reason: string }[] = [];
    const checked = new Set<string>();
    if (projectFiles.length > 0) {
      const incomplete = await checkProjectFiles(context, projectFiles, {
        findings,
        provenance,
        ignored,
        checked,
      });
      if (incomplete !== undefined) return incomplete;
    }

    const formattingCoverage = formattingCoverageOf(
      managedChecked + checked.size,
      ignored,
    );
    // An all-ignored run must not be presented as having checked those files.
    if (managedFiles.length === 0 && checked.size === 0 && ignored.length > 0)
      return { ...allIgnored(ignored.length), formattingCoverage };

    return {
      checkId: "formatting",
      status: "completed",
      durationMs: 0,
      findings,
      ...(evidence === undefined
        ? {}
        : {
            coverageEvidence: coverageEvidence("selected", [
              ...evidence,
              ...checked,
            ]),
          }),
      ...(mayUseProject ? { formattingCoverage } : {}),
      ...(provenance.length > 0
        ? { formattingProvenance: Object.freeze(provenance) }
        : {}),
    };
  },
};
