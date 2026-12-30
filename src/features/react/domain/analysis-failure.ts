import { defined } from "../../../shared/defined.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";

export type ReactCheckId = "reactCorrectness" | "reactAccessibility";

export const REACT_CHECK_LABEL: Readonly<Record<ReactCheckId, string>> = {
  reactCorrectness: "React correctness",
  reactAccessibility: "React accessibility",
};

function reactAnalysisFailure(
  id: ReactCheckId,
  path?: string,
): CheckIncompleteError {
  const correctness = id === "reactCorrectness";
  return new CheckIncompleteError({
    code: correctness
      ? "REACT_CORRECTNESS_ANALYSIS_FAILED"
      : "REACT_ACCESSIBILITY_ANALYSIS_FAILED",
    message: `${REACT_CHECK_LABEL[id]} analysis could not analyze every requested source file.`,
    remediation:
      "Verify that the source file uses supported JavaScript or TypeScript syntax, then retry. If it does, report a Zedbee React analyzer compatibility issue.",
    ...defined({ path }),
  });
}

export function groupAnalysisFailure(
  error: unknown,
  signal: AbortSignal,
  id: ReactCheckId,
  files: readonly string[],
): Error {
  signal.throwIfAborted();
  if (error instanceof CheckIncompleteError) return error;
  return reactAnalysisFailure(id, files.length === 1 ? files[0] : undefined);
}
