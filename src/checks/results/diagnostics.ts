import { defined } from "../../shared/defined.js";
import {
  CHECK_DEFINITIONS,
  checkDefinition,
} from "../../core/catalog/check-definitions.js";
import {
  type AnalyzerDiagnostic,
  ANALYZER_OPERATIONS,
  ANALYZER_FAILURE_CATEGORIES,
  type AnalyzerOperation,
  type AnalyzerFailureCategory,
} from "../../core/findings/analyzer-diagnostic.js";
import type { CheckId } from "../../core/catalog/check-ids.js";
import { managedCheckMetadata } from "../contract/metadata.js";
import { readInstalledPackageVersion } from "../contract/engine-identity.js";
import { sanitizeEslintFailure } from "../eslint/failure.js";

const SIGNALS = new Set([
  "SIGTERM",
  "SIGKILL",
  "SIGINT",
  "SIGABRT",
  "SIGSEGV",
  "SIGBUS",
  "SIGILL",
  "SIGFPE",
  "SIGHUP",
  "SIGBREAK",
]);

const VERSION = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?(?:\+[a-zA-Z0-9.-]+)?$/u;

/** Copy only known fields and values; never accept raw exception/stdio prose. */
export function sanitizeAnalyzerDiagnostic(
  value: AnalyzerDiagnostic,
): AnalyzerDiagnostic {
  if (
    !value ||
    !managedCheckMetadata(value.checkId) ||
    !ANALYZER_OPERATIONS.includes(value.operation) ||
    !ANALYZER_FAILURE_CATEGORIES.includes(value.category) ||
    value.engine?.name !== checkDefinition(value.checkId)?.engine ||
    (value.engine.version !== undefined &&
      (!VERSION.test(value.engine.version) ||
        value.engine.version.length > 100)) ||
    (value.snapshot !== undefined &&
      value.snapshot !== "baseline" &&
      value.snapshot !== "target") ||
    (value.exitCode !== undefined &&
      (!Number.isSafeInteger(value.exitCode) ||
        value.exitCode < 0 ||
        value.exitCode > 0xffffffff)) ||
    (value.signal !== undefined && !SIGNALS.has(value.signal)) ||
    (value.failure !== undefined &&
      checkDefinition(value.checkId)?.projectEngine !== "eslint")
  )
    throw new TypeError("Invalid analyzer diagnostic");
  return Object.freeze({
    checkId: value.checkId,
    operation: value.operation,
    category: value.category,
    engine: Object.freeze({
      name: value.engine.name,
      ...defined({ version: value.engine.version }),
    }),
    ...defined({
      snapshot: value.snapshot,
      exitCode: value.exitCode,
      signal: value.signal,
    }),
    ...(value.failure === undefined
      ? {}
      : { failure: sanitizeEslintFailure(value.failure) }),
  });
}

export function analyzerDiagnostic({
  checkId,
  operation,
  category,
  exitCode,
  signal,
}: {
  readonly checkId: CheckId;
  readonly operation: AnalyzerOperation;
  readonly category: AnalyzerFailureCategory;
  readonly exitCode?: number | null | undefined;
  readonly signal?: string | null | undefined;
}): AnalyzerDiagnostic {
  const name = CHECK_DEFINITIONS[checkId].engine;
  const version =
    name === "osv" ? undefined : readInstalledPackageVersion(name);
  return sanitizeAnalyzerDiagnostic({
    checkId,
    operation,
    category,
    engine: {
      name,
      ...(version !== undefined &&
      version.length <= 100 &&
      VERSION.test(version)
        ? { version }
        : {}),
    },
    ...(exitCode == null ? {} : { exitCode }),
    ...(signal == null || !SIGNALS.has(signal) ? {} : { signal }),
  });
}

export class AnalyzerJobError extends Error {
  readonly diagnostic: AnalyzerDiagnostic;
  constructor(diagnostic: AnalyzerDiagnostic) {
    super("The managed analyzer job could not complete.");
    this.name = "AnalyzerJobError";
    this.diagnostic = sanitizeAnalyzerDiagnostic(diagnostic);
  }
}
