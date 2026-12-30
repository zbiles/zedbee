import { defined } from "../../../shared/defined.js";
import { normalizeRepositoryRelativePath } from "../../../shared/repository-path.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import type { CheckError } from "../../findings/types.js";
import type { ValidatedSnapshotPath } from "../../git/snapshot/path.js";
import { isGitObjectId } from "../../git/comparison/base-ref.js";
import { displayLabel, displayProse } from "../../../shared/display-text.js";
import { sanitizeAnalyzerDiagnostic } from "../failures/analyzer-diagnostics.js";
import { sanitizeStructuralParseFailures } from "../failures/structural-parse-failures.js";

function normalizedPathList(paths: readonly string[]): readonly string[] {
  return Object.freeze(
    [...new Set(paths.map(normalizeRepositoryRelativePath))].sort(
      compareCodeUnits,
    ),
  );
}

export function sanitizeError(
  error: CheckError,
  temporaryPath: ValidatedSnapshotPath | undefined,
): CheckError {
  if (
    error.temporaryPath !== undefined &&
    (temporaryPath === undefined || error.temporaryPath !== temporaryPath)
  ) {
    throw new TypeError("Adapter returned an untrusted temporary path");
  }
  if (
    error.comparisonParent !== undefined &&
    (error.snapshot !== "last-commit" || !isGitObjectId(error.comparisonParent))
  ) {
    throw new TypeError("Invalid merge comparison parent");
  }
  return {
    ...defined({ comparisonParent: error.comparisonParent }),
    code: displayLabel(error.code, "error code"),
    ...(error.diagnostic === undefined
      ? {}
      : { diagnostic: sanitizeAnalyzerDiagnostic(error.diagnostic) }),
    message: displayProse(error.message, "error message", {
      allowEmpty: true,
    }),
    ...(error.path === undefined
      ? {}
      : { path: normalizeRepositoryRelativePath(error.path) }),
    ...(error.parseFailures === undefined
      ? {}
      : {
          parseFailures: sanitizeStructuralParseFailures(error.parseFailures),
        }),
    ...(error.paths === undefined
      ? {}
      : {
          paths: normalizedPathList(error.paths),
        }),
    ...(error.snapshot === undefined
      ? {}
      : error.snapshot === "last-commit" || error.snapshot === "staged"
        ? { snapshot: error.snapshot }
        : (() => {
            throw new TypeError("Adapter returned an invalid snapshot label");
          })()),
    ...(error.projectPaths === undefined
      ? {}
      : {
          projectPaths: normalizedPathList(error.projectPaths),
        }),
    ...defined({ temporaryPath }),
    ...(error.remediation === undefined
      ? {}
      : {
          remediation: displayProse(error.remediation, "error remediation", {
            allowEmpty: true,
          }),
        }),
  };
}
