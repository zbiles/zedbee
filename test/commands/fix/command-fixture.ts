import type { CommandIO } from "../../../src/commands/shared/command-io.js";
import { expect, vi } from "vitest";
import type { FixCommandDependencies } from "../../../src/commands/fix/run.js";
import type { PreparedFixPlan } from "../../../src/fixes/types.js";
import { FIXABLE_CHECK_IDS } from "../../../src/checks/results/fix-candidate.js";

export function plan(
  overrides: Partial<PreparedFixPlan["publicPlan"]> = {},
): PreparedFixPlan {
  return {
    repositoryRoot: "/repo",
    candidates: [],
    workingFiles: new Map(),
    temporaryReportMaxAgeMs: 86_400_000,
    publicPlan: {
      target: "index",
      selectedChecks: FIXABLE_CHECK_IDS,
      exitCode: 0,
      summary: { fixes: 0, files: 0, blocking: 0, warnings: 0, skipped: 0 },
      files: [],
      items: [],
      ...overrides,
    },
  };
}

export function io(
  tty = false,
): CommandIO & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdinIsTTY: tty,
    stdoutIsTTY: tty,
    width: 80,
    env: {},
    stdout,
    stderr,
    writeStdout: (value) => stdout.push(value),
    writeStderr: (value) => stderr.push(value),
  };
}

export function applicablePlan(): PreparedFixPlan {
  return plan({
    summary: { fixes: 1, files: 1, blocking: 1, warnings: 0, skipped: 0 },
    files: [
      {
        path: "src/value.ts",
        fixes: 1,
        hasUnstagedChanges: false,
      },
    ],
    items: [
      {
        checkId: "lint",
        file: "src/value.ts",
        findingIds: ["lint-1"],
        scope: "finding",
        fixes: 1,
        blocking: 1,
        warnings: 0,
      },
    ],
  });
}

export function dependencies(
  prepared = applicablePlan(),
): FixCommandDependencies {
  return {
    resolveRepositoryRoot: async () => "/repo",
    buildFixPlan: vi.fn(async () => prepared),
    applyFixPlan: vi.fn(async () => ({
      exitCode: 0 as const,
      appliedFixes: 0,
      changedFiles: [],
      unchangedFiles: [],
      issues: [],
    })),
    confirm: vi.fn(async () => true),
    store: { maintain: vi.fn(async () => ({ warnings: [] })) },
  };
}

export function hostilePlan(): PreparedFixPlan {
  const prepared = plan({
    summary: { fixes: 1, files: 1, blocking: 1, warnings: 0, skipped: 0 },
    files: [
      {
        path: "src/value.ts",
        fixes: 1,
        hasUnstagedChanges: false,
      },
    ],
    items: [
      {
        checkId: "lint",
        file: "src/value.ts",
        findingIds: ["lint-1"],
        scope: "finding",
        blocking: 1,
        warnings: 0,
      },
    ],
  });
  Object.assign(prepared.publicPlan, { repositoryRoot: "/private/repo" });
  Object.assign(prepared.publicPlan.summary, { baseSource: "private source" });
  Object.assign(prepared.publicPlan.files[0]!, { replacement: "private edit" });
  Object.assign(prepared.publicPlan.items[0]!, { repositoryRoot: "/private" });
  return prepared;
}

export function partialPlan(withFix = true): PreparedFixPlan {
  return plan({
    exitCode: 1,
    checks: [
      {
        checkId: "formatting",
        status: "completed",
        fixes: withFix ? 1 : 0,
        issues: [],
      },
      {
        checkId: "lint",
        status: "incomplete",
        fixes: 0,
        issues: [
          {
            code: "TYPED_LINT_ANALYSIS_FAILED",
            message: "Typed lint analysis could not inspect this file.",
            path: "src/value.ts",
            remediation:
              "Correct the TypeScript project setup and run Zedbee again.",
          },
        ],
      },
      {
        checkId: "reactCorrectness",
        status: "not-applicable",
        fixes: 0,
        issues: [],
        reason: "No React renderer detected",
      },
    ],
    summary: {
      fixes: withFix ? 1 : 0,
      files: withFix ? 1 : 0,
      blocking: withFix ? 1 : 0,
      warnings: 0,
      skipped: 0,
    },
    files: withFix
      ? [{ path: "src/value.ts", fixes: 1, hasUnstagedChanges: false }]
      : [],
    items: withFix
      ? [
          {
            checkId: "formatting",
            file: "src/value.ts",
            findingIds: ["format-1"],
            scope: "working-file",
            fixes: 1,
            blocking: 1,
            warnings: 0,
          },
        ]
      : [],
  });
}

export function expectPublicPlan(
  output: unknown,
  applied: boolean,
  result?: unknown,
): void {
  expect(output).toEqual({
    schemaVersion: 2,
    command: "fix",
    exitCode: 0,
    applied,
    plan: {
      target: "index",
      selectedChecks: [...FIXABLE_CHECK_IDS],
      exitCode: 0,
      summary: { fixes: 1, files: 1, blocking: 1, warnings: 0, skipped: 0 },
      files: [{ path: "src/value.ts", fixes: 1, hasUnstagedChanges: false }],
      items: [
        {
          checkId: "lint",
          file: "src/value.ts",
          findingIds: ["lint-1"],
          scope: "finding",
          blocking: 1,
          warnings: 0,
        },
      ],
    },
    ...(result === undefined ? {} : { result }),
  });
}

export const base = {
  cwd: "/repo",
  yes: false,
  format: "text" as const,
  color: true,
  animations: true,
};
