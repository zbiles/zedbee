import { describe, expect, it } from "vitest";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import type { SnapshotPair } from "../../../../src/core/git/snapshot/pair.js";
import { dispatchChecks } from "../../../../src/features/check-engine/domain/dispatch/dispatcher.js";
import { DEFAULT_CHECK_ADAPTERS } from "../../../../src/features/check-engine/domain/descriptors.js";
import type { RunScanDependencies } from "../../../../src/features/scan/domain/run-scan-options.js";
import {
  runScan,
  config,
  nonEmptyChangeSet,
  emptyChangeSet,
  addedChangeSet,
  passing,
  dependencies,
} from "./run-scan-fixture.js";

describe("runScan", () => {
  it("uses only index source operations when no base is requested", async () => {
    const calls: string[] = [];
    const indexSnapshots: SnapshotPair = {
      baselineDir: "/tmp/baseline",
      targetDir: "/tmp/target",
      baselineRef: "HEAD",
      targetRef: "index",
      unsupportedEntries: [],
      cleanup: async () => {
        calls.push("clean snapshots");
      },
    };
    const deps = {
      ...dependencies(calls),
      resolveBaseComparison: async () => {
        throw new Error("base resolution must not be called");
      },
      loadIndexConfig: async () => {
        calls.push("load index config");
        return config;
      },
      loadCommitConfig: async () => {
        throw new Error("commit config must not be called");
      },
      readIndexChangeSet: async () => {
        calls.push("read index changes");
        return nonEmptyChangeSet;
      },
      readCommitChangeSet: async () => {
        throw new Error("commit changes must not be called");
      },
      buildIndexSnapshots: async () => {
        calls.push("build index snapshots");
        return indexSnapshots;
      },
      buildCommitSnapshots: async () => {
        throw new Error("commit snapshots must not be called");
      },
    } satisfies RunScanDependencies;

    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: deps,
    });

    expect(report).toMatchObject({
      outcome: "pass",
      mode: "index",
      baseline: "HEAD",
      target: "index",
      changedFileCount: 1,
    });
    expect(calls).toEqual([
      "load index config",
      "read index changes",
      "build index snapshots",
      "inspect /tmp/baseline",
      "inspect /tmp/target",
      "dispatch checks",
      "evaluate policy",
      "clean snapshots",
    ]);
  });

  it("publishes the managed adapters in deterministic check order", () => {
    expect(DEFAULT_CHECK_ADAPTERS.map(({ id }) => id)).toEqual([
      "formatting",
      "lint",
      "types",
      "cyclomaticComplexity",
      "readabilityComplexity",
      "structuralSecurity",
      "secrets",
      "duplication",
      "dependencyArchitecture",
      "deadCode",
      "reactCorrectness",
      "reactAccessibility",
      "vulnerabilities",
    ]);
  });

  it("persists network disclosures even without an external event observer", async () => {
    const calls: string[] = [];
    const deps = dependencies(calls, {
      dispatch: async (_adapters, _context, options) => {
        options?.onEvent?.({
          type: "network-disclosure",
          checkId: "vulnerabilities",
          target: ".",
          timestamp: 1,
          services: ["api.osv.dev"],
          metadata: [
            "package names",
            "exact versions",
            "ecosystem identifiers",
          ],
        });
        return [
          {
            result: passing,
            policy: Object.freeze({ ...config.checks.formatting }),
          },
        ];
      },
    });

    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: deps,
    });

    expect(report.networkDisclosures).toEqual([
      {
        checkId: "vulnerabilities",
        target: ".",
        services: ["api.osv.dev"],
        metadata: ["package names", "exact versions", "ecosystem identifiers"],
      },
    ]);
    expect(Object.isFrozen(report.networkDisclosures)).toBe(true);
  });

  it("blocks with a target error override even when the root check only warns", async () => {
    const calls: string[] = [];
    const targetConfig = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { formatting: "warn" },
      overrides: [{ files: ["apps/web/**"], checks: { formatting: "error" } }],
    });
    const deps = dependencies(calls, {
      loadIndexConfig: async () => targetConfig,
      readIndexChangeSet: async () => addedChangeSet("apps/web/value.ts"),
      inspectRepository: async (snapshotRoot) => ({
        snapshotRoot,
        packageManager: "npm",
        lockfiles: ["package-lock.json"],
        workspaces: [
          {
            relativeRoot: ".",
            manifestPath: "package.json",
            sourceFiles: [],
            tsconfigPaths: [],
            environments: ["javascript"],
            dependencyDeclarations: [],
          },
          {
            relativeRoot: "apps/web",
            manifestPath: "apps/web/package.json",
            sourceFiles: ["apps/web/value.ts"],
            tsconfigPaths: ["apps/web/tsconfig.json"],
            environments: ["javascript", "typescript"],
            dependencyDeclarations: [],
          },
        ],
      }),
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
              { id: "web-output", kind: "workspace", relativeRoot: "apps/web" },
            ],
          }),
          check: async () => ({
            checkId: "formatting",
            status: "completed",
            durationMs: 0,
            findings: [
              {
                id: "web-format",
                check: "formatting",
                rule: "prettier",
                severity: "info",
                message: "Format web file",
                location: { file: "apps/web/value.ts", startLine: 1 },
                attribution: {
                  kind: "range-overlap",
                  staged: true,
                  evidence: ["apps/web/value.ts:1"],
                },
              },
            ],
          }),
        },
      ],
    });

    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: deps,
    });

    expect(report).toMatchObject({
      outcome: "blocked",
      exitCode: 1,
      checks: [
        {
          checkId: "formatting",
          target: "web-output",
          findings: [{ severity: "error" }],
        },
      ],
    });
    expect(JSON.stringify(report)).not.toContain('"policy":');
  });

  it("retains a target incomplete result when the root check is off", async () => {
    const calls: string[] = [];
    const targetConfig = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { formatting: "off" },
      overrides: [{ files: ["apps/web/**"], checks: { formatting: "error" } }],
    });
    const deps = dependencies(calls, {
      loadIndexConfig: async () => targetConfig,
      readIndexChangeSet: async () => addedChangeSet("apps/web/value.ts"),
      inspectRepository: async (snapshotRoot) => ({
        snapshotRoot,
        packageManager: "npm",
        lockfiles: ["package-lock.json"],
        workspaces: [
          {
            relativeRoot: "apps/web",
            manifestPath: "apps/web/package.json",
            sourceFiles: ["apps/web/value.ts"],
            tsconfigPaths: [],
            environments: ["javascript", "typescript"],
            dependencyDeclarations: [],
          },
        ],
      }),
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
              { id: "web-output", kind: "workspace", relativeRoot: "apps/web" },
            ],
          }),
          check: async () => {
            throw new Error("sensitive engine error");
          },
        },
      ],
    });

    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: deps,
    });

    expect(report).toMatchObject({
      outcome: "incomplete",
      exitCode: 2,
      checks: [
        { checkId: "formatting", target: "web-output", status: "incomplete" },
      ],
    });
    expect(JSON.stringify(report)).not.toContain("sensitive");
    expect(JSON.stringify(report)).not.toContain('"policy":');
  });

  it("runs the complete pipeline and cleans before returning an immutable report", async () => {
    const calls: string[] = [];
    const privateConfigurationMarker = "private-config-marker-9283";
    const reportConfig = resolveConfig(
      {
        schemaVersion: 2,
        profile: "recommended",
        checks: {
          lint: {
            rules: {
              "no-console": ["warn", { allow: [privateConfigurationMarker] }],
            },
          },
        },
      },
      "/repo/private-zedbee-config.jsonc",
    );

    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: dependencies(calls, {
        loadIndexConfig: async () => {
          calls.push("load config");
          return reportConfig;
        },
      }),
    });
    calls.push("return report");

    expect(calls).toEqual([
      "load config",
      "read staged changes",
      "build snapshots",
      "inspect /tmp/baseline",
      "inspect /tmp/target",
      "dispatch checks",
      "evaluate policy",
      "clean snapshots",
      "return report",
    ]);
    expect(report).toMatchObject({
      outcome: "pass",
      exitCode: 0,
      repositoryRoot: "/repo",
      baseline: "HEAD",
      target: "index",
      startedAt: "2026-08-15T00:00:00.000Z",
      // The local recorder observes seven preparation phases using this fixture clock.
      durationMs: 8,
      summary: { passed: 1 },
      checks: [passing],
    });
    expect(Object.isFrozen(report)).toBe(true);
    expect(Object.isFrozen(report.checks)).toBe(true);
    expect(Object.isFrozen(report.summary.findings)).toBe(true);
    const rawKeys: string[] = [];
    const pending: object[] = [report];
    const visited = new Set<object>();
    while (pending.length > 0) {
      const value = pending.pop()!;
      if (visited.has(value)) continue;
      visited.add(value);
      for (const key of Reflect.ownKeys(value)) {
        expect(typeof key).toBe("string");
        if (typeof key !== "string") continue;
        rawKeys.push(key);
        const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
        expect("value" in descriptor).toBe(true);
        if (!("value" in descriptor)) continue;
        expect(typeof descriptor.value).not.toBe("function");
        if (typeof descriptor.value === "object" && descriptor.value !== null) {
          pending.push(descriptor.value);
        }
      }
    }
    for (const privateKey of [
      "config",
      "configPath",
      "configurationOrigins",
      "plugins",
      "rules",
      "settings",
    ]) {
      expect(rawKeys).not.toContain(privateKey);
    }
    expect(Object.keys(JSON.parse(JSON.stringify(report)))).toEqual([
      "outcome",
      "exitCode",
      "repositoryRoot",
      "mode",
      "baseline",
      "target",
      "changedFileCount",
      "changeSummary",
      "startedAt",
      "durationMs",
      "configuredPathExclusions",
      "appliedPathExclusions",
      "networkDisclosures",
      "presentationPolicy",
      "summary",
      "checks",
      "diagnostics",
    ]);
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(privateConfigurationMarker);
    expect(serialized).not.toContain("private-zedbee-config.jsonc");
    expect(serialized).not.toMatch(
      /configurationOrigins|configPath|"rules"|"settings"|"plugins?"|"functions?"/u,
    );
  });

  it("returns a successful no-op without creating snapshots for an empty index", async () => {
    const calls: string[] = [];
    const deps = dependencies(calls, {
      readIndexChangeSet: async () => {
        calls.push("read staged changes");
        return emptyChangeSet;
      },
      baselineForEmptyChange: async () => "HEAD",
      buildIndexSnapshots: async () => {
        throw new Error("snapshots must not be built");
      },
      dispatch: async () => {
        throw new Error("checks must not be dispatched");
      },
    });

    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: deps,
    });

    expect(calls).toEqual(["load config", "read staged changes"]);
    expect(report).toMatchObject({
      outcome: "pass",
      exitCode: 0,
      baseline: "HEAD",
      changedFileCount: 0,
      checks: [],
      summary: { passed: 0, warnings: 0, failed: 0, incomplete: 0 },
    });
  });
});
