import { describe, expect, it } from "vitest";
import type { Finding } from "../../../../../src/core/findings/types.js";
import { resolveConfig } from "../../../../../src/core/configuration/profiles.js";
import type { CheckRunContext } from "../../../../../src/core/checks/contract/adapter.js";
import { dispatchChecks } from "../../../../../src/features/check-engine/domain/dispatch/dispatcher.js";
import type { CheckFixCandidate } from "../../../../../src/core/checks/contract/fix-candidate.js";
import {
  createConfig,
  createContext,
  createAttributedAdapter,
} from "./dispatch-fixture.js";

describe("dispatchChecks", () => {
  it("collects immutable fix plans only when explicitly requested", async () => {
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { formatting: "warn" },
      overrides: [{ files: ["test/**"], checks: { formatting: "off" } }],
    });
    let providerCalls = 0;
    let receivedFindings: readonly Finding[] | undefined;
    const provider = async (
      _context: CheckRunContext,
      findings: readonly Finding[],
    ): Promise<readonly CheckFixCandidate[]> => {
      providerCalls += 1;
      receivedFindings = findings;
      return [
        {
          kind: "format-file",
          checkId: "formatting",
          file: "src/value.ts",
          findingIds: findings.map((finding) => finding.id),
          severities: findings.map(() => "warning" as const),
          settings: config.checks.formatting.settings,
        },
      ];
    };
    const adapter = Object.assign(
      createAttributedAdapter(async () => ({
        checkId: "formatting",
        status: "completed",
        durationMs: 0,
        findings: [
          {
            id: "baseline-only",
            check: "formatting",
            rule: "prettier",
            severity: "error",
            message: "Unchanged issue",
            location: { file: "src/value.ts", startLine: 1 },
            attribution: { kind: "none", staged: false, evidence: [] },
          },
          {
            id: "enabled-staged",
            check: "formatting",
            rule: "prettier",
            severity: "info",
            message: "Changed issue",
            location: { file: "src/value.ts", startLine: 1 },
            attribution: {
              kind: "transformation-diff",
              staged: true,
              evidence: ["src/value.ts"],
            },
          },
          {
            id: "disabled-staged",
            check: "formatting",
            rule: "prettier",
            severity: "error",
            message: "Disabled file issue",
            location: { file: "test/value.test.ts", startLine: 1 },
            attribution: {
              kind: "transformation-diff",
              staged: true,
              evidence: ["test/value.test.ts"],
            },
          },
        ],
      })),
      { planFixes: provider },
    );

    const ordinary = await dispatchChecks([adapter], createContext(config));

    expect(providerCalls).toBe(0);
    expect(ordinary[0]?.fixCandidates).toBeUndefined();

    const collected = await dispatchChecks([adapter], createContext(config), {
      collectFixes: true,
    });

    expect(providerCalls).toBe(1);
    expect(receivedFindings).toEqual([
      expect.objectContaining({ id: "enabled-staged", severity: "warning" }),
    ]);
    expect(collected[0]?.fixCandidates).toEqual([
      expect.objectContaining({
        kind: "format-file",
        file: "src/value.ts",
        findingIds: ["enabled-staged"],
        severities: ["warning"],
      }),
    ]);
    expect(Object.isFrozen(collected[0]?.fixCandidates)).toBe(true);
  });

  it("contains fix provider failures without disclosing source text", async () => {
    const provider = async () => {
      throw new Error("const privateToken = 'not for reports'");
    };
    const adapter = Object.assign(
      createAttributedAdapter(async () => ({
        checkId: "formatting",
        status: "completed",
        durationMs: 0,
        findings: [
          {
            id: "staged",
            check: "formatting",
            rule: "prettier",
            severity: "error",
            message: "Changed issue",
            attribution: {
              kind: "transformation-diff",
              staged: true,
              evidence: ["src/value.ts"],
            },
          },
        ],
      })),
      { planFixes: provider },
    );

    const [execution] = await dispatchChecks(
      [adapter],
      createContext(createConfig({ formatting: "error" })),
      { collectFixes: true },
    );

    expect(execution?.result).toMatchObject({
      checkId: "formatting",
      status: "incomplete",
      findings: [],
      error: {
        code: "FIX_PROVIDER_FAILED",
        message: "Formatting could not prepare managed fixes.",
        remediation:
          "Update Zedbee or inspect the managed rule compatibility before retrying.",
      },
    });
    expect(execution?.fixCandidates).toBeUndefined();
    expect(JSON.stringify(execution)).not.toContain("privateToken");
  });

  it("fails closed when a provider returns a candidate for another check", async () => {
    const provider = async (): Promise<readonly CheckFixCandidate[]> => [
      {
        kind: "exact-file",
        checkId: "lint",
        file: "src/value.ts",
        baseSource: "const value = 1\n",
        edits: [
          {
            findingId: "staged",
            severity: "error",
            start: 6,
            end: 11,
            replacement: "answer",
          },
        ],
      },
    ];
    const adapter = Object.assign(
      createAttributedAdapter(async () => ({
        checkId: "formatting",
        status: "completed",
        durationMs: 0,
        findings: [
          {
            id: "staged",
            check: "formatting",
            rule: "prettier",
            severity: "error",
            message: "Changed issue",
            attribution: {
              kind: "transformation-diff",
              staged: true,
              evidence: ["src/value.ts"],
            },
          },
        ],
      })),
      { planFixes: provider },
    );

    const [execution] = await dispatchChecks(
      [adapter],
      createContext(createConfig({ formatting: "error" })),
      { collectFixes: true },
    );

    expect(execution?.result.error?.code).toBe("FIX_PROVIDER_FAILED");
    expect(execution?.fixCandidates).toBeUndefined();
  });
});
