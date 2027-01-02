import { HOUR, MINUTE, SECOND } from "../../shared/settings/units.js";
import { LIMITS } from "../../shared/settings/limits.js";

export interface GitResourcePolicy {
  readonly warnAfterMs: number | undefined;
  readonly timeoutMs: number | undefined;
  readonly maxOutputBytes: number;
}

/** A rejected limit. The message names the setting, never its value. */
export class GitResourcePolicyError extends TypeError {
  override readonly name = "GitResourcePolicyError";
}

interface GitTimeoutOverrides {
  readonly timeout?: string;
  readonly noTimeout?: boolean;
}

type ResourceConfiguration = Readonly<{
  warnAfter?: unknown;
  timeout?: unknown;
  maxOutputBytes?: unknown;
}>;

const DURATION_PATTERN = /^([1-9][0-9]*)(ms|s|m|h)$/u;

const DURATION_MULTIPLIERS: Readonly<Record<string, number>> = {
  ms: 1,
  s: SECOND,
  m: MINUTE,
  h: HOUR,
};

function configuration(value: unknown): ResourceConfiguration {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new GitResourcePolicyError("Scan resource policy must be an object.");
  }
  return value as ResourceConfiguration;
}

function parseScanDuration(value: unknown, field: string): number {
  if (typeof value !== "string") {
    throw new GitResourcePolicyError(
      `${field} must be a duration such as 30s.`,
    );
  }
  const match = DURATION_PATTERN.exec(value);
  if (match?.[1] === undefined || match[2] === undefined) {
    throw new GitResourcePolicyError(
      `${field} must be a whole number with a unit, such as 500ms, 30s, 5m or 1h.`,
    );
  }
  const milliseconds = Number(match[1]) * DURATION_MULTIPLIERS[match[2]]!;
  if (
    !Number.isSafeInteger(milliseconds) ||
    milliseconds <= 0 ||
    milliseconds > LIMITS.processes.timerMs
  ) {
    throw new GitResourcePolicyError(
      `${field} must resolve to a positive whole millisecond.`,
    );
  }
  return milliseconds;
}

function optionalDuration(value: unknown, field: string): number | undefined {
  return value === undefined ? undefined : parseScanDuration(value, field);
}

function outputLimit(value: unknown): number {
  if (value === undefined) return LIMITS.git.outputBytes;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new GitResourcePolicyError(
      "maxOutputBytes must be a positive whole byte count.",
    );
  }
  return value;
}

export function resolveGitResourcePolicy(
  configured: unknown,
  overrides: GitTimeoutOverrides,
): GitResourcePolicy {
  const values = configuration(configured);
  const warnAfterMs = optionalDuration(values.warnAfter, "warnAfter");
  const configuredHardTimeoutMs = optionalDuration(values.timeout, "timeout");
  const timeoutMs = overrides.noTimeout
    ? undefined
    : overrides.timeout === undefined
      ? configuredHardTimeoutMs
      : parseScanDuration(overrides.timeout, "timeout");
  if (
    warnAfterMs !== undefined &&
    timeoutMs !== undefined &&
    timeoutMs <= warnAfterMs
  ) {
    throw new GitResourcePolicyError("timeout must be greater than warnAfter.");
  }
  return Object.freeze({
    warnAfterMs,
    timeoutMs,
    maxOutputBytes: outputLimit(values.maxOutputBytes),
  });
}

export function bootstrapGitPolicy(
  overrides: GitTimeoutOverrides,
): GitResourcePolicy {
  return resolveGitResourcePolicy({ timeout: "30s" }, overrides);
}
