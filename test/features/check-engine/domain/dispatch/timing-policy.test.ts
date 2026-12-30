import { describe, expect, it } from "vitest";
import type { ResolvedConfig } from "../../../../../src/core/configuration/resolved-config.js";
import { resolveConfig } from "../../../../../src/core/configuration/profiles.js";
import type { CheckAdapter } from "../../../../../src/core/checks/contract/adapter.js";
import { dispatchChecks } from "../../../../../src/features/check-engine/domain/dispatch/dispatcher.js";
import { createConfig, createContext, completed } from "./dispatch-fixture.js";

describe("dispatchChecks", () => {
  it("uses the most permissive configured timing for inspection and the exact target timing for execution", async () => {
    const matchingConfig = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { formatting: { severity: "error", when: "relevant" } },
      overrides: [
        { files: ["apps/web/**"], checks: { formatting: { when: "always" } } },
      ],
    });
    const observed: string[] = [];
    const adapter: CheckAdapter = {
      id: "formatting",
      output: "attributed-result",
      inspect: async (context) => {
        observed.push(`inspect:${context.config.checks.formatting.when}`);
        return context.config.checks.formatting.when === "always"
          ? {
              applies: true,
              executionClass: "lightweight",
              requiresBaseline: false,
              targets: [{ id: ".", kind: "repository", relativeRoot: "." }],
            }
          : { applies: false, reason: "No relevant files" };
      },
      check: async (context) => {
        observed.push(`run:${context.policy.when}`);
        return completed("formatting");
      },
    };

    const results = await dispatchChecks(
      [adapter],
      createContext(matchingConfig),
    );

    expect(observed).toEqual(["inspect:always", "run:always"]);
    expect(results).toHaveLength(1);
  });

  it("does not let an unmatched timing override change the exact target policy", async () => {
    const unmatchedConfig = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { formatting: { severity: "error", when: "relevant" } },
      overrides: [
        { files: ["private/**"], checks: { formatting: { when: "always" } } },
      ],
    });
    const observed: string[] = [];
    const adapter: CheckAdapter = {
      id: "formatting",
      output: "attributed-result",
      inspect: async (context) => {
        observed.push(`inspect:${context.config.checks.formatting.when}`);
        return {
          applies: true,
          executionClass: "lightweight",
          requiresBaseline: false,
          targets: [{ id: ".", kind: "repository", relativeRoot: "." }],
        };
      },
      check: async (context) => {
        observed.push(`run:${context.policy.when}`);
        return completed("formatting");
      },
    };

    await dispatchChecks([adapter], createContext(unmatchedConfig));

    expect(observed).toEqual(["inspect:always", "run:relevant"]);
  });

  it("fails closed on a programmatically injected file-scoped availability override", async () => {
    const base = createConfig({ vulnerabilities: "error" });
    const unsafeConfig = {
      ...base,
      checks: {
        ...base.checks,
        vulnerabilities: {
          ...base.checks.vulnerabilities,
          onUnavailable: "block" as const,
        },
      },
      overrides: [
        {
          files: ["package.json"],
          checks: { vulnerabilities: { onUnavailable: "warn" as const } },
        },
      ],
    };
    let inspected = false;
    const adapter: CheckAdapter = {
      id: "vulnerabilities",
      output: "observations",
      inspect: async () => {
        inspected = true;
        throw new Error("must not inspect");
      },
      collect: async () => {
        throw new Error("must not collect");
      },
    };

    const results = await dispatchChecks(
      [adapter],
      createContext(unsafeConfig as unknown as ResolvedConfig),
    );

    expect(inspected).toBe(false);
    expect(results.map(({ result }) => result)).toEqual([
      expect.objectContaining({
        checkId: "vulnerabilities",
        status: "incomplete",
        error: {
          code: "POLICY_RESOLUTION_FAILED",
          message: "Vulnerabilities could not resolve its repository policy.",
          remediation:
            "Check the repository configuration and run zedbee doctor.",
        },
      }),
    ]);
  });
});
