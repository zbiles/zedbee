import type { ScanFailureInput } from "../../../core/git/snapshot/cleanup-failure.js";

/** The staged code could not be analyzed. Each reason is safe to show. */
export class FixPlanFailedError extends Error {
  constructor(
    readonly reasons: readonly ScanFailureInput[],
    cause?: unknown,
  ) {
    super("Zedbee could not build a fix plan.", { cause });
    this.name = "FixPlanFailedError";
  }
}
