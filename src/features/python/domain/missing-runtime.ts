import type { FilePolicyResolver } from "../../../core/configuration/file-policy.js";
import { countNoun } from "../../../shared/count-label.js";
import { PYTHON_CHECKS } from "./adapters.js";
import { pythonAnalyzes } from "./selection.js";

/** Changed Python files that an enabled check would cover with the runtime. */
export function countUncheckedPythonFiles(
  paths: readonly string[],
  policyForFile: FilePolicyResolver,
): number {
  return new Set(
    paths.filter((path) =>
      PYTHON_CHECKS.some((checkId) =>
        pythonAnalyzes(checkId, path, policyForFile),
      ),
    ),
  ).size;
}

export function missingRuntimeNotice(
  fileCount: number,
  installCommand = "npx --no-install zedbee python install",
): string {
  return `Python checks skipped for ${fileCount} changed Python ${countNoun(fileCount, "file")} (runtime not installed). From the repo root: ${installCommand}`;
}
