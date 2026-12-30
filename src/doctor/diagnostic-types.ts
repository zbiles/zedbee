export interface Diagnostic {
  readonly id: string;
  readonly status: "pass" | "warning" | "fail";
  readonly message: string;
  readonly remediation?: string;
}

export interface DiagnosticContext {
  readonly cwd: string;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly configPath?: string;
  /** Explicit invocation-only consent for the project Prettier probe. */
  readonly projectPrettierTrust?: boolean;
  readonly projectEslintTrust?: boolean;
  readonly signal?: AbortSignal;
}
