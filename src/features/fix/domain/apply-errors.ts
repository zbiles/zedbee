import { AnalysisSessionCleanupError } from "../../../checks/runner/cleanup-failure.js";
import type { FixResult } from "../contract/types.js";

export class FixPlanStaleError extends Error {
  readonly kind = "stale";
}

export class FixPlanIgnoredError extends Error {
  readonly kind = "ignored";
}

/** Cancellation after publication must retain source-free write progress. */
export class FixApplyInterruptedError extends Error {
  constructor(readonly result: FixResult) {
    super("Zedbee fix was interrupted after a working file changed.");
    this.name = "FixApplyInterruptedError";
  }
}

/** Cleanup failure carries source-free apply progress to command callers. */
export class FixApplyCleanupError extends AnalysisSessionCleanupError {
  readonly result?: FixResult;

  constructor(temporaryPath?: string, result?: FixResult, primary?: unknown) {
    super(
      temporaryPath,
      primary === undefined
        ? undefined
        : {
            cause: primary,
            primaryFailure: {
              code: "FIX_APPLY_FAILED",
              message: "Zedbee could not complete the managed fix.",
              remediation:
                "Review any applied changes before building a fresh fix plan.",
            },
          },
    );
    this.name = "FixApplyCleanupError";
    if (result !== undefined) this.result = result;
  }
}
