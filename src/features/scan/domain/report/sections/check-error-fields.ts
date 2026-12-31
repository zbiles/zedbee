import { defined } from "../../../../../shared/defined.js";
import type { CheckError } from "../../../../../core/findings/types.js";

export function checkErrorDetailFields(
  error: CheckError,
): Record<string, unknown> {
  return {
    ...defined({ path: error.path, parseFailures: error.parseFailures }),
    ...(error.paths === undefined ? {} : { paths: [...error.paths] }),
    ...defined({
      snapshot: error.snapshot,
      comparisonParent: error.comparisonParent,
    }),
    ...(error.projectPaths === undefined
      ? {}
      : { projectPaths: [...error.projectPaths] }),
    ...defined({
      temporaryPath: error.temporaryPath,
      remediation: error.remediation,
    }),
  };
}
