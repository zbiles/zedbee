import type { GitClient } from "../../../core/git/client.js";
import {
  isGitObjectId,
  validateRequestedBase,
} from "../../../core/git/comparison/base-ref.js";

export interface BaseComparison {
  readonly requestedBase: string;
  readonly baselineCommit: string;
  readonly targetCommit: string;
}

export type BaseComparisonErrorCode =
  | "BASE_REF_INVALID"
  | "BASE_REF_UNAVAILABLE"
  | "TARGET_COMMIT_UNAVAILABLE"
  | "MERGE_BASE_UNAVAILABLE"
  | "REVISION_OUTPUT_INVALID";

export class BaseComparisonError extends Error {
  readonly code: BaseComparisonErrorCode;

  constructor(code: BaseComparisonErrorCode, message: string) {
    super(message);
    this.name = "BaseComparisonError";
    this.code = code;
  }
}

function fail(code: BaseComparisonErrorCode): never {
  const messages: Record<BaseComparisonErrorCode, string> = {
    BASE_REF_INVALID: "The requested base ref is invalid.",
    BASE_REF_UNAVAILABLE: "The requested base ref is unavailable.",
    TARGET_COMMIT_UNAVAILABLE: "The target commit is unavailable.",
    MERGE_BASE_UNAVAILABLE: "No merge base is available.",
    REVISION_OUTPUT_INVALID: "Git returned invalid revision output.",
  };
  throw new BaseComparisonError(code, messages[code]);
}

function revision(stdout: string): string {
  const value = stdout.endsWith("\n") ? stdout.slice(0, -1) : stdout;
  if (!isGitObjectId(value)) fail("REVISION_OUTPUT_INVALID");
  return value;
}

function runRevisionCommand(
  git: GitClient,
  args: readonly string[],
  signal: AbortSignal | undefined,
) {
  return git.run(
    args,
    signal === undefined ? { reject: false } : { reject: false, signal },
  );
}

export async function resolveBaseComparison(
  git: GitClient,
  requestedBase: string,
  signal?: AbortSignal,
): Promise<BaseComparison> {
  try {
    requestedBase = validateRequestedBase(requestedBase);
  } catch {
    fail("BASE_REF_INVALID");
  }

  const [baseOutput, targetOutput] = await Promise.allSettled([
    runRevisionCommand(
      git,
      [
        "rev-parse",
        "--verify",
        "--end-of-options",
        `${requestedBase}^{commit}`,
      ],
      signal,
    ),
    runRevisionCommand(git, ["rev-parse", "--verify", "HEAD^{commit}"], signal),
  ]);
  if (baseOutput.status === "rejected") throw baseOutput.reason;
  if (baseOutput.value.exitCode !== 0) fail("BASE_REF_UNAVAILABLE");
  const baseTip = revision(baseOutput.value.stdout);
  if (targetOutput.status === "rejected") throw targetOutput.reason;
  if (targetOutput.value.exitCode !== 0) fail("TARGET_COMMIT_UNAVAILABLE");
  const targetCommit = revision(targetOutput.value.stdout);

  // Branches merged into each other have several merge bases. Git names the
  // best one, which is also what `git diff base...HEAD` compares with.
  const mergeOutput = await runRevisionCommand(
    git,
    ["merge-base", baseTip, targetCommit],
    signal,
  );
  if (mergeOutput.exitCode !== 0 || mergeOutput.stdout.trim() === "")
    fail("MERGE_BASE_UNAVAILABLE");

  return {
    requestedBase,
    baselineCommit: revision(mergeOutput.stdout),
    targetCommit,
  };
}
