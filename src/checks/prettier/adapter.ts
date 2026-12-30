import { coverageEvidence } from "../../findings/coverage-evidence.js";
import { inspectManagedCheck } from "../contract/applicability.js";
import type {
  CheckRunContext,
  LegacyCheckResultAdapter,
  CheckApplicability,
  InspectionContext,
} from "../contract/adapter.js";
import type { CheckResult, Finding } from "../../findings/types.js";
import { planPrettierFixes } from "./fix-provider.js";
import type { FormattingProvenance } from "./project-types.js";
import {
  candidateFiles,
  splitFilesByEngine,
  targetFiles,
} from "./target-files.js";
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

// Legacy CheckResult compatibility bridge: managed and project engines both
// return formatted text to the same staged-diff attribution path.
export const prettierAdapter: LegacyCheckResultAdapter = {
  id: "formatting",
  output: "legacy-check-result",

  async planFixes(context, findings) {
    return planPrettierFixes(context, findings);
  },

  inspect: (context: InspectionContext): Promise<CheckApplicability> =>
    inspectManagedCheck("formatting", context),

  async runLegacy(context) {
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
    if (
      projectFiles.length > 0 &&
      managedFiles.length === 0 &&
      checked.size === 0 &&
      ignored.length > 0
    ) {
      return {
        ...skipped(
          `All ${ignored.length} target file${
            ignored.length === 1 ? "" : "s"
          } were ignored or unsupported under the project formatter`,
        ),
        formattingCoverage,
      };
    }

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
