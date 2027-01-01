import { fixPlanFile, fixPlanItem } from "../../../helpers/fix-plan.js";
import { expect, vi } from "vitest";
import type { FixCommandDependencies } from "../../../../src/features/fix/cli/run.js";
import type { PreparedFixPlan } from "../../../../src/features/fix/contract/types.js";
import { FIXABLE_CHECK_IDS } from "../../../../src/core/catalog/fixable-checks.js";
import {
  captureCommandIO,
  type CapturedCommandIO,
} from "../../../helpers/command-io.js";

export function plan(
  overrides: Partial<PreparedFixPlan["publicPlan"]> = {},
): PreparedFixPlan {
  return {
    repositoryRoot: "/repo",
    candidates: [],
    workingFiles: new Map(),
    hasStagedChanges: true,
    temporaryReportMaxAgeMs: 86_400_000,
    publicPlan: {
      target: "index",
      selectedChecks: FIXABLE_CHECK_IDS,
      exitCode: 0,
      checks: [],
      summary: { fixes: 0, files: 0, blocking: 0, warnings: 0, skipped: 0 },
      files: [],
      items: [],
      ...overrides,
    },
  };
}

export function io(tty = false): CapturedCommandIO {
  return captureCommandIO({ stdinIsTTY: tty, stdoutIsTTY: tty });
}

export function applicablePlan(): PreparedFixPlan {
  return plan({
    summary: { fixes: 1, files: 1, blocking: 1, warnings: 0, skipped: 0 },
    files: [fixPlanFile({ path: "src/value.ts", fixes: 1 })],
    items: [
      fixPlanItem({
        file: "src/value.ts",
        findingIds: ["lint-1"],
        blocking: 1,
      }),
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
    files: [fixPlanFile({ path: "src/value.ts", fixes: 1 })],
    items: [
      fixPlanItem({
        file: "src/value.ts",
        findingIds: ["lint-1"],
        blocking: 1,
      }),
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
    files: withFix ? [fixPlanFile({ path: "src/value.ts", fixes: 1 })] : [],
    items: withFix
      ? [
          fixPlanItem({
            checkId: "formatting",
            file: "src/value.ts",
            findingIds: ["format-1"],
            scope: "working-file",
            blocking: 1,
          }),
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
      checks: [],
      summary: { fixes: 1, files: 1, blocking: 1, warnings: 0, skipped: 0 },
      files: [fixPlanFile({ path: "src/value.ts", fixes: 1 })],
      items: [
        fixPlanItem({
          file: "src/value.ts",
          findingIds: ["lint-1"],
          blocking: 1,
        }),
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
