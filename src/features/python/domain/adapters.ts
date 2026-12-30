import type { CheckResult } from "../../../core/findings/types.js";
import type {
  AttributedCheckAdapter,
  CheckRunContext,
} from "../../../core/checks/contract/adapter.js";
import { pythonChangedPaths } from "./selection.js";

export const PYTHON_TARGET_ID = "Python (managed)";

export const PYTHON_CHECKS = [
  "lint",
  "structuralSecurity",
  "cyclomaticComplexity",
  "readabilityComplexity",
  "formatting",
] as const;

export type PythonCheckId = (typeof PYTHON_CHECKS)[number];

export function createPythonAdapters(
  run: (id: PythonCheckId, context: CheckRunContext) => Promise<CheckResult>,
): readonly AttributedCheckAdapter[] {
  return PYTHON_CHECKS.map((id) => ({
    id,
    language: "python",
    output: "attributed-result",
    async inspect(context) {
      if (pythonChangedPaths(context.changeSet, "target").length === 0)
        return { applies: false, reason: "No changed Python files" };
      return {
        applies: true,
        executionClass: "project-analysis",
        requiresBaseline: true,
        targets: [
          { id: PYTHON_TARGET_ID, kind: "repository", relativeRoot: "." },
        ],
      };
    },
    check: (context) => run(id, context),
  }));
}
