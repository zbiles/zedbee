import { normalizeRepositoryPath } from "../../../shared/repository-path.js";
import { sep } from "node:path";
import { incompletePythonAnalysis } from "../contract/analysis-error.js";
import {
  isSyntaxCheck,
  selectedChecks,
  type PythonCheck,
  type PythonDiagnostic,
  type PythonFileResult,
  type PythonSnapshotFile,
} from "./snapshot-contract.js";

const messages: Record<string, string> = {
  F401: "An imported name is unused.",
  F821: "A name is undefined.",
  F841: "A local variable is assigned but never used.",
  E402: "An import appears after other statements.",
  E722: "A bare except catches all exceptions.",
  E999: "Python syntax is invalid.",
  "invalid-syntax": "Python syntax is invalid.",
  S102: "Dynamic execution can run untrusted code.",
  S307: "Dynamic evaluation can run untrusted code.",
  S501: "TLS certificate verification is disabled.",
  S506: "Unsafe YAML loading can execute code.",
};

interface RuffDiagnostic {
  readonly filename: string;
  readonly code: string;
  readonly message?: unknown;
  readonly location: { readonly row: number; readonly column: number };
  readonly end_location: { readonly row: number; readonly column: number };
}

function parseDiagnostic(item: unknown): RuffDiagnostic {
  if (!item || typeof item !== "object") throw incompletePythonAnalysis();
  const d = item as {
    filename?: unknown;
    code?: unknown;
    location?: { row?: unknown; column?: unknown };
    end_location?: { row?: unknown; column?: unknown };
  };
  if (
    typeof d.filename !== "string" ||
    typeof d.code !== "string" ||
    !(/^[A-Z][A-Z0-9]*$/u.test(d.code) || d.code === "invalid-syntax") ||
    typeof d.location?.row !== "number" ||
    typeof d.location.column !== "number" ||
    typeof d.end_location?.row !== "number" ||
    typeof d.end_location.column !== "number"
  )
    throw incompletePythonAnalysis();
  return item as RuffDiagnostic;
}

function parseReport(output: string): unknown[] {
  let data: unknown;
  try {
    data = JSON.parse(output);
  } catch {
    throw incompletePythonAnalysis();
  }
  if (!Array.isArray(data)) throw incompletePythonAnalysis();
  return data;
}

function repositoryPath(filename: string, root: string): string {
  const relative = filename.startsWith(root + sep)
    ? filename.slice(root.length + 1)
    : filename;
  return normalizeRepositoryPath(relative);
}

function markIncomplete(
  result: PythonFileResult,
  checks: readonly PythonCheck[],
): void {
  result.incompleteChecks = [
    ...new Set([...(result.incompleteChecks ?? []), ...checks]),
  ];
}

/** Attach Ruff's cyclomatic value to the innermost function defined there. */
function recordComplexity(d: RuffDiagnostic, result: PythonFileResult): void {
  if (typeof d.message !== "string") throw incompletePythonAnalysis();
  const match = /\((\d+) > \d+\)$/u.exec(d.message);
  if (!match) throw incompletePythonAnalysis();
  const candidates = result.diagnostics.filter(
    (x) =>
      x.check === "complexity" &&
      x.entity &&
      x.line === d.location.row &&
      x.column === d.location.column,
  );
  candidates.sort((a, b) => b.entity!.startLine - a.entity!.startLine);
  const target = candidates[0];
  if (!target) {
    markIncomplete(result, ["complexity"]);
    return;
  }
  (target as { metric: number }).metric = Number(match[1]);
}

function ruleDiagnostic(
  d: RuffDiagnostic,
  check: "security" | "lint",
): PythonDiagnostic {
  return {
    check,
    ruleId: d.code,
    message:
      messages[d.code] ??
      (check === "security"
        ? "Python structural security rule reported a finding."
        : "Python lint rule reported a finding."),
    line: d.location.row,
    endLine: d.end_location.row,
    column: d.location.column,
    endColumn: d.end_location.column,
  };
}

/** Validate one Ruff report and record its diagnostics on their files. */
export function recordRuffReport(
  output: string,
  root: string,
  files: readonly PythonSnapshotFile[],
  results: ReadonlyMap<string, PythonFileResult>,
): void {
  const batch = new Map(files.map((file) => [file.path, file]));
  for (const item of parseReport(output)) {
    const d = parseDiagnostic(item);
    const path = repositoryPath(d.filename, root);
    const result = results.get(path);
    const file = batch.get(path);
    if (!result || !file) throw incompletePythonAnalysis();
    const checks = selectedChecks(file);
    if (d.code === "invalid-syntax") {
      result.invalidSyntaxLine ??= d.location.row;
      markIncomplete(
        result,
        checks.filter((check) => check === "security" || isSyntaxCheck(check)),
      );
    }
    if (d.code === "C901") {
      if (checks.includes("complexity")) recordComplexity(d, result);
      continue;
    }
    const check = d.code.startsWith("S") ? "security" : "lint";
    if (checks.includes(check))
      result.diagnostics.push(ruleDiagnostic(d, check));
  }
}
