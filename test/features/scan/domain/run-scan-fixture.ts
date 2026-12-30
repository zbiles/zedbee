import type { CheckResult } from "../../../../src/core/findings/types.js";
import type { ResolvedConfig } from "../../../../src/core/configuration/resolved-config.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import type { GitClient } from "../../../../src/core/git/client.js";
import type { ChangeSet } from "../../../../src/core/git/change-set.js";
import type { SnapshotPair } from "../../../../src/core/git/snapshot/pair.js";
import type { RepositoryInspection } from "../../../../src/core/project/types.js";
import { evaluatePolicy } from "../../../../src/features/scan/domain/policy.js";
import { runScan as runScanProduct } from "../../../../src/features/scan/domain/run-scan.js";
import type { RunScanDependencies } from "../../../../src/features/scan/domain/run-scan-options.js";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-engine/data/runner/executor.js";

// These reporting/preparation fixtures inject synthetic snapshot paths. Their
// execution boundary deliberately skips source capture; real source epochs and
// executor ownership are covered by analysis-session and API lifecycle tests.
export async function runScan(options: Parameters<typeof runScanProduct>[0]) {
  const executor = createLocalAnalyzerExecutor();
  try {
    return await runScanProduct({
      ...options,
      executor: {
        openSession: () => executor.openSession(),
        close: () => executor.close(),
      },
    });
  } finally {
    await executor.close();
  }
}

export const config: ResolvedConfig = resolveConfig({
  schemaVersion: 2,
  profile: "recommended",
  checks: { formatting: "error" },
});

export const nonEmptyChangeSet: ChangeSet = {
  files: new Map([
    [
      "value.ts",
      {
        path: "value.ts",
        status: "modified",
        addedRanges: [{ start: 1, end: 1 }],
      },
    ],
  ]),
  isEmpty: false,
  containsAddedLine: () => true,
};

export const emptyChangeSet: ChangeSet = {
  files: new Map(),
  isEmpty: true,
  containsAddedLine: () => false,
};

export function addedChangeSet(...paths: readonly string[]): ChangeSet {
  return {
    files: new Map(
      paths.map((path) => [
        path,
        {
          path,
          status: "added" as const,
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    ),
    isEmpty: paths.length === 0,
    containsAddedLine: (file, line) => paths.includes(file) && line === 1,
  };
}

export const passing: CheckResult = {
  checkId: "formatting",
  status: "completed",
  durationMs: 2,
  findings: [],
};

export const blocking: CheckResult = {
  checkId: "lint",
  status: "completed",
  durationMs: 3,
  findings: [
    {
      id: "lint:value.ts:1",
      check: "lint",
      rule: "no-debugger",
      severity: "error",
      message: "Remove debugger",
      location: { file: "value.ts", startLine: 1 },
      attribution: {
        kind: "range-overlap",
        staged: true,
        evidence: ["value.ts:1"],
      },
    },
  ],
};

export function dependencies(
  calls: string[],
  overrides: Partial<RunScanDependencies> = {},
): RunScanDependencies {
  const snapshots: SnapshotPair = {
    baselineDir: "/tmp/baseline",
    targetDir: "/tmp/target",
    baselineRef: "HEAD",
    targetRef: "index",
    unsupportedEntries: [],
    cleanup: async () => {
      calls.push("clean snapshots");
    },
  };
  const inspection = (snapshotRoot: string): RepositoryInspection => ({
    snapshotRoot,
    packageManager: "npm",
    lockfiles: ["package-lock.json"],
    workspaces: [
      {
        relativeRoot: ".",
        manifestPath: "package.json",
        sourceFiles: ["value.ts"],
        tsconfigPaths: [],
        environments: ["javascript", "typescript"],
        dependencyDeclarations: [],
      },
    ],
  });
  let tick = 0;
  return {
    resolveBaseComparison: async () => {
      throw new Error("base resolution must be explicitly configured");
    },
    loadIndexConfig: async () => {
      calls.push("load config");
      return config;
    },
    loadCommitConfig: async () => {
      throw new Error("commit config must be explicitly configured");
    },
    createGitClient: () => ({}) as GitClient,
    readIndexChangeSet: async () => {
      calls.push("read staged changes");
      return nonEmptyChangeSet;
    },
    readCommitChangeSet: async () => {
      throw new Error("commit changes must be explicitly configured");
    },
    buildIndexSnapshots: async () => {
      calls.push("build snapshots");
      return snapshots;
    },
    buildCommitSnapshots: async () => {
      throw new Error("commit snapshots must be explicitly configured");
    },
    inspectRepository: async (snapshotRoot) => {
      calls.push(`inspect ${snapshotRoot}`);
      return inspection(snapshotRoot);
    },
    baselineForEmptyChange: async () => "HEAD",
    dispatch: async () => {
      calls.push("dispatch checks");
      return [
        {
          result: passing,
          policy: Object.freeze({ ...config.checks.formatting }),
        },
      ];
    },
    evaluate: (results, resolvedConfig) => {
      calls.push("evaluate policy");
      return evaluatePolicy(results, resolvedConfig);
    },
    adapters: [],
    now: () => new Date("2026-08-15T00:00:00.000Z"),
    clock: () => tick++,
    ...overrides,
  };
}
