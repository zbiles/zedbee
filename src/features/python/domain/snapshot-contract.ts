export type PythonCheck =
  "lint" | "security" | "complexity" | "readability" | "formatting";

interface PythonFilePolicy {
  readonly checks?: readonly PythonCheck[];
  readonly lintRules?: readonly string[];
  readonly securityRules?: readonly string[];
  readonly complexityThreshold?: number;
  readonly readabilityThreshold?: number;
}

export interface PythonSnapshotFile {
  readonly path: string;
  readonly text: string;
  readonly policy?: PythonFilePolicy;
}

export interface PythonSnapshotOptions {
  readonly executable: string;
  readonly parserPath?: string;
  readonly files: readonly PythonSnapshotFile[];
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface PythonDiagnostic {
  readonly check: Exclude<PythonCheck, "formatting">;
  readonly ruleId: string;
  readonly message: string;
  readonly line: number;
  readonly endLine: number;
  readonly column: number;
  readonly endColumn: number;
  readonly metric?: number;
  readonly entity?: {
    readonly name: string;
    readonly identity: string;
    readonly startLine: number;
    readonly endLine: number;
  };
}

export interface PythonFileResult {
  readonly path: string;
  readonly diagnostics: PythonDiagnostic[];
  /** Where Ruff stopped. Its other diagnostics of the file are partial. */
  invalidSyntaxLine?: number;
  formattedText?: string;
  incompleteChecks?: PythonCheck[];
}

export interface PythonSnapshotResult {
  readonly files: PythonFileResult[];
}

const defaultChecks: readonly PythonCheck[] = [
  "lint",
  "security",
  "complexity",
  "readability",
  "formatting",
];

export function selectedChecks(
  file: PythonSnapshotFile,
): readonly PythonCheck[] {
  return file.policy?.checks ?? defaultChecks;
}

/** Checks scored from the parsed syntax tree rather than read from Ruff alone. */
export function isSyntaxCheck(check: PythonCheck): boolean {
  return check === "readability" || check === "complexity";
}
