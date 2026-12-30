import { describe, expect, it } from "vitest";
import type {
  CheckResult,
  Observation,
} from "../../../../../src/core/findings/types.js";
import type { ResolvedConfig } from "../../../../../src/core/configuration/resolved-config.js";
import { resolveConfig } from "../../../../../src/core/configuration/profiles.js";
import type { ObservationCheckAdapter } from "../../../../../src/core/checks/contract/adapter.js";
import { dispatchChecks } from "../../../../../src/features/check-engine/domain/dispatch/dispatcher.js";
import type { ScanEvent } from "../../../../../src/features/check-engine/domain/dispatch/events.js";
import { comparisonContext } from "../../../../../src/core/checks/contract/comparison-context.js";
import {
  createConfig,
  createContext,
  createAttributedAdapter,
  observationAdapter,
} from "./dispatch-fixture.js";

const formattingObservation: Observation = {
  check: "formatting",
  rule: "fixture-rule",
  identity: "fixture:repository",
  severity: "error",
  message: "Fixture observation",
};

describe("dispatchChecks", () => {
  it.each([undefined, "unverified", "environment-incomplete"] as const)(
    "preserves the native comparison guard for %s evidence",
    async (status) => {
      const events: ScanEvent[] = [];
      const adapter: ObservationCheckAdapter = {
        ...observationAdapter(async (context) => ({
          checkId: "types",
          target: context.target,
          baselineObservations: [],
          targetObservations: [],
          projectDelta: true,
          ...(status === undefined
            ? {}
            : {
                comparisonContext: comparisonContext(
                  status,
                  status === "unverified"
                    ? "unsupported-inputs"
                    : "required-installation-unavailable",
                ),
              }),
        })),
        id: "types",
      };
      const [execution] = await dispatchChecks(
        [adapter],
        createContext(createConfig({ types: "error" })),
        { onEvent: (event) => events.push(event) },
      );
      expect(execution?.result).toMatchObject({
        status: "incomplete",
        findings: [],
        error: {
          code: "COMPARISON_INPUTS_UNVERIFIED",
          message: expect.stringContaining("comparison"),
          remediation: expect.stringMatching(/Rerun|rerun/),
        },
      });
      expect(execution?.result.error?.diagnostic).toBeUndefined();
      expect(
        events.find((event) => event.type === "check-completed"),
      ).toMatchObject({
        result: execution?.result,
      });
    },
  );

  it.each<
    [
      string,
      {
        status?: string;
        severity?: string;
        attributionKind?: string;
        staged?: string;
      },
    ]
  >([
    ["status", { status: "completed.toUpperCase()" }],
    ["severity", { severity: "error.verbose" }],
    ["attribution", { attributionKind: "range-overlap.verbose" }],
    ["staged", { staged: "true" }],
  ])(
    "turns an invalid adapter result %s into incomplete",
    async (_label, mutation) => {
      const adapter = createAttributedAdapter(
        async () =>
          ({
            checkId: "formatting",
            status: mutation.status ?? "completed",
            durationMs: 0,
            findings: [
              {
                id: "unsafe-enum",
                check: "formatting",
                rule: "prettier",
                severity: mutation.severity ?? "error",
                message: "unsafe enum payload",
                attribution: {
                  kind: mutation.attributionKind ?? "syntax-ownership",
                  staged: mutation.staged ?? true,
                  evidence: [],
                },
              },
            ],
          }) as unknown as CheckResult,
      );

      const results = await dispatchChecks(
        [adapter],
        createContext(createConfig({ formatting: "error" })),
      );

      expect(results[0]?.result).toMatchObject({
        checkId: "formatting",
        target: ".",
        status: "incomplete",
        findings: [],
        error: {
          code: "ADAPTER_RESULT_INVALID",
          message:
            "Formatting returned an invalid result for the repository root.",
          remediation:
            "Run zedbee doctor and share this diagnostic with the Swarm maintainer if analysis stays incomplete.",
        },
      });
      expect(results[0]?.result.error?.diagnostic).toMatchObject({
        checkId: "formatting",
        operation: "check",
        category: "invalid-response",
        engine: { name: "prettier" },
      });
      expect(results[0]?.result.error?.diagnostic?.snapshot).toBeUndefined();
      expect(JSON.stringify(results)).not.toContain("unsafe enum payload");
    },
  );

  it("rejects an observation attributed to a sibling workspace", async () => {
    const target = {
      id: "apps/web",
      kind: "workspace" as const,
      relativeRoot: "apps/web",
    };
    const adapter: ObservationCheckAdapter = {
      id: "lint",
      output: "observations",
      inspect: async () => ({
        applies: true,
        executionClass: "lightweight",
        requiresBaseline: false,
        targets: [target],
      }),
      collect: async (context) => ({
        checkId: "lint",
        target: context.target,
        baselineObservations: [],
        targetObservations: [
          {
            check: "lint",
            rule: "cross-workspace",
            identity: "cross-workspace:packages/core/src/index.ts:1",
            severity: "error",
            message: "Must not be attributed to apps/web",
            location: {
              file: "packages/core/src/index.ts",
              startLine: 1,
              endLine: 1,
            },
          },
        ],
      }),
    };

    const results = await dispatchChecks(
      [adapter],
      createContext(createConfig({ lint: "error" })),
    );

    expect(results[0]?.result).toMatchObject({
      checkId: "lint",
      target: "apps/web",
      status: "incomplete",
      findings: [],
      error: {
        code: "ADAPTER_RESULT_INVALID",
        message: "Lint returned an invalid result for apps/web.",
        remediation:
          "Run zedbee doctor and share this diagnostic with the Swarm maintainer if analysis stays incomplete.",
      },
    });
    expect(JSON.stringify(results)).not.toContain("Must not be attributed");
  });

  it.each(["check", "target", "observation"] as const)(
    "fails closed when an observation set returns a mismatched %s",
    async (mismatch) => {
      const adapter = observationAdapter(async (context) => ({
        checkId: mismatch === "check" ? "types" : "formatting",
        target:
          mismatch === "target"
            ? { id: "elsewhere", kind: "repository", relativeRoot: "." }
            : context.target,
        baselineObservations: [],
        targetObservations: [
          mismatch === "observation"
            ? { ...formattingObservation, check: "types" }
            : formattingObservation,
        ],
      }));

      const results = await dispatchChecks(
        [adapter],
        createContext(createConfig({ formatting: "error" })),
      );

      expect(results[0]?.result).toMatchObject({
        checkId: "formatting",
        target: ".",
        status: "incomplete",
        findings: [],
        error: {
          code: "ADAPTER_RESULT_INVALID",
          message:
            "Formatting returned an invalid result for the repository root.",
          remediation:
            "Run zedbee doctor and share this diagnostic with the Swarm maintainer if analysis stays incomplete.",
        },
      });
      expect(JSON.stringify(results)).not.toContain("Fixture observation");
    },
  );

  it("classifies malformed cacheable observations as invalid adapter output", async () => {
    const adapter: ObservationCheckAdapter = {
      id: "lint",
      output: "observations",
      inspect: async () => ({
        applies: true,
        executionClass: "lightweight",
        requiresBaseline: false,
        targets: [{ id: ".", kind: "repository", relativeRoot: "." }],
      }),
      collect: async (context) => ({
        checkId: "types",
        target: context.target,
        baselineObservations: [],
        targetObservations: [
          { ...formattingObservation, message: "private-token-123" },
        ],
      }),
    };

    const results = await dispatchChecks(
      [adapter],
      createContext(createConfig({ lint: "error" })),
    );

    expect(results[0]?.result).toMatchObject({
      checkId: "lint",
      target: ".",
      status: "incomplete",
      findings: [],
      error: {
        code: "ADAPTER_RESULT_INVALID",
        message: "Lint returned an invalid result for the repository root.",
        remediation:
          "Run zedbee doctor and share this diagnostic with the Swarm maintainer if analysis stays incomplete.",
      },
    });
    expect(JSON.stringify(results)).not.toContain("private-token-123");
  });

  it("enforces the adapter's baseline declaration", async () => {
    const undeclared = observationAdapter(
      async (context) => ({
        checkId: "formatting",
        target: context.target,
        baselineObservations: [formattingObservation],
        targetObservations: [],
      }),
      false,
    );
    const missing = observationAdapter(async (context) => ({
      checkId: "formatting",
      target: context.target,
      baselineObservations: undefined as unknown as readonly Observation[],
      targetObservations: [],
    }));
    const declared = observationAdapter(async (context) => ({
      checkId: "formatting",
      target: context.target,
      baselineObservations: [formattingObservation],
      targetObservations: [],
    }));
    const context = createContext(createConfig({ formatting: "error" }));

    const [undeclaredResult, missingResult, declaredResult] = await Promise.all(
      [
        dispatchChecks([undeclared], context),
        dispatchChecks([missing], context),
        dispatchChecks([declared], context),
      ],
    );

    expect(undeclaredResult[0]?.result.status).toBe("incomplete");
    expect(missingResult[0]?.result.status).toBe("incomplete");
    expect(declaredResult[0]?.result.status).toBe("completed");
  });

  it("rejects executable rule option values before invoking adapters", async () => {
    const resolved = resolveConfig({ schemaVersion: 2, profile: "fast" });
    const config = {
      ...resolved,
      checks: {
        ...resolved.checks,
        lint: {
          ...resolved.checks.lint,
          severity: "error" as const,
          rules: {
            ...resolved.checks.lint.rules,
            "no-console": [
              "warn",
              { format: () => "executable content" },
            ] as const,
          },
        },
      },
    } satisfies ResolvedConfig;
    let inspections = 0;
    let collections = 0;
    const adapter: ObservationCheckAdapter = {
      id: "lint",
      output: "observations",
      inspect: async () => {
        inspections += 1;
        return {
          applies: true,
          executionClass: "lightweight",
          requiresBaseline: false,
          targets: [{ id: ".", kind: "repository", relativeRoot: "." }],
        };
      },
      collect: async (runContext) => {
        collections += 1;
        return {
          checkId: "lint",
          target: runContext.target,
          baselineObservations: [],
          targetObservations: [],
        };
      },
    };

    await expect(
      dispatchChecks([adapter], createContext(config)),
    ).rejects.toThrow(/JSON-compatible/u);
    expect(inspections).toBe(0);
    expect(collections).toBe(0);
  });
});
