import { opaqueTemporaryReportPath } from "../../reports/report-path.js";
import {
  cleanupFailureDetails,
  renderFixJson,
} from "../../fixes/presentation.js";
import { FixApplyCleanupError } from "../../fixes/apply-errors.js";
import { FixApplyInterruptedError } from "../../fixes/apply-errors.js";
import { AnalysisSessionCleanupError } from "../../checks/runner/cleanup-failure.js";
import { type FixRun, summarize } from "./run.js";
import { formatFor, resultText } from "./output.js";
import { SNAPSHOT_CLEANUP_WARNING } from "../../reports/command-diagnostics.js";
import { LIMITS } from "../../shared/settings/limits.js";

function cleanupDiagnosis(
  error: unknown,
): AnalysisSessionCleanupError | undefined {
  if (error instanceof AnalysisSessionCleanupError) return error;
  if (!(error instanceof Error)) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(error, "cleanupFailure");
  return descriptor !== undefined &&
    "value" in descriptor &&
    descriptor.value instanceof AnalysisSessionCleanupError
    ? descriptor.value
    : undefined;
}

/** Reports a failure, first showing any fixes that were already written. */
export function reportFixFailure(run: FixRun, error: unknown): void {
  const { options, io, applying, appliedResult, diagnosticEntries } = run;
  const cleanup = cleanupDiagnosis(error);
  run.cleanupFailed = cleanup !== undefined;
  const details =
    cleanup === undefined ? undefined : cleanupFailureDetails(cleanup);
  const retainedResult =
    cleanup instanceof FixApplyCleanupError
      ? cleanup.result
      : error instanceof FixApplyInterruptedError
        ? error.result
        : appliedResult;
  if (
    applying !== undefined &&
    (cleanup !== undefined || error instanceof FixApplyInterruptedError) &&
    retainedResult !== undefined
  ) {
    summarize(run, {
      applied_count: Math.min(
        LIMITS.telemetry.count,
        retainedResult.appliedFixes,
      ),
    });
    if (appliedResult === undefined)
      diagnosticEntries.push(...retainedResult.issues);
    if (formatFor(options) === "json") {
      io.writeStdout(
        renderFixJson(applying.publicPlan, 2, {
          result: retainedResult,
          cleanupFailure: details,
          interrupted: options.signal?.aborted === true,
        }),
      );
    } else {
      io.writeStdout(resultText(run, applying.publicPlan, retainedResult));
    }
  }
  if (run.cleanupFailed) {
    io.writeStderr(SNAPSHOT_CLEANUP_WARNING);
    if (details?.path !== undefined)
      io.writeStderr(`Path: ${opaqueTemporaryReportPath(details.path)}\n`);
    if (details !== undefined)
      io.writeStderr(`Remediation: ${details.remediation}\n`);
  }
  if (options.signal?.aborted === true) {
    io.writeStderr("Zedbee fix was interrupted.\n");
  } else {
    io.writeStderr("Zedbee could not complete the managed fix.\n");
  }
}
