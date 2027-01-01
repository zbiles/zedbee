import { describe, expect, it } from "vitest";
import { parseConfigSource } from "../../../../src/core/configuration/parse-config.js";
import { SnapshotError } from "../../../../src/core/git/snapshot/path.js";
import { dispatchChecks } from "../../../../src/features/check-engine/domain/dispatch/dispatcher.js";
import type { ScanEvent } from "../../../../src/features/check-engine/domain/dispatch/events.js";
import { EMPTY_AGENT_GUIDANCE } from "../../../../src/core/configuration/agent-guidance.js";
import { runScan, dependencies } from "./run-scan-fixture.js";

describe("runScan", () => {
  it.each([
    {
      phase: "configuration",
      expected: {
        code: "CONFIG_INVALID",
        message:
          'Invalid Zedbee configuration at .zedbeerc.jsonc:1:30 (checks.lint): expected "off", "warn", "error" or an object.',
        remediation: "Correct .zedbeerc.jsonc, stage it, and try again.",
      },
    },
    {
      phase: "change discovery",
      expected: {
        code: "CHANGE_DISCOVERY_FAILED",
        message: "Zedbee could not read the staged changes.",
        remediation: "Resolve the Git index problem and try again.",
      },
    },
    {
      phase: "unresolved merge entries",
      expected: {
        code: "UNRESOLVED_INDEX",
        message: "Zedbee cannot scan an index with unresolved entries.",
        remediation: "Resolve the staged merge entries and try again.",
      },
    },
    {
      phase: "invalid index path",
      expected: {
        code: "INVALID_INDEX_PATH",
        message: "Zedbee refused an invalid staged repository path.",
        remediation:
          "Repair or remove the invalid Git index entry and try again.",
      },
    },
    {
      phase: "snapshot construction",
      expected: {
        code: "SNAPSHOT_CONSTRUCTION_FAILED",
        message: "Zedbee could not construct the staged snapshots.",
        remediation:
          "Check the Git index and temporary-directory permissions, then retry.",
      },
    },
    {
      phase: "baseline inspection",
      expected: {
        code: "BASELINE_INSPECTION_FAILED",
        message: "Zedbee could not inspect the baseline snapshot.",
        remediation: "Check the baseline repository metadata and try again.",
      },
    },
    {
      phase: "target inspection",
      expected: {
        code: "TARGET_INSPECTION_FAILED",
        message: "Zedbee could not inspect the staged snapshot.",
        remediation: "Check the staged repository metadata and try again.",
      },
    },
    {
      phase: "dispatch",
      expected: {
        code: "CHECK_DISPATCH_FAILED",
        message: "Zedbee could not dispatch the configured checks.",
        remediation:
          "Review the check diagnostics, run zedbee doctor, and retry.",
      },
    },
  ])("reports a safe $phase diagnostic", async ({ phase, expected }) => {
    const calls: string[] = [];
    const deps = dependencies(calls, {
      ...(phase === "configuration"
        ? {
            loadIndexConfig: async () =>
              parseConfigSource(
                '{"schemaVersion":2,"checks":{"lint":"private-token-123"}}',
                "/repo/.zedbeerc.jsonc",
              ),
          }
        : {}),
      ...(phase === "change discovery"
        ? {
            readIndexChangeSet: async () => {
              throw new Error("private-token-123");
            },
          }
        : {}),
      ...(phase === "unresolved merge entries"
        ? {
            buildIndexSnapshots: async () => {
              throw new SnapshotError("UNRESOLVED_INDEX", "private-token-123");
            },
          }
        : {}),
      ...(phase === "invalid index path"
        ? {
            buildIndexSnapshots: async () => {
              throw new SnapshotError(
                "INVALID_INDEX_PATH",
                "private-token-123 /outside/repository",
              );
            },
          }
        : {}),
      ...(phase === "snapshot construction"
        ? {
            buildIndexSnapshots: async () => {
              throw new Error("private-token-123");
            },
          }
        : {}),
      ...(phase === "baseline inspection"
        ? {
            inspectRepository: async () => {
              throw new Error("private-token-123");
            },
          }
        : {}),
      ...(phase === "target inspection"
        ? {
            inspectRepository: async (snapshotRoot: string) => {
              if (snapshotRoot.endsWith("target")) {
                throw new Error("private-token-123");
              }
              return {
                snapshotRoot,
                packageManager: "npm" as const,
                lockfiles: ["package-lock.json"],
                workspaces: [],
              };
            },
          }
        : {}),
      ...(phase === "dispatch"
        ? {
            dispatch: async () => {
              throw new Error("private-token-123");
            },
          }
        : {}),
    });

    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: deps,
    });

    expect(report.checks).toMatchObject([
      {
        checkId: "zedbee",
        status: "incomplete",
        error: expected,
      },
    ]);
    expect(report.presentationPolicy).toEqual({
      terminalFindingLimit: 25,
      temporaryReportMaxAge: "24h",
      persistSourceExcerpts: false,
      agentGuidance: EMPTY_AGENT_GUIDANCE,
    });
    expect(Object.isFrozen(report.presentationPolicy)).toBe(true);
    expect(JSON.stringify(report)).not.toContain("private-token-123");
  });

  it("publishes only documented result fields from an untrusted adapter", async () => {
    const calls: string[] = [];
    const events: ScanEvent[] = [];
    let unexpectedTargetReads = 0;
    const deps = dependencies(calls, {
      dispatch: dispatchChecks,
      adapters: [
        {
          id: "formatting",
          output: "attributed-result",
          inspect: async () => ({
            applies: true,
            executionClass: "lightweight",
            requiresBaseline: false,
            targets: [
              {
                id: "workspace",
                kind: "workspace",
                relativeRoot: ".",
                adapterTargetSecret: "must not escape",
                get unexpectedTarget() {
                  unexpectedTargetReads += 1;
                  throw new Error("must not be read");
                },
              } as unknown as import("../../../../src/core/catalog/check-target.js").CheckTarget,
            ],
          }),
          check: async () => ({
            checkId: "adapter-controlled",
            status: "completed",
            durationMs: 999,
            findings: [
              {
                id: "formatting:value.ts:1",
                check: "formatting",
                rule: "prettier",
                severity: "info",
                message: "Format value.ts",
                location: {
                  file: "value.ts",
                  startLine: 1,
                  unexpectedLocation: "must not escape",
                },
                remediation: "Run the formatter",
                attribution: {
                  kind: "range-overlap",
                  staged: true,
                  evidence: ["value.ts:1"],
                  unexpectedAttribution: "must not escape",
                },
                unexpectedFinding: "must not escape",
              },
            ],
            error: {
              code: "IGNORED_FOR_COMPLETED_RESULT",
              message: "public error fields remain explicit",
              unexpectedError: "must not escape",
            },
            policy: { severity: "off" },
            targetPolicy: { severity: "off" },
            unexpectedResult: "must not escape",
          }),
        },
      ],
    });

    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: deps,
      onEvent: (event) => events.push(event),
    });
    const completedEvent = events.find(
      (event): event is Extract<ScanEvent, { type: "check-completed" }> =>
        event.type === "check-completed",
    );

    expect(completedEvent).toBeDefined();
    expect(unexpectedTargetReads).toBe(0);
    expect(Object.keys(completedEvent!.result)).toEqual([
      "checkId",
      "target",
      "status",
      "durationMs",
      "findings",
      "error",
    ]);
    expect(Object.keys(completedEvent!.result.findings[0]!)).toEqual([
      "id",
      "check",
      "rule",
      "severity",
      "message",
      "location",
      "remediation",
      "attribution",
    ]);
    expect(Object.keys(completedEvent!.result.findings[0]!.location!)).toEqual([
      "file",
      "startLine",
    ]);
    expect(
      Object.keys(completedEvent!.result.findings[0]!.attribution),
    ).toEqual(["kind", "staged", "evidence"]);
    expect(Object.keys(completedEvent!.result.error!)).toEqual([
      "code",
      "message",
    ]);

    const serialized = JSON.parse(JSON.stringify(report)) as {
      checks: Array<
        Record<string, unknown> & { findings: Record<string, unknown>[] }
      >;
      summary: { findings: Record<string, unknown>[] };
    };
    expect(Object.keys(serialized.checks[0]!)).toEqual([
      "checkId",
      "target",
      "status",
      "durationMs",
      "findings",
      "error",
    ]);
    expect(Object.keys(serialized.checks[0]!.findings[0]!)).toEqual([
      "id",
      "check",
      "rule",
      "severity",
      "message",
      "location",
      "remediation",
      "attribution",
    ]);
    expect(Object.keys(serialized.summary.findings[0]!)).toEqual([
      "id",
      "check",
      "rule",
      "severity",
      "message",
      "location",
      "remediation",
      "attribution",
    ]);
    expect(serialized.checks[0]).toMatchObject({
      checkId: "formatting",
      target: "workspace",
      findings: [{ severity: "error" }],
    });
    expect(
      JSON.stringify({
        completedEvent,
        checks: report.checks,
        summary: report.summary,
      }),
    ).not.toMatch(/policy|unexpected/i);
  });

  it("returns one sanitized incomplete result and cleans snapshots when inspection fails", async () => {
    const calls: string[] = [];
    const deps = dependencies(calls, {
      inspectRepository: async (snapshotRoot) => {
        calls.push(`inspect ${snapshotRoot}`);
        throw new Error(`sensitive inspection failure in ${snapshotRoot}`);
      },
      dispatch: async () => {
        throw new Error("checks must not be dispatched");
      },
    });

    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: deps,
    });

    expect(calls).toEqual([
      "load config",
      "read staged changes",
      "build snapshots",
      "inspect /tmp/baseline",
      "inspect /tmp/target",
      "clean snapshots",
    ]);
    expect(report).toMatchObject({
      outcome: "incomplete",
      exitCode: 2,
      checks: [
        {
          checkId: "zedbee",
          status: "incomplete",
          error: {
            code: "BASELINE_INSPECTION_FAILED",
            message: "Zedbee could not inspect the baseline snapshot.",
          },
        },
      ],
    });
    expect(JSON.stringify(report)).not.toContain("sensitive");
    expect(JSON.stringify(report)).not.toContain("/tmp/baseline");
  });

  it("returns incomplete when staged change discovery fails before snapshots exist", async () => {
    const calls: string[] = [];
    const deps = dependencies(calls, {
      readIndexChangeSet: async () => {
        calls.push("read staged changes");
        throw new Error("sensitive diff failure");
      },
    });

    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: deps,
    });

    expect(report).toMatchObject({ outcome: "incomplete", exitCode: 2 });
    expect(calls).toEqual(["load config", "read staged changes"]);
    expect(JSON.stringify(report)).not.toContain("sensitive");
  });
});
