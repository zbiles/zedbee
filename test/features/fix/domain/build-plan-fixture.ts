import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import type { CheckExecutionResult } from "../../../../src/core/checks/contract/adapter.js";
import type { ResolvedConfig } from "../../../../src/core/configuration/resolved-config.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import type { CheckResult } from "../../../../src/core/findings/types.js";
import type { ChangeSet } from "../../../../src/core/git/change-set.js";
import { GitClient } from "../../../../src/core/git/client.js";
import type { SnapshotPair } from "../../../../src/core/git/snapshot/pair.js";
import type { RepositoryInspection } from "../../../../src/core/project/types.js";
import type { BuildFixPlanDependencies } from "../../../../src/features/fix/domain/build-plan.js";
import { removedAfterEach } from "../../../helpers/removed-after-each.js";

const directories = removedAfterEach();

export const config: ResolvedConfig = resolveConfig({
  schemaVersion: 2,
  profile: "recommended",
  checks: {
    formatting: "error",
    lint: "error",
    reactCorrectness: "warn",
  },
});

export const changeSet: ChangeSet = {
  files: new Map([
    [
      "src/value.ts",
      {
        path: "src/value.ts",
        status: "modified",
        addedRanges: [{ start: 1, end: 1 }],
      },
    ],
  ]),
  isEmpty: false,
  containsAddedLine: () => true,
};

export const inspection = (snapshotRoot: string): RepositoryInspection => ({
  snapshotRoot,
  packageManager: "npm",
  lockfiles: [],
  workspaces: [
    {
      relativeRoot: ".",
      manifestPath: "package.json",
      sourceFiles: ["src/value.ts"],
      tsconfigPaths: [],
      environments: ["typescript"],
      dependencyDeclarations: [],
    },
  ],
});

export const completed: CheckResult = {
  checkId: "lint",
  target: ".",
  status: "completed",
  durationMs: 1,
  findings: [],
};

export async function fixture(): Promise<{
  root: string;
  target: string;
  baseline: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "zedbee-fix-plan-test-"));
  directories.push(root);
  const target = join(root, "target");
  const baseline = join(root, "baseline");
  await Promise.all([
    mkdir(join(root, "src"), { recursive: true }),
    mkdir(target),
    mkdir(baseline),
  ]);
  await writeFile(join(root, "src", "value.ts"), "const answer=42\n");
  return { root, target, baseline };
}

export function planDependencies(
  fixture: { root: string; target: string; baseline: string },
  calls: string[],
  overrides: Partial<BuildFixPlanDependencies> = {},
): BuildFixPlanDependencies {
  const snapshots: SnapshotPair = {
    baselineDir: fixture.baseline,
    targetDir: fixture.target,
    baselineRef: "HEAD",
    targetRef: "index",
    unsupportedEntries: [],
    cleanup: async () => {
      calls.push("cleanup");
    },
  };
  return {
    loadConfig: async () => config,
    createGitClient: (root) => new GitClient(root),
    readChangeSet: async () => changeSet,
    buildSnapshots: async () => snapshots,
    inspectRepository: async (snapshotRoot) => inspection(snapshotRoot),
    dispatch: async (_adapters, context, options) => {
      expect(options?.collectFixes).toBe(true);
      expect(options?.cache).toBeUndefined();
      expect(context.config).toBe(config);
      return [
        {
          result: completed,
          policy: config.checks.lint,
          target: { id: ".", kind: "repository", relativeRoot: "." },
          policyForFile: (checkId, _path) => config.checks[checkId],
          fixCandidates: [
            {
              kind: "exact-file",
              checkId: "lint",
              file: "src/value.ts",
              baseSource: "const answer=42\n",
              edits: [
                {
                  findingId: "lint-finding",
                  severity: "error",
                  start: 6,
                  end: 12,
                  replacement: "result",
                },
              ],
            },
          ],
        } satisfies CheckExecutionResult,
      ];
    },
    evaluate: () => ({
      exitCode: 0,
      outcome: "pass",
      results: [completed],
      summary: {
        passed: 1,
        warnings: 0,
        failed: 0,
        incomplete: 0,
        findings: [],
      },
    }),
    adapters: [
      { id: "formatting" } as never,
      { id: "lint" } as never,
      { id: "reactCorrectness" } as never,
      { id: "types" } as never,
    ],
    changedWorkingFiles: () => Promise.resolve(new Set()),
    ...overrides,
  };
}
