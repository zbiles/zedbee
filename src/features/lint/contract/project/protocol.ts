import { LIMITS } from "../../../../shared/settings/limits.js";
import { SUPPORTED_PROJECT_ESLINT_VERSION } from "../../../../core/catalog/supported-eslint-version.js";
import { posix } from "node:path";
import {
  ProjectEslintFailureError,
  type ProjectEslintDiagnostic,
  type ProjectEslintResult,
} from "./types.js";
import { MANAGED_SOURCE_PATH } from "../../../../core/project/source-paths.js";
import { isRecord } from "../../../../shared/is-record.js";
export function projectEslintMessageText(
  message: string,
  fullMessages: boolean,
): string {
  return fullMessages
    ? message.replace(/[\x00-\x1f\x7f-\x9f]/gu, " ")
    : "The project's ESLint reported a diagnostic.";
}
export function validProjectEslintPath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= LIMITS.results.pathCodePoints &&
    !/[\\\x00-\x1f\x7f]/u.test(value) &&
    !value.startsWith("/") &&
    !/^[A-Za-z]:/u.test(value) &&
    value !== "." &&
    value !== ".." &&
    !value.split("/").includes("..") &&
    posix.normalize(value) === value &&
    MANAGED_SOURCE_PATH.test(value) &&
    !value.split("/").includes("node_modules")
  );
}
const DIAGNOSTIC_POSITION_KEYS = [
  "line",
  "column",
  "endLine",
  "endColumn",
] as const;
const DIAGNOSTIC_OPTIONAL_KEYS = [
  ...DIAGNOSTIC_POSITION_KEYS,
  "fatal",
  "comparisonIdentity",
  "amount",
] as const;

function protocolInvalid(): ProjectEslintFailureError {
  return new ProjectEslintFailureError("PROJECT_ESLINT_PROTOCOL_INVALID");
}

/** Every requested file must be reported exactly once, as checked or ignored. */
function assertCoverage(
  checkedFiles: readonly unknown[],
  ignoredFiles: readonly unknown[],
  requestedFiles: readonly string[],
): void {
  const requested = new Set(requestedFiles),
    covered = new Set<string>();
  for (const file of [...checkedFiles, ...ignoredFiles]) {
    if (
      !validProjectEslintPath(file) ||
      !requested.has(file) ||
      covered.has(file)
    )
      throw protocolInvalid();
    covered.add(file);
  }
  if (covered.size !== requested.size) throw protocolInvalid();
}

function isValidRuleId(value: unknown): boolean {
  return (
    value === null ||
    (typeof value === "string" && /^[a-zA-Z0-9_@./-]{1,256}$/u.test(value))
  );
}

function hasValidPositions(raw: Record<string, unknown>): boolean {
  return DIAGNOSTIC_POSITION_KEYS.every((key) => {
    const value = raw[key];
    return (
      value === undefined ||
      (typeof value === "number" && Number.isSafeInteger(value) && value >= 1)
    );
  });
}

function isValidDiagnostic(
  raw: unknown,
  checked: ReadonlySet<unknown>,
): raw is Record<string, unknown> {
  if (!isRecord(raw)) return false;
  return (
    typeof raw.file === "string" &&
    checked.has(raw.file) &&
    (raw.severity === 1 || raw.severity === 2) &&
    typeof raw.message === "string" &&
    raw.message.length <= 64_000 &&
    isValidRuleId(raw.ruleId) &&
    hasValidPositions(raw) &&
    (raw.fatal === undefined || typeof raw.fatal === "boolean") &&
    (raw.amount === undefined ||
      (Number.isSafeInteger(raw.amount) && (raw.amount as number) >= 0)) &&
    (raw.comparisonIdentity === undefined ||
      (typeof raw.comparisonIdentity === "string" &&
        /^[a-f0-9]{64}$/u.test(raw.comparisonIdentity)))
  );
}

// Copy only protocol-owned fields; project code cannot attach arbitrary payloads.
function protocolDiagnostic(
  raw: Record<string, unknown>,
): ProjectEslintDiagnostic {
  return {
    file: raw.file as string,
    ruleId: raw.ruleId as string | null,
    severity: raw.severity as 1 | 2,
    message: raw.message as string,
    ...Object.fromEntries(
      DIAGNOSTIC_OPTIONAL_KEYS.filter((key) => raw[key] !== undefined).map(
        (key) => [key, raw[key]],
      ),
    ),
  };
}

export function parseProjectEslintResult(
  value: unknown,
  requestedFiles: readonly string[],
): ProjectEslintResult {
  if (
    !isRecord(value) ||
    value.version !== SUPPORTED_PROJECT_ESLINT_VERSION ||
    !Array.isArray(value.diagnostics) ||
    !Array.isArray(value.checkedFiles) ||
    !Array.isArray(value.ignoredFiles)
  )
    throw protocolInvalid();
  const diagnostics: unknown[] = value.diagnostics;
  const checkedFiles: unknown[] = value.checkedFiles;
  const ignoredFiles: unknown[] = value.ignoredFiles;
  assertCoverage(checkedFiles, ignoredFiles, requestedFiles);
  if (diagnostics.length > LIMITS.projectEslint.diagnostics)
    throw new ProjectEslintFailureError("PROJECT_ESLINT_OUTPUT_LIMIT");
  const checked = new Set<unknown>(checkedFiles);
  return {
    version: SUPPORTED_PROJECT_ESLINT_VERSION,
    messages: "redacted",
    checkedFiles: checkedFiles as string[],
    ignoredFiles: ignoredFiles as string[],
    diagnostics: diagnostics.map((raw) => {
      if (!isValidDiagnostic(raw, checked)) throw protocolInvalid();
      return protocolDiagnostic(raw);
    }),
  };
}
