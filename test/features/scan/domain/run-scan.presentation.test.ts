import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import type { CheckResult } from "../../../../src/core/findings/types.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { evaluatePolicy } from "../../../../src/features/analysis/domain/policy.js";
import { prepareTerminalPresentation } from "../../../../src/features/scan/domain/report/presentation.js";
import { EMPTY_AGENT_GUIDANCE } from "../../../../src/core/configuration/agent-guidance.js";
import type { TemporaryReportRequest } from "../../../../src/features/reports/data/temporary/common.js";
import type { TemporaryReportStore } from "../../../../src/features/reports/data/temporary/common.js";
import { runScan, config, blocking, dependencies } from "./run-scan-fixture.js";

describe("runScan", () => {
  it.each([
    {
      name: "documented defaults",
      reporting: undefined,
      reportingSurface: "text" as const,
      sourceExcerpts: undefined,
      expected: {
        terminalFindingLimit: 25,
        temporaryReportMaxAge: "24h",
        persistSourceExcerpts: false,
        agentGuidance: EMPTY_AGENT_GUIDANCE,
      },
    },
    {
      name: "always policy",
      reporting: {
        source: "always" as const,
        terminalFindingLimit: "all" as const,
        temporaryReportMaxAge: "7d",
      },
      reportingSurface: "json" as const,
      sourceExcerpts: undefined,
      expected: {
        terminalFindingLimit: "all" as const,
        temporaryReportMaxAge: "7d",
        persistSourceExcerpts: true,
        agentGuidance: EMPTY_AGENT_GUIDANCE,
      },
    },
    {
      name: "--source include over interactive",
      reporting: {
        source: "interactive" as const,
        terminalFindingLimit: 11,
        temporaryReportMaxAge: "3d",
      },
      reportingSurface: "text" as const,
      sourceExcerpts: "include" as const,
      expected: {
        terminalFindingLimit: 11,
        temporaryReportMaxAge: "3d",
        persistSourceExcerpts: true,
        agentGuidance: EMPTY_AGENT_GUIDANCE,
      },
    },
    {
      name: "--source omit over always",
      reporting: {
        source: "always" as const,
        terminalFindingLimit: 7,
        temporaryReportMaxAge: "2d",
      },
      reportingSurface: "ink" as const,
      sourceExcerpts: "exclude" as const,
      expected: {
        terminalFindingLimit: 7,
        temporaryReportMaxAge: "2d",
        persistSourceExcerpts: false,
        agentGuidance: EMPTY_AGENT_GUIDANCE,
      },
    },
  ])(
    "retains the resolved presentation policy for $name",
    async ({ reporting, reportingSurface, sourceExcerpts, expected }) => {
      const resolved = resolveConfig({
        schemaVersion: 2,
        profile: "recommended",
        ...(reporting === undefined ? {} : { reporting }),
      });
      const report = await runScan({
        repositoryRoot: "/repo",
        reportingSurface,
        ...(sourceExcerpts === undefined ? {} : { sourceExcerpts }),
        dependencies: dependencies([], {
          loadIndexConfig: async () => resolved,
        }),
      });

      expect(report.presentationPolicy).toEqual(expected);
      expect(Object.isFrozen(report.presentationPolicy)).toBe(true);
    },
  );

  it("retains resolved presentation policy on a fail-closed report", async () => {
    const resolved = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      reporting: {
        source: "always",
        terminalFindingLimit: "all",
        temporaryReportMaxAge: "8d",
      },
    });
    const report = await runScan({
      repositoryRoot: "/repo",
      reportingSurface: "sarif",
      dependencies: dependencies([], {
        loadIndexConfig: async () => resolved,
        dispatch: async () => {
          throw new Error("sensitive adapter failure");
        },
      }),
    });

    expect(report).toMatchObject({ outcome: "incomplete", exitCode: 2 });
    expect(report.presentationPolicy).toEqual({
      terminalFindingLimit: "all",
      temporaryReportMaxAge: "8d",
      persistSourceExcerpts: true,
      agentGuidance: EMPTY_AGENT_GUIDANCE,
    });
    expect(Object.isFrozen(report.presentationPolicy)).toBe(true);
  });

  it("enriches policy results before cleanup and keeps the summary aligned", async () => {
    const calls: string[] = [];
    const created = await mkdtemp(join(tmpdir(), "zedbee-snapshot-excerpts-"));
    const snapshotRoot = await realpath(created);
    const baselineDir = join(snapshotRoot, "baseline");
    const targetDir = join(snapshotRoot, "target");
    await mkdir(baselineDir);
    await mkdir(join(targetDir, "src"), { recursive: true });
    await writeFile(
      join(targetDir, "src/value.ts"),
      "one\ntwo\nthree\nexport const staged = true;\n",
    );
    onTestFinished(() => rm(snapshotRoot, { recursive: true, force: true }));

    const excerptConfig = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { lint: "error" },
      reporting: { source: "interactive" },
    });
    const deps = dependencies(calls, {
      loadIndexConfig: async () => {
        calls.push("load config");
        return excerptConfig;
      },
      buildIndexSnapshots: async () => {
        calls.push("build snapshots");
        return {
          baselineDir,
          targetDir,
          baselineRef: "HEAD",
          targetRef: "index",
          unsupportedEntries: [],
          cleanup: async () => {
            calls.push("clean snapshots");
            await rm(snapshotRoot, { recursive: true });
          },
        };
      },
      dispatch: async () => {
        calls.push("dispatch checks");
        return [
          {
            result: {
              ...blocking,
              findings: [
                {
                  ...blocking.findings[0]!,
                  location: { file: "src/value.ts", startLine: 4 },
                },
              ],
            },
            policy: Object.freeze({ ...excerptConfig.checks.lint }),
          },
        ];
      },
      evaluate: (results, resolvedConfig) => {
        calls.push("evaluate policy");
        return evaluatePolicy(results, resolvedConfig);
      },
    });

    const report = await runScan({
      repositoryRoot: "/repo",
      reportingSurface: "ink",
      dependencies: deps,
    });

    const expectedExcerpt = {
      line: 4,
      text: "export const staged = true;",
      redacted: false,
      truncated: false,
    };
    expect(report.checks[0]?.findings[0]?.sourceExcerpt).toEqual(
      expectedExcerpt,
    );
    expect(report.summary.findings[0]?.sourceExcerpt).toEqual(expectedExcerpt);
    expect(calls.indexOf("evaluate policy")).toBeLessThan(
      calls.indexOf("clean snapshots"),
    );
  });

  it("keeps default interactive source live but strips it from an overflow report", async () => {
    const created = await mkdtemp(join(tmpdir(), "zedbee-live-excerpts-"));
    const snapshotRoot = await realpath(created);
    const baselineDir = join(snapshotRoot, "baseline");
    const targetDir = join(snapshotRoot, "target");
    await mkdir(baselineDir);
    await mkdir(join(targetDir, "src"), { recursive: true });
    await writeFile(
      join(targetDir, "src/value.ts"),
      "one\ntwo\nthree\nexport const staged = true;\n",
    );
    onTestFinished(() => rm(snapshotRoot, { recursive: true, force: true }));

    const interactiveConfig = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { lint: "error" },
      reporting: { source: "interactive" },
    });
    const baseFinding = blocking.findings[0]!;
    const deps = dependencies([], {
      loadIndexConfig: async () => interactiveConfig,
      buildIndexSnapshots: async () => ({
        baselineDir,
        targetDir,
        baselineRef: "HEAD",
        targetRef: "index",
        unsupportedEntries: [],
        cleanup: async () => undefined,
      }),
      dispatch: async () => [
        {
          result: {
            ...blocking,
            findings: Array.from({ length: 26 }, (_, index) => ({
              ...baseFinding,
              id: `lint-${index}`,
              location: { file: "src/value.ts", startLine: 4 },
            })),
          },
          policy: Object.freeze({ ...interactiveConfig.checks.lint }),
        },
      ],
    });
    const report = await runScan({
      repositoryRoot: "/repo",
      reportingSurface: "ink",
      dependencies: deps,
    });
    let request: TemporaryReportRequest | undefined;
    const store: TemporaryReportStore = {
      async maintain(value) {
        request = value;
        return { reportPath: "/tmp/zedbee/complete.json", warnings: [] };
      },
    };

    const presentation = await prepareTerminalPresentation(report, {
      requestedFormat: "auto",
      selectedFormat: "ink",
      store,
    });

    expect(report.summary.findings[0]?.sourceExcerpt?.text).toBe(
      "export const staged = true;",
    );
    expect(report.presentationPolicy.persistSourceExcerpts).toBe(false);
    expect(request?.json).not.toContain("export const staged = true;");
    expect(presentation).toMatchObject({
      abbreviated: true,
      totalFindingCount: 26,
      reportPath: "/tmp/zedbee/complete.json",
    });
  });

  it("omits adapter excerpts from library reports without a surface", async () => {
    const resultWithExcerpt: CheckResult = {
      ...blocking,
      findings: [
        {
          ...blocking.findings[0]!,
          sourceExcerpt: {
            line: 1,
            text: "adapter-controlled source",
            redacted: false,
            truncated: false,
          },
        },
      ],
    };
    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: dependencies([], {
        dispatch: async () => [
          {
            result: resultWithExcerpt,
            policy: Object.freeze({ ...config.checks.lint }),
          },
        ],
      }),
    });

    expect(report.checks[0]?.findings[0]?.sourceExcerpt).toBeUndefined();
    expect(report.summary.findings[0]?.sourceExcerpt).toBeUndefined();
  });
});
