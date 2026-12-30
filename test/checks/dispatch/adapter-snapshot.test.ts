import { describe, expect, expectTypeOf, it } from "vitest";
import type {
  CheckAdapter,
  CheckRunContext,
  LegacyCheckResultAdapter,
  ObservationCheckAdapter,
} from "../../../src/checks/contract/adapter.js";
import type { CheckTarget } from "../../../src/catalog/check-target.js";
import { dispatchChecks } from "../../../src/checks/dispatch/dispatcher.js";
import type { ScanEvent } from "../../../src/checks/dispatch/events.js";
import {
  createConfig,
  createContext,
  completed,
  createAdapter,
  createLegacyAdapter,
} from "./dispatch-fixture.js";

describe("dispatchChecks", () => {
  it("reserves the legacy adapter type for formatting", () => {
    expectTypeOf<
      LegacyCheckResultAdapter["id"]
    >().toEqualTypeOf<"formatting">();
  });

  it("fails closed before running a non-formatting legacy adapter", async () => {
    let runs = 0;
    const adapter = {
      id: "lint",
      output: "legacy-check-result",
      inspect: async () => ({
        applies: true as const,
        executionClass: "lightweight" as const,
        requiresBaseline: false,
        targets: [{ id: ".", kind: "repository" as const, relativeRoot: "." }],
      }),
      runLegacy: async () => {
        runs += 1;
        return completed("lint");
      },
    } as unknown as CheckAdapter;

    const results = await dispatchChecks(
      [adapter],
      createContext(createConfig({ lint: "error" })),
    );

    expect(runs).toBe(0);
    expect(results).toEqual([
      {
        result: expect.objectContaining({
          checkId: "lint",
          status: "incomplete",
          findings: [],
          error: {
            code: "ADAPTER_INVALID",
            message: "Lint has an invalid adapter definition.",
            remediation:
              "Check the installed Zedbee version and run zedbee doctor.",
          },
        }),
        policy: null,
      },
    ]);
  });

  it("snapshots a stateful adapter before inspection and never enters lint legacy execution", async () => {
    let outputReads = 0;
    let observationRuns = 0;
    let legacyRuns = 0;
    let unexpectedReads = 0;
    const adapter = {
      id: "lint",
      get output() {
        outputReads += 1;
        return outputReads === 1 ? "observations" : "legacy-check-result";
      },
      inspect: async () => ({
        applies: true as const,
        executionClass: "lightweight" as const,
        requiresBaseline: false,
        targets: [{ id: ".", kind: "repository" as const, relativeRoot: "." }],
      }),
      collect: async (context: CheckRunContext) => {
        observationRuns += 1;
        return {
          checkId: "lint",
          target: context.target,
          baselineObservations: [],
          targetObservations: [],
        };
      },
      runLegacy: async () => {
        legacyRuns += 1;
        return completed("lint");
      },
      get unexpected() {
        unexpectedReads += 1;
        throw new Error("must not be observed");
      },
    } as unknown as CheckAdapter;

    const results = await dispatchChecks(
      [adapter],
      createContext(createConfig({ lint: "error" })),
    );

    expect(outputReads).toBe(1);
    expect(observationRuns).toBe(1);
    expect(legacyRuns).toBe(0);
    expect(unexpectedReads).toBe(0);
    expect(results[0]?.result.status).toBe("completed");
  });

  it("uses the snapshotted observation function when inspect mutates the raw adapter", async () => {
    let observationRuns = 0;
    let legacyRuns = 0;
    const adapter = {
      id: "lint",
      output: "observations",
      inspect: async () => {
        adapter.output = "legacy-check-result";
        adapter.collect = async () => {
          throw new Error("mutated collect must not run");
        };
        return {
          applies: true as const,
          executionClass: "lightweight" as const,
          requiresBaseline: false,
          targets: [
            { id: ".", kind: "repository" as const, relativeRoot: "." },
          ],
        };
      },
      collect: async (context: CheckRunContext) => {
        observationRuns += 1;
        return {
          checkId: "lint",
          target: context.target,
          baselineObservations: [],
          targetObservations: [],
        };
      },
      runLegacy: async () => {
        legacyRuns += 1;
        return completed("lint");
      },
    };

    const results = await dispatchChecks(
      [adapter as unknown as CheckAdapter],
      createContext(createConfig({ lint: "error" })),
    );

    expect(observationRuns).toBe(1);
    expect(legacyRuns).toBe(0);
    expect(results[0]?.result.status).toBe("completed");
  });

  it("fails closed when an allowed adapter getter throws", async () => {
    const adapter = {
      id: "lint",
      get output(): never {
        throw new Error("private-token-123");
      },
      inspect: async () => ({ applies: false as const, reason: "unused" }),
    } as unknown as CheckAdapter;

    const results = await dispatchChecks(
      [adapter],
      createContext(createConfig({ lint: "error" })),
    );

    expect(results).toEqual([
      {
        result: expect.objectContaining({
          checkId: "lint",
          status: "incomplete",
          findings: [],
          error: {
            code: "ADAPTER_INVALID",
            message: "Lint has an invalid adapter definition.",
            remediation:
              "Check the installed Zedbee version and run zedbee doctor.",
          },
        }),
        policy: null,
      },
    ]);
    expect(JSON.stringify(results)).not.toContain("private-token-123");
  });

  it("snapshots applicability before target access can mutate later scheduling fields", async () => {
    const applicability = {
      applies: true as const,
      executionClass: "lightweight" as string,
      requiresBaseline: false,
      targets: [] as CheckTarget[],
    };
    applicability.targets = [
      {
        get id() {
          applicability.executionClass = "corrupted";
          applicability.requiresBaseline = true;
          return ".";
        },
        kind: "repository",
        relativeRoot: ".",
      },
    ];
    const adapter: ObservationCheckAdapter = {
      id: "lint",
      output: "observations",
      inspect: async () =>
        applicability as unknown as Awaited<
          ReturnType<ObservationCheckAdapter["inspect"]>
        >,
      collect: async (context) => ({
        checkId: "lint",
        target: context.target,
        baselineObservations: [],
        targetObservations: [],
      }),
    };

    const results = await dispatchChecks(
      [adapter],
      createContext(createConfig({ lint: "error" })),
    );

    expect(applicability.executionClass).toBe("corrupted");
    expect(applicability.requiresBaseline).toBe(true);
    expect(results[0]?.result.status).toBe("completed");
  });

  it("copies only public target fields without observing unrelated getters", async () => {
    let unexpectedReads = 0;
    const target = {
      id: "web",
      kind: "workspace",
      relativeRoot: "apps/web",
      adapterSecret: "must not escape",
      get unexpected() {
        unexpectedReads += 1;
        throw new Error("must not be read");
      },
    } as unknown as CheckTarget;
    const events: ScanEvent[] = [];

    const results = await dispatchChecks(
      [createAdapter("formatting", "lightweight", undefined, [target])],
      createContext(createConfig({ formatting: "error" })),
      { onEvent: (event) => events.push(event) },
    );

    expect(unexpectedReads).toBe(0);
    expect(results[0]?.target).toEqual({
      id: "web",
      kind: "workspace",
      relativeRoot: "apps/web",
    });
    expect(Object.keys(results[0]?.target ?? {})).toEqual([
      "id",
      "kind",
      "relativeRoot",
    ]);
    expect(JSON.stringify({ results, events })).not.toMatch(
      /adapterSecret|unexpected|must not escape/,
    );
  });

  it("fails closed when an allowed target field getter throws", async () => {
    let idReads = 0;
    const target = {
      get id(): string {
        idReads += 1;
        throw new Error("sensitive target getter failure");
      },
      kind: "workspace",
      relativeRoot: "apps/web",
    } as CheckTarget;

    const results = await dispatchChecks(
      [createAdapter("formatting", "lightweight", undefined, [target])],
      createContext(createConfig({ formatting: "error" })),
    );

    expect(idReads).toBe(1);
    expect(results).toEqual([
      {
        result: expect.objectContaining({
          checkId: "formatting",
          status: "incomplete",
          findings: [],
          error: {
            code: "ADAPTER_INSPECTION_FAILED",
            message: "Formatting could not determine whether it applies.",
            remediation:
              "Check the repository configuration and run zedbee doctor.",
          },
        }),
        policy: null,
      },
    ]);
    expect(JSON.stringify(results)).not.toContain("sensitive target getter");
  });

  it("detaches completed event results from the policy execution envelope", async () => {
    const adapter = createLegacyAdapter(async () => ({
      checkId: "formatting",
      status: "completed",
      durationMs: 0,
      findings: [
        {
          id: "formatting:value.ts:1",
          check: "formatting",
          rule: "prettier",
          severity: "info",
          message: "Format value.ts",
          location: { file: "value.ts", startLine: 1 },
          attribution: {
            kind: "range-overlap",
            staged: true,
            evidence: ["value.ts:1"],
          },
        },
      ],
    }));

    const results = await dispatchChecks(
      [adapter],
      createContext(createConfig({ formatting: "error" })),
      {
        onEvent: (event) => {
          if (event.type !== "check-completed") return;
          const finding = event.result.findings[0] as unknown as {
            message: string;
            attribution: { evidence: string[] };
          };
          finding.message = "observer mutation";
          finding.attribution.evidence.push("observer evidence");
          Object.freeze(event.result.findings);
          Object.freeze(event.result);
        },
      },
    );

    expect(results[0]?.result.findings).toEqual([
      expect.objectContaining({
        message: "Format value.ts",
        attribution: expect.objectContaining({ evidence: ["value.ts:1"] }),
      }),
    ]);
  });
});
