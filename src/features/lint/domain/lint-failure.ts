import { defined } from "../../../shared/defined.js";
import type { SnapshotSide } from "../../../core/configuration/file-policy.js";
import type {
  AnalyzerOperation,
  EslintFailureDetails,
} from "../../../core/findings/analyzer-diagnostic.js";
import { MANAGED_TYPESCRIPT_PATH } from "../../../core/project/source-paths.js";
import { analyzerDiagnostic } from "../../../core/checks/failures/analyzer-diagnostics.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import {
  ManagedEslintFailure,
  eslintFailureDetails,
} from "../../../core/checks/failures/eslint-failure.js";

/** Where a lint batch failure is reported; shared by collect and planFixes. */
export interface LintBatchScope {
  readonly side: SnapshotSide;
  readonly ref: string | null | undefined;
  readonly projectPaths: readonly string[] | undefined;
  readonly operation: AnalyzerOperation;
}

export function snapshotLabel(side: SnapshotSide, ref?: string | null): string {
  const label = side === "baseline" ? "baseline snapshot" : "target snapshot";
  // Only trusted, resolved Git identities are useful here. Never echo arbitrary
  // CLI references or exception prose into a diagnostic.
  return typeof ref === "string" && /^(?:HEAD|[a-f0-9]{40,64})$/iu.test(ref)
    ? `${label} (${ref})`
    : label;
}

function typedFailureExplanation(
  reason: "parser" | "execution" | "invalid-response",
  failedPath: string | undefined,
): string {
  if (reason === "parser")
    return "The TypeScript parser rejected a requested file without a source location.";
  if (reason === "invalid-response")
    return "ESLint returned incomplete or unexpected file coverage for the requested batch.";
  return failedPath === undefined
    ? "ESLint failed while analyzing the requested batch; the failing file is unknown."
    : "ESLint failed while analyzing the identified file; the remaining batch was not completed.";
}

function typedFailureDetails(
  failure: EslintFailureDetails | undefined,
): string {
  if (failure === undefined) return "";
  return [
    failure.type === undefined ? "" : ` Error type: ${failure.type}.`,
    failure.ruleId === undefined ? "" : ` Managed rule: ${failure.ruleId}.`,
    failure.reason === undefined
      ? ""
      : " Known engine error: Cannot read properties of undefined (reading 'some'). The promise rule received an unexpected TypeScript type shape.",
  ].join("");
}

export function typedFailure(options: {
  readonly side: SnapshotSide;
  readonly ref: string | null | undefined;
  readonly files: readonly string[];
  readonly projectPaths: readonly string[] | undefined;
  readonly reason: "parser" | "execution" | "invalid-response";
  readonly operation?: AnalyzerOperation;
  readonly error?: unknown;
}): CheckIncompleteError {
  const failure =
    options.reason !== "execution"
      ? undefined
      : options.error instanceof ManagedEslintFailure
        ? options.error.details
        : eslintFailureDetails(options.error);
  const failedPath =
    options.error instanceof ManagedEslintFailure &&
    options.files.includes(options.error.path)
      ? options.error.path
      : undefined;
  const files = failedPath === undefined ? options.files : [failedPath];
  const explanation = typedFailureExplanation(options.reason, failedPath);
  const details = typedFailureDetails(failure);
  return new CheckIncompleteError({
    code: "TYPED_LINT_ANALYSIS_FAILED",
    message: `Typed lint could not complete for the ${snapshotLabel(options.side, options.ref)}. ${explanation}${details}`,
    remediation: `${failure?.reason === undefined ? "" : "Reinstall an updated Zedbee package so its TypeScript analyzer dependencies are installed together, then retry. "}Project coverage was prepared before this failure. Use the requested paths, loaded projects, snapshot identity, and analyzer diagnostic to report a Zedbee typed-lint compatibility issue. For a commit comparison, inspect the configurations tracked in the baseline and target commits.`,
    paths: files,
    ...(files.length === 1 ? { path: files[0]! } : {}),
    ...defined({ projectPaths: options.projectPaths }),
    diagnostic: {
      ...analyzerDiagnostic({
        checkId: "lint",
        operation: options.operation ?? "collect",
        category:
          options.reason === "invalid-response"
            ? "invalid-response"
            : "execution",
      }),
      snapshot: options.side,
      ...defined({ failure }),
    },
  });
}

/** One failure shape for collect and planFixes; a typed batch names its files. */
export function lintBatchFailure(
  error: unknown,
  files: readonly string[],
  scope: LintBatchScope,
  outcome: {
    readonly reason: "execution" | "invalid-response";
    readonly untypedMessage: string;
  },
): Error {
  if (error instanceof CheckIncompleteError) return error;
  if (!files.some((path) => MANAGED_TYPESCRIPT_PATH.test(path)))
    return new Error(outcome.untypedMessage);
  return typedFailure({
    side: scope.side,
    ref: scope.ref,
    files,
    projectPaths: scope.projectPaths,
    reason: outcome.reason,
    error,
    operation: scope.operation,
  });
}
