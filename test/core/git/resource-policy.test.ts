import { LIMITS } from "../../../src/shared/settings/limits.js";
import { describe, expect, it } from "vitest";
import { resolveGitResourcePolicy } from "../../../src/core/git/resource-policy.js";

describe("resolveGitResourcePolicy", () => {
  it("says that a bare number needs a unit", () => {
    expect(() => resolveGitResourcePolicy({}, { timeout: "5" })).toThrow(
      /timeout must be a whole number with a unit, such as/u,
    );
  });

  it("uses an unbounded hard timeout and bounded Git output by default", () => {
    expect(resolveGitResourcePolicy({}, {})).toEqual({
      warnAfterMs: undefined,
      timeoutMs: undefined,
      maxOutputBytes: LIMITS.git.outputBytes,
    });
  });

  it.each([
    ["250ms", 250],
    ["30s", 30_000],
    ["2m", 120_000],
    ["1h", 3_600_000],
  ])("parses a configured hard timeout of %s", (hardTimeout, expected) => {
    expect(
      resolveGitResourcePolicy({ timeout: hardTimeout }, {}),
    ).toMatchObject({ timeoutMs: expected });
  });

  it("retains configured soft limits and output bounds", () => {
    expect(
      resolveGitResourcePolicy(
        {
          warnAfter: "5s",
          timeout: "20s",
          maxOutputBytes: 1024,
        },
        {},
      ),
    ).toEqual({
      warnAfterMs: 5_000,
      timeoutMs: 20_000,
      maxOutputBytes: 1024,
    });
  });

  it.each([
    [{ timeout: "0s" }],
    [{ timeout: "2.5s" }],
    [{ timeout: "25" }],
    [{ timeout: "600h" }],
    [{ maxOutputBytes: 0 }],
    [{ maxOutputBytes: 1.5 }],
    [{ warnAfter: "30s", timeout: "30s" }],
    [{ warnAfter: "30s", timeout: "20s" }],
  ])("rejects an invalid resource policy", (configured) => {
    expect(() => resolveGitResourcePolicy(configured, {})).toThrow();
  });

  it("gives no-timeout precedence over CLI and configured hard timeouts", () => {
    expect(
      resolveGitResourcePolicy(
        { warnAfter: "5s", timeout: "30s" },
        { timeout: "10s", noTimeout: true },
      ),
    ).toEqual({
      warnAfterMs: 5_000,
      timeoutMs: undefined,
      maxOutputBytes: LIMITS.git.outputBytes,
    });
  });

  it("lets the CLI timeout replace the configured hard timeout", () => {
    expect(
      resolveGitResourcePolicy({ timeout: "30s" }, { timeout: "10s" }),
    ).toMatchObject({ timeoutMs: 10_000 });
  });
});
