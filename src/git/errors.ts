export type GitErrorCode =
  | "GIT_ABORTED"
  | "GIT_COMMAND_FAILED"
  | "GIT_HARD_TIMEOUT"
  | "GIT_OUTPUT_LIMIT_EXCEEDED";

export class GitCommandError extends Error {
  readonly code: GitErrorCode;
  readonly exitCode: number | undefined;

  constructor(code: GitErrorCode, message: string, exitCode?: number) {
    super(message);
    this.name = "GitCommandError";
    this.code = code;
    this.exitCode = exitCode;
  }
}

export function assertNotAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true)
    throw new GitCommandError("GIT_ABORTED", "Git command was aborted.");
}

export function assertSuccessfulExit(exitCode: number): void {
  if (exitCode !== 0)
    throw new GitCommandError(
      "GIT_COMMAND_FAILED",
      `Git command failed with exit code ${exitCode}.`,
      exitCode,
    );
}

export const INVALID_BATCH_RESPONSE =
  "Git returned an invalid batch object response.";
