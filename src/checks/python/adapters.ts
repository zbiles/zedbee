import type { CheckResult } from "../../findings/types.js";
import type {
  CheckRunContext,
  PythonCheckAdapter,
} from "../contract/adapter.js";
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
): readonly PythonCheckAdapter[] {
  return PYTHON_CHECKS.map((id) => ({
    id,
    output: "python",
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
    runPython: (context) => run(id, context),
  }));
}
