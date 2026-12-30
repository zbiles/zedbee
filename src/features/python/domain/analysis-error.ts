import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";

export function incompletePythonAnalysis(): CheckIncompleteError {
  return new CheckIncompleteError({
    code: "PYTHON_ANALYSIS_INCOMPLETE",
    message: "Python analysis could not be completed.",
    remediation:
      "Run zedbee python install to repair the Python runtime, then scan again.",
  });
}
