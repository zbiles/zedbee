import { describe, expect, it } from "vitest";
import type { Observation } from "../../../../../src/core/findings/types.js";
import { resolveConfig } from "../../../../../src/core/configuration/profiles.js";
import type { ObservationCheckAdapter } from "../../../../../src/core/checks/contract/adapter.js";
import { dispatchChecks } from "../../../../../src/features/check-engine/domain/dispatch/dispatcher.js";
import type { ScanEvent } from "../../../../../src/features/check-engine/domain/dispatch/events.js";
import { evaluatePolicy } from "../../../../../src/features/analysis/domain/policy.js";
import { inspectRepository } from "../../../../../src/core/project/inspect-repository.js";
import { createInspectionFixture } from "../../../../core/project/fixture.js";
import { collectMetricEntitySpans } from "../../../../../src/core/findings/attribution/entities.js";
import {
  createConfig,
  createContext,
  createAttributedAdapter,
} from "./dispatch-fixture.js";

describe("dispatchChecks", () => {
  it("emits policy-filtered and severity-mapped completed results", async () => {
    const events: ScanEvent[] = [];
    const adapter = createAttributedAdapter(async () => ({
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
          attribution: { kind: "none", staged: false, evidence: [] },
        },
        {
          id: "staged",
          check: "formatting",
          rule: "prettier",
          severity: "info",
          message: "Changed issue",
          attribution: {
            kind: "transformation-diff",
            staged: true,
            evidence: ["staged"],
          },
        },
      ],
    }));
    const config = createConfig({ formatting: "warn" });
    const results = await dispatchChecks([adapter], createContext(config), {
      onEvent: (event) => events.push(event),
    });
    const completedEvent = events.find(
      (event): event is Extract<ScanEvent, { type: "check-completed" }> =>
        event.type === "check-completed",
    );

    expect(completedEvent?.result.findings).toEqual([
      expect.objectContaining({ id: "staged", severity: "warning" }),
    ]);
    expect(completedEvent?.result).toEqual(
      evaluatePolicy(results, config).results[0],
    );
  });

  it("uses each finding path for live and final policy in one workspace", async () => {
    const events: ScanEvent[] = [];
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { formatting: "error" },
      overrides: [{ files: ["test/**"], checks: { formatting: "warn" } }],
    });
    const context = createContext(config);
    context.targetInspection = {
      ...context.targetInspection,
      workspaces: context.targetInspection.workspaces.map((workspace) =>
        workspace.relativeRoot === "."
          ? {
              ...workspace,
              sourceFiles: ["src/app.ts", "test/app.test.ts"],
            }
          : workspace,
      ),
    };
    const adapter = createAttributedAdapter(async () => ({
      checkId: "formatting",
      status: "completed",
      durationMs: 0,
      findings: [
        {
          id: "source",
          check: "formatting",
          rule: "prettier",
          severity: "info",
          message: "Format source",
          location: { file: "src/app.ts", startLine: 1 },
          attribution: {
            kind: "transformation-diff",
            staged: true,
            evidence: ["src/app.ts"],
          },
        },
        {
          id: "test",
          check: "formatting",
          rule: "prettier",
          severity: "info",
          message: "Format test",
          location: { file: "test/app.test.ts", startLine: 1 },
          attribution: {
            kind: "transformation-diff",
            staged: true,
            evidence: ["test/app.test.ts"],
          },
        },
      ],
    }));

    const executions = await dispatchChecks([adapter], context, {
      onEvent: (event) => events.push(event),
    });
    const finalResult = evaluatePolicy(executions, config).results[0];
    const completedEvent = events.find(
      (event): event is Extract<ScanEvent, { type: "check-completed" }> =>
        event.type === "check-completed",
    );

    expect(
      finalResult?.findings.map(({ id, severity }) => ({ id, severity })),
    ).toEqual([
      { id: "source", severity: "error" },
      { id: "test", severity: "warning" },
    ]);
    expect(completedEvent?.result).toEqual(finalResult);
  });

  it("uses metric entity paths for identical live and final file policy", async () => {
    const baseline = await createInspectionFixture();
    const targetFixture = await createInspectionFixture();
    for (const fixture of [baseline, targetFixture]) {
      await fixture.writeJson("package.json", { name: "root" });
      await fixture.write(
        "src/off.ts",
        "export function offMetric() { return 1; }\n",
      );
      await fixture.write(
        "test/warn.ts",
        "export function warnMetric() { return 1; }\n",
      );
    }
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: {
        cyclomaticComplexity: {
          severity: "error",
          max: 10,
          blockWorsening: true,
        },
      },
      overrides: [
        {
          files: ["src/off.ts"],
          checks: { cyclomaticComplexity: "off" },
        },
        {
          files: ["test/warn.ts"],
          checks: { cyclomaticComplexity: "warn" },
        },
      ],
    });
    const context = { ...createContext(config) };
    const changedFiles = ["src/off.ts", "test/warn.ts"];
    context.repositoryRoot = targetFixture.root;
    context.snapshots = {
      baselineDir: baseline.root,
      targetDir: targetFixture.root,
      baselineRef: "HEAD",
      targetRef: "index",
      unsupportedEntries: [],
    };
    context.changeSet = {
      files: new Map(
        changedFiles.map((path) => [
          path,
          {
            path,
            status: "modified" as const,
            addedRanges: [{ start: 1, end: 1 }],
          },
        ]),
      ),
      isEmpty: false,
      containsAddedLine: () => true,
    };
    context.baselineInspection = await inspectRepository(baseline.root);
    context.targetInspection = await inspectRepository(targetFixture.root);
    const events: ScanEvent[] = [];
    const metricObservation = (file: string, name: string): Observation => {
      const { entity } = collectMetricEntitySpans(
        `export function ${name}() { return 1; }\n`,
        file,
      )[0]!;
      return {
        check: "cyclomaticComplexity",
        rule: "cyclomatic-complexity",
        identity: entity.identity,
        severity: "error",
        message: "Complexity exceeds policy.",
        entity: { kind: entity.kind, name: entity.name, file },
        metric: { name: "cyclomatic-complexity", value: 11 },
      };
    };
    const adapter: ObservationCheckAdapter = {
      id: "cyclomaticComplexity",
      output: "observations",
      inspect: async () => ({
        applies: true,
        executionClass: "lightweight",
        requiresBaseline: true,
        targets: [{ id: ".", kind: "repository", relativeRoot: "." }],
      }),
      collect: async (runContext) => ({
        checkId: "cyclomaticComplexity",
        target: runContext.target,
        baselineObservations: [],
        targetObservations: [
          metricObservation("src/off.ts", "offMetric"),
          metricObservation("test/warn.ts", "warnMetric"),
        ],
      }),
    };

    const executions = await dispatchChecks([adapter], context, {
      onEvent: (event) => events.push(event),
    });
    const finalResult = evaluatePolicy(executions, config).results[0];
    const completedEvent = events.find(
      (event): event is Extract<ScanEvent, { type: "check-completed" }> =>
        event.type === "check-completed",
    );

    expect(finalResult?.findings).toEqual([
      expect.objectContaining({
        severity: "warning",
        location: { file: "test/warn.ts" },
      }),
    ]);
    expect(completedEvent?.result).toEqual(finalResult);
  });

  it("emits a live pass for a completed baseline-only result", async () => {
    const events: ScanEvent[] = [];
    const adapter = createAttributedAdapter(async () => ({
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
          attribution: { kind: "none", staged: false, evidence: [] },
        },
      ],
    }));
    await dispatchChecks(
      [adapter],
      createContext(createConfig({ formatting: "error" })),
      { onEvent: (event) => events.push(event) },
    );

    const completed = events.find((event) => event.type === "check-completed");
    expect(completed).toMatchObject({
      result: { status: "completed", findings: [] },
    });
  });
});
