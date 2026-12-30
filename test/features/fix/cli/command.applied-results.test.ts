import { describe, expect, it, vi } from "vitest";
import {
  FixApplyCleanupError,
  FixApplyInterruptedError,
} from "../../../../src/features/fix/domain/apply-errors.js";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  retainCleanupFailure,
  AnalysisSessionCleanupError,
} from "../../../../src/features/check-engine/data/runner/cleanup-failure.js";
import * as commandExecutor from "../../../../src/features/service/domain/command-executor.js";
import { executeFixCommand } from "../../../../src/features/fix/cli/command.js";
import {
  plan,
  io,
  applicablePlan,
  dependencies,
  hostilePlan,
  partialPlan,
  expectPublicPlan,
  base,
} from "./command-fixture.js";
import { stripAnsi } from "../../../helpers/terminal-frame.js";

describe("executeFixCommand", () => {
  it("reports committed progress in JSON when cancelled after publication", async () => {
    const deps = dependencies();
    const controller = new AbortController();
    deps.applyFixPlan = async () => {
      controller.abort();
      throw new FixApplyInterruptedError({
        exitCode: 1,
        appliedFixes: 1,
        changedFiles: ["src/value.ts"],
        unchangedFiles: [],
        issues: [],
      });
    };
    const output = io();
    expect(
      await executeFixCommand(
        {
          cwd: "/repo",
          yes: true,
          format: "json",
          color: false,
          animations: false,
          signal: controller.signal,
        },
        output,
        deps,
      ),
    ).toBe(2);
    expect(JSON.parse(output.stdout.join(""))).toMatchObject({
      interrupted: true,
      exitCode: 2,
      result: { changedFiles: ["src/value.ts"], appliedFixes: 1 },
    });
    expect(output.stderr.join("")).toContain("interrupted");
  });

  it("retains applied progress when the command-owned executor cannot close", async () => {
    const executor = vi
      .spyOn(commandExecutor, "createCommandExecutor")
      .mockReturnValue({
        async openSession() {
          throw new Error("unused");
        },
        async close() {
          throw new AnalysisSessionCleanupError();
        },
      });
    const deps = dependencies();
    deps.applyFixPlan = async () => ({
      exitCode: 0,
      appliedFixes: 1,
      changedFiles: ["src/value.ts"],
      unchangedFiles: [],
      issues: [],
    });
    const output = io();
    try {
      expect(
        await executeFixCommand(
          {
            cwd: "/repo",
            yes: true,
            format: "json",
            color: false,
            animations: false,
          },
          output,
          deps,
        ),
      ).toBe(2);
      expect(JSON.parse(output.stdout.join(""))).toMatchObject({
        exitCode: 2,
        result: { changedFiles: ["src/value.ts"], appliedFixes: 1 },
        cleanupFailure: { code: "SNAPSHOT_CLEANUP_FAILED" },
      });
      expect(
        output.stderr.join("").match(/SNAPSHOT CLEANUP FAILED/gu),
      ).toHaveLength(1);
    } finally {
      executor.mockRestore();
    }
  });

  it.each(["json", "text"] as const)(
    "exposes a validated retained snapshot path in %s output",
    async (format) => {
      const temporaryPath = await mkdtemp(
        join(tmpdir(), "zedbee-snapshot-command-"),
      );
      const canonicalPath = await realpath(temporaryPath);
      try {
        const deps = dependencies();
        const reason = new Error("private cancellation reason");
        const controller = new AbortController();
        deps.applyFixPlan = async () => {
          controller.abort(reason);
          throw retainCleanupFailure(
            reason,
            new FixApplyCleanupError(
              temporaryPath,
              {
                exitCode: 0,
                appliedFixes: 1,
                changedFiles: ["src/value.ts"],
                unchangedFiles: [],
                issues: [],
              },
              reason,
            ),
          );
        };
        const output = io();
        expect(
          await executeFixCommand(
            {
              cwd: "/repo",
              yes: true,
              format,
              color: false,
              animations: false,
              signal: controller.signal,
            },
            output,
            deps,
          ),
        ).toBe(2);
        expect(output.stderr.join("")).toContain(JSON.stringify(canonicalPath));
        expect(output.stderr.join("")).toContain("interrupted");
        expect(output.stdout.join("") + output.stderr.join("")).not.toContain(
          "private cancellation",
        );
        if (format === "json") {
          const result = JSON.parse(output.stdout.join(""));
          expect(result.exitCode).toBe(2);
          expect(result.cleanupFailure.path).toBe(canonicalPath);
          expect(result.result.changedFiles).toEqual(["src/value.ts"]);
        } else expect(output.stdout.join("")).toContain("Applied fixes: 1");
      } finally {
        await rm(temporaryPath, { recursive: true, force: true });
      }
    },
  );

  it("omits an unvalidated cleanup path from command output", async () => {
    const deps = dependencies();
    deps.applyFixPlan = async () => {
      throw new FixApplyCleanupError(
        "/private-not-a-managed-snapshot/private-source",
        {
          exitCode: 0,
          appliedFixes: 0,
          changedFiles: [],
          unchangedFiles: [],
          issues: [],
        },
      );
    };
    const output = io();
    expect(
      await executeFixCommand(
        {
          cwd: "/repo",
          yes: true,
          format: "json",
          color: false,
          animations: false,
        },
        output,
        deps,
      ),
    ).toBe(2);
    expect(
      JSON.parse(output.stdout.join("")).cleanupFailure,
    ).not.toHaveProperty("path");
    expect(output.stdout.join("") + output.stderr.join("")).not.toContain(
      "private-source",
    );
  });

  it("reports completed fixes and a nonzero JSON outcome when apply cleanup fails", async () => {
    const deps = dependencies();
    deps.applyFixPlan = async () => {
      throw new FixApplyCleanupError(undefined, {
        exitCode: 1,
        appliedFixes: 1,
        changedFiles: ["src/value.ts"],
        unchangedFiles: ["src/bad.ts"],
        issues: [
          {
            kind: "format",
            file: "src/bad.ts",
            checkIds: ["formatting"],
            message: "Could not format file.",
            remediation: "Review the formatting error.",
          },
        ],
      });
    };
    const output = io();
    const summary: Record<string, unknown> = {};
    const exit = await executeFixCommand(
      {
        cwd: "/repo",
        yes: true,
        format: "json",
        color: false,
        animations: false,
        telemetrySummary(value) {
          Object.assign(summary, value);
        },
      },
      output,
      deps,
    );
    expect(exit).toBe(2);
    const result = JSON.parse(output.stdout.join(""));
    expect(result.exitCode).toBe(2);
    expect(result.applied).toBe(true);
    expect(result.result.changedFiles).toEqual(["src/value.ts"]);
    expect(result.result.issues[0].kind).toBe("format");
    expect(result.cleanupFailure.code).toBe("SNAPSHOT_CLEANUP_FAILED");
    expect(output.stderr.join("")).toContain("SNAPSHOT CLEANUP FAILED");
    expect(summary.applied_count).toBe(1);
    expect(summary).not.toHaveProperty("outcome");
  });

  it("previews and applies trustworthy fixes when another selected check is incomplete", async () => {
    const terminal = io(true);
    const deps = dependencies(partialPlan());
    deps.applyFixPlan = vi.fn(async () => ({
      exitCode: 0 as const,
      appliedFixes: 1,
      changedFiles: ["src/value.ts"],
      unchangedFiles: [],
      issues: [],
    }));

    await expect(executeFixCommand(base, terminal, deps)).resolves.toBe(1);

    expect(deps.confirm).toHaveBeenCalledOnce();
    expect(deps.applyFixPlan).toHaveBeenCalledOnce();
    const output = stripAnsi(terminal.stdout.join(""));
    expect(output).toContain("Zedbee managed fixes partially applied.");
    expect(output).toContain("formatting: READY — 1 fix found in plan");
    expect(output).toContain("lint: INCOMPLETE");
    expect(output).toContain("TYPED LINT ANALYSIS FAILED");
    expect(output).toContain("src/value.ts");
    expect(output).toContain("Correct the TypeScript project setup");
    expect(output).toContain(
      "reactCorrectness: NOT APPLICABLE — No React renderer detected",
    );
  });

  it("explains a no-op apply when the planned fixes are already in the working tree", async () => {
    const terminal = io(false);
    const deps = dependencies(partialPlan());
    deps.applyFixPlan = vi.fn(async () => ({
      exitCode: 0 as const,
      appliedFixes: 0,
      changedFiles: [],
      unchangedFiles: ["src/value.ts"],
      issues: [],
    }));

    await expect(
      executeFixCommand({ ...base, yes: true }, terminal, deps),
    ).resolves.toBe(1);

    const output = terminal.stdout.join("");
    expect(output).toContain(
      "Zedbee managed fixes are already present in the working tree.",
    );
    expect(output).toContain("Already fixed files: 1");
    expect(output).toContain("Unresolved files: 0");
    expect(output).toContain("formatting: READY — 1 fix found in plan");
    expect(output).not.toContain("formatting: READY — 1 fix available");
    expect(output).not.toContain("Zedbee managed fixes partially applied.");
  });

  it("applies trustworthy partial fixes with --yes but preserves the incomplete exit", async () => {
    const terminal = io(false);
    const deps = dependencies(partialPlan());

    await expect(
      executeFixCommand({ ...base, yes: true }, terminal, deps),
    ).resolves.toBe(1);

    expect(deps.confirm).not.toHaveBeenCalled();
    expect(deps.applyFixPlan).toHaveBeenCalledOnce();
  });

  it("reconciles multi-edit and formatting action counts in text and complete JSON", async () => {
    const prepared = plan({
      summary: { fixes: 3, files: 1, blocking: 1, warnings: 2, skipped: 0 },
      files: [
        {
          path: "src/value.ts",
          fixes: 3,
          applicableFixes: 3,
          skippedFixes: 0,
          status: "applicable",
          reasons: [],
          hasUnstagedChanges: false,
        },
      ],
      items: [
        {
          checkId: "lint",
          file: "src/value.ts",
          findingIds: ["lint-error", "lint-warning"],
          scope: "finding",
          fixes: 2,
          blocking: 1,
          warnings: 1,
          status: "applicable",
        },
        {
          checkId: "formatting",
          file: "src/value.ts",
          findingIds: ["format-warning", "lint-error", "lint-warning"],
          scope: "working-file",
          fixes: 1,
          blocking: 0,
          warnings: 1,
          status: "applicable",
        },
      ],
    });
    const textTerminal = io(false);
    await executeFixCommand(base, textTerminal, dependencies(prepared));
    const textOutput = textTerminal.stdout.join("");

    expect(textOutput).toContain("3 fixes across 1 file");
    expect(textOutput).toContain('lint: "src/value.ts" (finding, 2 fixes)');
    expect(textOutput).toContain(
      'formatting: "src/value.ts" (working-file, 1 fix)',
    );
    expect(textOutput).not.toContain("1 fixes");

    const jsonTerminal = io(false);
    await executeFixCommand(
      { ...base, format: "json" },
      jsonTerminal,
      dependencies(prepared),
    );
    const { plan: output } = JSON.parse(jsonTerminal.stdout.join("")) as {
      plan: {
        summary: { fixes: number; blocking: number; warnings: number };
        files: Array<{ fixes: number }>;
        items: Array<{ checkId: string; fixes: number }>;
      };
    };
    expect(output.summary).toMatchObject({
      fixes: 3,
      blocking: 1,
      warnings: 2,
    });
    expect(output.items).toEqual([
      expect.objectContaining({ checkId: "lint", fixes: 2 }),
      expect.objectContaining({ checkId: "formatting", fixes: 1 }),
    ]);
    expect(output.items.reduce((total, item) => total + item.fixes, 0)).toBe(3);
    expect(output.files[0]?.fixes).toBe(3);
  });

  it("returns a JSON apply result and preserves partial success", async () => {
    const terminal = io(false);
    const deps = dependencies();
    deps.applyFixPlan = vi.fn(async () => ({
      exitCode: 1 as const,
      appliedFixes: 1,
      changedFiles: ["src/value.ts"],
      unchangedFiles: ["src/other.ts"],
      issues: [
        {
          kind: "stale" as const,
          file: "src/other.ts",
          checkIds: ["lint" as const],
          message: "The working file changed after Zedbee previewed it.",
          remediation: "Build a fresh fix plan and try again.",
        },
      ],
    }));

    await expect(
      executeFixCommand({ ...base, yes: true, format: "json" }, terminal, deps),
    ).resolves.toBe(1);
    expect(JSON.parse(terminal.stdout.join(""))).toMatchObject({
      applied: true,
      result: { appliedFixes: 1, unchangedFiles: ["src/other.ts"] },
    });
  });

  it.each([
    ["interactive approval", true],
    ["--yes", false],
  ])(
    "keeps provider status and the review-stage-rescan next step after %s",
    async (_route, tty) => {
      const terminal = io(tty);
      const providerChecks = partialPlan().publicPlan.checks!;
      const deps = dependencies(
        plan({
          checks: providerChecks,
          files: applicablePlan().publicPlan.files,
          items: applicablePlan().publicPlan.items,
          summary: {
            fixes: 3,
            files: 2,
            blocking: 2,
            warnings: 1,
            skipped: 1,
          },
        }),
      );
      deps.applyFixPlan = vi.fn(async () => ({
        exitCode: 1 as const,
        appliedFixes: 2,
        changedFiles: ["src/value.ts"],
        unchangedFiles: ["src/other.ts"],
        issues: [
          {
            kind: "conflict" as const,
            file: "src/other.ts",
            checkIds: ["lint" as const],
            message: "Working changes overlap a managed exact fix.",
            remediation: "Resolve the overlapping edit and build a fresh plan.",
          },
        ],
      }));

      await expect(
        executeFixCommand({ ...base, yes: !tty }, terminal, deps),
      ).resolves.toBe(1);

      const output = stripAnsi(terminal.stdout.join(""));
      expect(output).not.toContain("Plan findings:");
      expect(output).toContain("Unresolved files: 1\n\n");
      expect(output).toContain("lint: INCOMPLETE");
      expect(output).toContain(
        "Next step: Review Zedbee's changes, stage the ones you want to keep, then run zedbee scan to verify the updated staged code and identify remaining findings.",
      );
      expect(output).toContain("Working changes overlap a managed exact fix.");
    },
  );

  it("projects only approved public fields in a hostile applied JSON result", async () => {
    const terminal = io(false);
    const deps = dependencies(hostilePlan());
    deps.applyFixPlan = vi.fn(async () => ({
      exitCode: 0 as const,
      appliedFixes: 1,
      changedFiles: ["src/value.ts"],
      unchangedFiles: [],
      issues: [],
    }));

    await expect(
      executeFixCommand({ ...base, yes: true, format: "json" }, terminal, deps),
    ).resolves.toBe(0);

    expectPublicPlan(JSON.parse(terminal.stdout.join("")), true, {
      exitCode: 0,
      appliedFixes: 1,
      changedFiles: ["src/value.ts"],
      unchangedFiles: [],
      issues: [],
    });
  });
});
