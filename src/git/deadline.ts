import { GitCommandError } from "./errors.js";
import type { ScanResourcePolicy } from "./resource-policy.js";

export interface GitDeadlineOptions {
  readonly resourcePolicy?: ScanResourcePolicy;
  readonly onSoftTimeout?: () => void;
}

export type GitDeadline = ReturnType<typeof gitDeadline>;

/** The soft and hard timeouts of one Git command, joined with its caller's signal. */
export function gitDeadline(options: GitDeadlineOptions, parent?: AbortSignal) {
  const controller = new AbortController();
  const signal = parent
    ? AbortSignal.any([parent, controller.signal])
    : controller.signal;
  const policy = options.resourcePolicy;
  const soft =
    policy?.gitSoftTimeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          try {
            options.onSoftTimeout?.();
          } catch {
            // Display observers cannot interrupt a running Git command.
          }
        }, policy.gitSoftTimeoutMs);
  const hard =
    policy?.gitHardTimeoutMs === undefined
      ? undefined
      : setTimeout(() => controller.abort(), policy.gitHardTimeoutMs);
  return {
    signal,
    check(outputExceeded = false, canceled = false) {
      if (controller.signal.aborted)
        throw new GitCommandError(
          "GIT_HARD_TIMEOUT",
          "Git command exceeded its configured hard timeout.",
        );
      if (outputExceeded)
        throw new GitCommandError(
          "GIT_OUTPUT_LIMIT_EXCEEDED",
          "Git command exceeded its configured output limit.",
        );
      if (parent?.aborted || canceled)
        throw new GitCommandError("GIT_ABORTED", "Git command was aborted.");
    },
    close() {
      clearTimeout(soft);
      clearTimeout(hard);
    },
  };
}
