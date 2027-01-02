import { describe, expect, it } from "vitest";
import type { ObservationCheckAdapter } from "../../../../../src/core/checks/contract/adapter.js";
import { dispatchChecks } from "../../../../../src/features/check-engine/domain/dispatch/dispatcher.js";
import type { ScanEvent } from "../../../../../src/features/check-engine/domain/dispatch/events.js";
import { evaluatePolicy } from "../../../../../src/features/analysis/domain/policy.js";
import { CheckIncompleteError } from "../../../../../src/core/checks/failures/incomplete-error.js";
import { executeDispatchTarget } from "../../../../../src/features/check-engine/domain/dispatch/target.js";
import {
  AnalyzerJobError,
  analyzerDiagnostic,
} from "../../../../../src/core/checks/failures/analyzer-diagnostics.js";
import { AnalyzerCapacityError } from "../../../../../src/features/check-workers/index.js";
import {
  createConfig,
  createContext,
  createAdapter,
  observationAdapter,
} from "./dispatch-fixture.js";

describe("observation result preparation failures", () => {
  // Use the real preparation step, with a supplied observation set so its
  // getters are read at that boundary rather than during collection sanitizing.
  async function prepareFailure(error: Error, checkId = "types") {
    const context = createContext(createConfig({ [checkId]: "error" }));
    const events: ScanEvent[] = [];
    const adapter = observationAdapter(async () => {
      throw new Error("Collection must use the supplied observation set");
    });
    const execution = await executeDispatchTarget({
      adapter: { ...adapter, id: checkId },
      context,
      target: context.target,
      policy: context.config.checks.types,
      requiresBaseline: true,
      clock: () => 1,
      emit: (event) => events.push(event),
      collectFixes: false,
      collectObservations: async () => ({
        checkId,
        target: context.target,
        baselineObservations: [],
        targetObservations: [],
        get comparisonContext(): never {
          throw error;
        },
      }),
    });
    const completedEvent = events.find(
      (event) => event.type === "check-completed",
    );
    expect(completedEvent?.type).toBe("check-completed");
    if (completedEvent?.type !== "check-completed")
      throw new Error("Missing completion event");
    expect(completedEvent.result).toEqual(execution.result);
    return { execution, events };
  }

  it.each([false, true])(
    "preserves typed incomplete details thrown during preparation with diagnostic=%s",
    async (withDiagnostic) => {
      const diagnostic = {
        checkId: "types" as const,
        operation: "collect" as const,
        category: "execution" as const,
        engine: { name: "typescript", version: "1.2.3" },
        snapshot: "baseline" as const,
      };
      const { execution } = await prepareFailure(
        new CheckIncompleteError({
          code: "COMPARISON_INPUTS_CHANGED",
          message: "Comparison inputs changed during analysis.",
          remediation: "Keep dependencies stable and retry.",
          ...(withDiagnostic ? { diagnostic } : {}),
          path: "apps/web/package.json",
          paths: ["apps/web/package.json", "package-lock.json"],
          snapshot: "last-commit",
          projectPaths: ["apps/web/tsconfig.json"],
          disposition: "warn",
        }),
      );
      expect(execution.result).toMatchObject({
        checkId: "types",
        target: ".",
        status: "incomplete",
        incompleteDisposition: "warn",
        findings: [],
        error: {
          code: "COMPARISON_INPUTS_CHANGED",
          message: "Comparison inputs changed during analysis.",
          remediation: "Keep dependencies stable and retry.",
          path: "apps/web/package.json",
          paths: ["apps/web/package.json", "package-lock.json"],
          snapshot: "last-commit",
          projectPaths: ["apps/web/tsconfig.json"],
        },
      });
      expect(execution.result.error?.diagnostic).toEqual(
        withDiagnostic ? diagnostic : undefined,
      );
      expect(
        evaluatePolicy([execution], createConfig({ types: "error" })).exitCode,
      ).toBe(0);
    },
  );

  it("preserves an analyzer job diagnostic thrown during preparation", async () => {
    const diagnostic = {
      checkId: "types" as const,
      operation: "collect" as const,
      category: "abnormal-exit" as const,
      engine: { name: "typescript", version: "1.2.3" },
      snapshot: "target" as const,
      exitCode: 7,
      signal: "SIGTERM",
    };
    const { execution } = await prepareFailure(
      new AnalyzerJobError(diagnostic),
    );
    expect(execution.result.error).toEqual({
      code: "ADAPTER_EXECUTION_FAILED",
      message:
        "TypeScript stopped unexpectedly while checking the repository root (SIGTERM).",
      remediation:
        "Retry. If it keeps happening, the computer may be running out of memory: close other programs first, or run zedbee doctor.",
      diagnostic,
    });
  });

  it("says a change is too large, not that an installation is broken", async () => {
    const adapter = observationAdapter(() =>
      Promise.reject(new AnalyzerCapacityError("request")),
    );
    const [execution] = await dispatchChecks(
      [{ ...adapter, id: "types" }],
      createContext(createConfig({ types: "error" })),
    );
    expect(execution?.result.error?.message).toBe(
      "TypeScript was not run on the repository root: this change is too large to check at once.",
    );
    expect(execution?.result.error?.remediation).toContain("smaller commits");
  });

  it("blames a lost connection, not memory, when no process ended", async () => {
    const { execution } = await prepareFailure(
      new AnalyzerJobError({
        checkId: "types",
        operation: "collect",
        category: "abnormal-exit",
        engine: { name: "typescript", version: "1.2.3" },
      }),
    );
    expect(execution.result.error?.message).toBe(
      "TypeScript lost its connection to the background service while checking the repository root.",
    );
    expect(execution.result.error?.remediation).toContain("Scan again");
  });

  it("says a check was stopped, not that its installation is broken", async () => {
    const { execution } = await prepareFailure(
      new AnalyzerJobError({
        checkId: "types",
        operation: "collect",
        category: "cancellation",
        engine: { name: "typescript", version: "1.2.3" },
      }),
    );
    const error = execution.result.error;
    expect(error?.code).toBe("ADAPTER_EXECUTION_FAILED");
    expect(error?.message).toBe(
      "TypeScript was stopped before it finished with the repository root.",
    );
    expect(error?.remediation).toContain("zedbee service stop");
    expect(error?.remediation).not.toContain("installation");
  });

  it.each(["types", "custom-analyzer"])(
    "keeps malformed %s preparation exceptions private with only managed phase metadata",
    async (checkId) => {
      const { execution, events } = await prepareFailure(
        new TypeError("private-token-123 /private/project/source.ts"),
        checkId,
      );
      expect(execution.result.error?.code).toBe("ADAPTER_RESULT_INVALID");
      if (checkId === "types") {
        expect(execution.result.error?.diagnostic).toMatchObject({
          checkId: "types",
          operation: "collect",
          category: "invalid-response",
          engine: { name: "typescript" },
        });
        expect(execution.result.error?.diagnostic?.snapshot).toBeUndefined();
      } else {
        expect(execution.result.error?.diagnostic).toBeUndefined();
      }
      expect(execution.result.error?.snapshot).toBeUndefined();
      expect(JSON.stringify({ execution, events })).not.toContain(
        "private-token-123",
      );
      expect(JSON.stringify({ execution, events })).not.toContain(
        "/private/project",
      );
    },
  );
});

