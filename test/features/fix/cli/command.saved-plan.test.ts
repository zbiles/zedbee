import { fixPlanFile, fixPlanItem } from "../../../helpers/fix-plan.js";
import { describe, expect, it, vi } from "vitest";
import { executeFixCommand } from "../../../../src/features/fix/cli/command.js";
import {
  plan,
  io,
  applicablePlan,
  dependencies,
  base,
} from "./command-fixture.js";

describe("executeFixCommand", () => {
  it("persists a complete source-free plan before the UI truncates its thirteenth file", async () => {
    const terminal = io(true);
    const deps = dependencies(
      plan({
        summary: { fixes: 13, files: 13, blocking: 0, warnings: 0, skipped: 0 },
        files: Array.from({ length: 13 }, (_, index) =>
          fixPlanFile({ path: `src/${index}.ts`, fixes: 1 }),
        ),
        items: Array.from({ length: 13 }, (_, index) =>
          fixPlanItem({
            checkId: "lint" as const,
            file: `src/${index}.ts`,
            findingIds: [`lint-${index}`],
            scope: "finding" as const,
          }),
        ),
      }),
    );
    deps.store = {
      maintain: vi.fn(async () => ({
        reportPath: "/tmp/zedbee/fix-plan.json",
        warnings: [],
      })),
    };

    await executeFixCommand(base, terminal, deps);

    expect(deps.store.maintain).toHaveBeenCalledWith(
      expect.objectContaining({
        json: expect.not.stringContaining("baseSource"),
      }),
    );
    expect(deps.confirm).toHaveBeenCalledWith(expect.any(Object), {
      width: 80,
      color: true,
      animations: true,
      reportPath: "/tmp/zedbee/fix-plan.json",
    });
  });

  it("does not advertise a report path after persistence fails for a thirteen-file prompt", async () => {
    const terminal = io(true);
    const deps = dependencies(
      plan({
        summary: { fixes: 13, files: 13, blocking: 0, warnings: 0, skipped: 0 },
        files: Array.from({ length: 13 }, (_, index) =>
          fixPlanFile({ path: `src/${index}.ts`, fixes: 1 }),
        ),
        items: Array.from({ length: 13 }, (_, index) =>
          fixPlanItem({
            checkId: "lint" as const,
            file: `src/${index}.ts`,
            findingIds: [`lint-${index}`],
            scope: "finding" as const,
          }),
        ),
      }),
    );
    deps.store = {
      maintain: vi.fn(async () => Promise.reject(new Error("disk full"))),
    };
    deps.confirm = vi.fn(async () => false);

    await expect(executeFixCommand(base, terminal, deps)).resolves.toBe(0);

    expect(deps.confirm).toHaveBeenCalledWith(expect.any(Object), {
      width: 80,
      color: true,
      animations: true,
    });
    expect(terminal.stdout.join("")).not.toContain("baseSource");
    expect(terminal.stdout.join("")).not.toContain("Complete plan:");
    expect(terminal.stderr.join("")).toContain("TEMP REPORT WRITE FAILED");
  });

  it("persists an oversized source-free plan and prints maintenance warnings last", async () => {
    const terminal = io(false);
    const deps = dependencies(
      plan({
        items: Array.from({ length: 26 }, (_, index) =>
          fixPlanItem({
            checkId: "lint" as const,
            file: `src/${index}.ts`,
            findingIds: [`lint-${index}`],
            scope: "finding" as const,
            blocking: 1,
          }),
        ),
      }),
    );
    deps.store = {
      maintain: vi.fn(async () => ({
        reportPath: "/tmp/zedbee/fix.json",
        warnings: [
          {
            code: "TEMP_REPORT_CLEANUP_FAILED" as const,
            message: "could not clean up",
          },
        ],
      })),
    };

    await executeFixCommand(base, terminal, deps);

    expect(deps.store.maintain).toHaveBeenCalledWith(
      expect.objectContaining({
        json: expect.not.stringContaining("baseSource"),
      }),
    );
    expect(terminal.stderr.join("")).toMatch(/could not clean up\n$/u);
  });

  it.each([
    ["preview", false],
    ["apply", true],
  ])(
    "does not persist a temporary sidecar for an oversized complete JSON %s",
    async (_route, yes) => {
      const terminal = io(false);
      const deps = dependencies(
        plan({
          items: Array.from({ length: 26 }, (_, index) =>
            fixPlanItem({
              checkId: "lint" as const,
              file: `src/${index}.ts`,
              findingIds: [`lint-${index}`],
              scope: "finding" as const,
              blocking: 1,
              status: "applicable" as const,
            }),
          ),
        }),
      );

      await executeFixCommand({ ...base, format: "json", yes }, terminal, deps);

      expect(deps.store.maintain).toHaveBeenCalledOnce();
      expect(deps.store.maintain).toHaveBeenCalledWith({
        repositoryRoot: "/repo",
        maxAgeMs: 86_400_000,
        reportKind: "fix-plan",
      });
      expect(JSON.parse(terminal.stdout.join(""))).toMatchObject({
        applied: yes,
        plan: {
          items: expect.arrayContaining([
            expect.objectContaining({ file: "src/25.ts" }),
          ]),
        },
      });
    },
  );
});

it("prints the final skipped item when full-plan storage fails", async () => {
  const items = Array.from({ length: 26 }, (_, i) => ({
    ...applicablePlan().publicPlan.items[0]!,
    file: "file-" + i + ".ts",
    status: "skipped" as const,
    reason: "skipped item " + i,
  }));
  const prepared = plan({
    items,
    summary: { fixes: 26, files: 26, blocking: 0, warnings: 0, skipped: 26 },
  });
  const deps = {
    ...dependencies(prepared),
    store: {
      maintain: async () => {
        throw new Error("unavailable");
      },
    },
  };
  const terminal = io(false);
  await executeFixCommand(base, terminal, deps);
  expect(terminal.stdout.join("")).toContain("skipped item 25");
});
