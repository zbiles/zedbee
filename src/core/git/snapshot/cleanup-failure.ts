/** Keeps safe diagnoses together without losing the original internal cause. */
export class AnalysisSessionCleanupError extends Error {
  readonly temporaryPath?: string;
  readonly primaryFailure?: ScanFailureInput;

  constructor(
    temporaryPath?: string,
    primary?: { cause: unknown; primaryFailure: ScanFailureInput },
  ) {
    super(
      SNAPSHOT_CLEANUP_MESSAGE,
      primary === undefined ? undefined : { cause: primary.cause },
    );
    this.name = "AnalysisSessionCleanupError";
    if (temporaryPath !== undefined) this.temporaryPath = temporaryPath;
    if (primary !== undefined) this.primaryFailure = primary.primaryFailure;
  }
}

/** Cancellation keeps its identity when possible, with a non-enumerable safe cleanup diagnosis. */
export function retainCleanupFailure(
  error: unknown,
  cleanup: AnalysisSessionCleanupError,
): unknown {
  if (error instanceof Error && Object.isExtensible(error)) {
    try {
      Object.defineProperty(error, "cleanupFailure", {
        value: cleanup,
        configurable: true,
      });
      return error;
    } catch {
      // Frozen or custom error objects still retain their identity as the cause.
    }
  }
  return cleanup;
}

/** Inspect only the explicit cleanup attachment, never exception causes or messages. */
export function hasAnalysisCleanupFailure(error: unknown): boolean {
  if (error instanceof AnalysisSessionCleanupError) return true;
  if (!(error instanceof Error)) return false;
  const descriptor = Object.getOwnPropertyDescriptor(error, "cleanupFailure");
  return (
    descriptor !== undefined &&
    "value" in descriptor &&
    descriptor.value instanceof AnalysisSessionCleanupError
  );
}
export const SNAPSHOT_CLEANUP_MESSAGE =
  "Zedbee could not remove its temporary snapshot.";

export interface ScanFailureInput {
  readonly code: string;
  readonly message: string;
  readonly path?: string;
  readonly remediation: string;
}