describe("dispatchChecks", () => {
  it("reports a safe phase-specific diagnostic when inspection fails", async () => {
    const adapter: ObservationCheckAdapter = {
      id: "lint",
      output: "observations",
      inspect: async () => {
        throw new Error("private-token-123");
      },
      collect: async () => {
        throw new Error("must not collect");
      },
    };

    const results = await dispatchChecks(
      [adapter],
      createContext(createConfig({ lint: "error" })),
    );

    expect(results[0]?.result).toMatchObject({
      checkId: "lint",
      status: "incomplete",
      findings: [],
      error: {
        code: "ADAPTER_INSPECTION_FAILED",
        message: "Lint could not determine whether it applies.",
        remediation:
          "Check the repository configuration and run zedbee doctor.",
      },
    });
    expect(JSON.stringify(results)).not.toContain("private-token-123");
  });

  it("retains safe analyzer failure diagnostics in incomplete results", async () => {
    const diagnostic = analyzerDiagnostic({
      checkId: "lint",
      operation: "collect",
      category: "abnormal-exit",
      exitCode: 7,
    });
    const adapter = createAdapter("lint", "project-analysis", async () => {
      throw new AnalyzerJobError(diagnostic);
    });
    const result = await dispatchChecks(
      [adapter],
      createContext(createConfig({ lint: "error" })),
    );
    expect(result[0]?.result).toMatchObject({
      status: "incomplete",
      error: { diagnostic },
    });
  });

  it("sanitizes adapter failures and lets other checks finish", async () => {
    const broken = createAdapter("broken", "lightweight", async () => {
      throw new Error("private-token-123");
    });
    const healthy = createAdapter("healthy", "lightweight");

    const results = await dispatchChecks(
      [broken, healthy],
      createContext(createConfig({ broken: "error", healthy: "error" })),
    );

    expect(results[0]?.result).toMatchObject({
      checkId: "broken",
      target: ".",
      status: "incomplete",
      findings: [],
      error: {
        code: "ADAPTER_EXECUTION_FAILED",
        message: "broken could not analyze the repository root.",
        remediation:
          "Check the analyzer installation and selected input, then retry.",
      },
    });
    expect(results[1]?.result).toMatchObject({
      checkId: "healthy",
      status: "completed",
    });
    expect(JSON.stringify(results)).not.toContain("private-token-123");
  });

  it("preserves safe details and disposition from a known incomplete error", async () => {
    const unavailable = createAdapter(
      "vulnerabilities",
      "network",
      async () => {
        throw new CheckIncompleteError({
          code: "OSV_UNAVAILABLE",
          message: "OSV did not respond before the request deadline.",
          remediation: "Retry the scan or set onUnavailable to warn.",
          path: "package-lock.json",
          disposition: "warn",
        });
      },
    );

    const [execution] = await dispatchChecks(
      [unavailable],
      createContext(createConfig({ vulnerabilities: "error" })),
    );

    expect(execution?.result).toMatchObject({
      checkId: "vulnerabilities",
      status: "incomplete",
      incompleteDisposition: "warn",
      error: {
        code: "OSV_UNAVAILABLE",
        message: "OSV did not respond before the request deadline.",
        remediation: "Retry the scan or set onUnavailable to warn.",
        path: "package-lock.json",
      },
    });
  });
});
