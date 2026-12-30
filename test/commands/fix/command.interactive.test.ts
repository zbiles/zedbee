import { describe, expect, it, vi } from "vitest";
import { executeFixCommand } from "../../../src/commands/fix/command.js";
import {
  plan,
  io,
  dependencies,
  partialPlan,
  base,
} from "./command-fixture.js";

describe("executeFixCommand", () => {
  it("uses an ordinary interactive terminal confirmation and honors NO_COLOR", async () => {
    const terminal = io(true);
    terminal.env.NO_COLOR = "1";
    const deps = dependencies();

    await executeFixCommand(base, terminal, deps);

    expect(deps.confirm).toHaveBeenCalledWith(expect.any(Object), {
      width: 80,
      color: false,
      animations: false,
    });
    expect(deps.applyFixPlan).toHaveBeenCalledOnce();
  });

  it("renders the permanent branded result after an automatic interactive apply", async () => {
    const terminal = io(true);
    terminal.env.NO_COLOR = "1";
    const prepared = partialPlan();
    const renderResultDashboard = vi.fn(async () => undefined);
    const deps = { ...dependencies(prepared), renderResultDashboard };

    await expect(
      executeFixCommand({ ...base, format: "auto" }, terminal, deps),
    ).resolves.toBe(1);

    expect(renderResultDashboard).toHaveBeenCalledWith(
      prepared.publicPlan,
      expect.objectContaining({ appliedFixes: 0 }),
      { width: 80, color: false },
    );
    expect(terminal.stdout.join("")).toBe("");
  });

  it("preserves the applied result when the branded result cannot render", async () => {
    const terminal = io(true);
    const prepared = partialPlan();
    const deps = {
      ...dependencies(prepared),
      renderResultDashboard: vi.fn(async () => {
        throw new Error("render unavailable");
      }),
    };

    await expect(
      executeFixCommand({ ...base, format: "auto" }, terminal, deps),
    ).resolves.toBe(1);

    const output = terminal.stdout.join("");
    expect(output).toContain("Zedbee managed fixes partially applied.");
    expect(output).toContain("Applied fixes: 0");
    expect(output).toContain(
      "Next step: Review Zedbee's changes, stage the ones you want to keep, then run zedbee scan to verify the updated staged code and identify remaining findings.",
    );
    expect(terminal.stderr.join("")).not.toContain(
      "Zedbee could not complete the managed fix.",
    );
  });

  it("opens a read-only prompt when incomplete checks leave no trustworthy fixes", async () => {
    const terminal = io(true);
    const deps = dependencies(partialPlan(false));
    deps.confirm = vi.fn(async () => false);

    await expect(executeFixCommand(base, terminal, deps)).resolves.toBe(1);

    expect(deps.confirm).toHaveBeenCalledOnce();
    expect(deps.applyFixPlan).not.toHaveBeenCalled();
    expect(terminal.stdout.join("")).toContain("Zedbee fix closed.");
    expect(terminal.stdout.join("")).not.toContain("Zedbee fix cancelled.");
  });

  it("passes the persisted complete-plan path into the interactive confirmation", async () => {
    const terminal = io(true);
    const deps = dependencies();
    deps.store = {
      maintain: vi.fn(async () => ({
        reportPath: "/tmp/zedbee/fix-plan.json",
        warnings: [],
      })),
    };

    await executeFixCommand(base, terminal, deps);

    expect(deps.confirm).toHaveBeenCalledWith(expect.any(Object), {
      width: 80,
      color: true,
      animations: true,
      reportPath: "/tmp/zedbee/fix-plan.json",
    });
  });

  it("passes its abort signal into an active interactive confirmation", async () => {
    const terminal = io(true);
    const controller = new AbortController();
    const deps = dependencies();
    deps.confirm = vi.fn(async (_plan, promptOptions) => {
      expect(promptOptions.signal).toBe(controller.signal);
      controller.abort();
      await new Promise((resolve) => setImmediate(resolve));
      promptOptions.signal?.throwIfAborted();
      return false;
    });

    await expect(
      executeFixCommand({ ...base, signal: controller.signal }, terminal, deps),
    ).resolves.toBe(2);
    expect(terminal.stderr.join("")).toBe("Zedbee fix was interrupted.\n");
    expect(deps.applyFixPlan).not.toHaveBeenCalled();
  });

  it("reports a cancelled interactive plan without writing", async () => {
    const terminal = io(true);
    const deps = dependencies();
    deps.confirm = vi.fn(async () => false);

    await expect(executeFixCommand(base, terminal, deps)).resolves.toBe(0);
    expect(deps.applyFixPlan).not.toHaveBeenCalled();
    expect(terminal.stdout.join("")).toContain("Zedbee fix cancelled.");
  });

  it("prints permanent cancellation output only after the interactive prompt exits", async () => {
    const terminal = io(true);
    const deps = dependencies();
    deps.confirm = vi.fn(async () => {
      expect(terminal.stdout.join("")).toBe("");
      return false;
    });

    await executeFixCommand(base, terminal, deps);

    expect(terminal.stdout.join("")).toContain("Zedbee managed fix plan.");
    expect(terminal.stdout.join("")).toContain("Zedbee fix cancelled.");
    expect(deps.applyFixPlan).not.toHaveBeenCalled();
  });

  it("shows plan-time skipped exact edits to the confirmer before approval", async () => {
    const terminal = io(true);
    const prepared = plan({
      summary: { fixes: 2, files: 2, blocking: 1, warnings: 1, skipped: 1 },
      files: [
        {
          path: "src/overlap.ts",
          fixes: 1,
          applicableFixes: 0,
          skippedFixes: 1,
          hasUnstagedChanges: true,
        },
        {
          path: "src/safe.ts",
          fixes: 1,
          applicableFixes: 1,
          skippedFixes: 0,
          hasUnstagedChanges: false,
        },
      ],
      items: [
        {
          checkId: "lint",
          file: "src/overlap.ts",
          findingIds: ["overlap"],
          scope: "finding",
          blocking: 1,
          warnings: 0,
          status: "skipped",
          reason: "Working changes overlap a managed exact fix.",
        },
        {
          checkId: "lint",
          file: "src/safe.ts",
          findingIds: ["safe"],
          scope: "finding",
          blocking: 0,
          warnings: 1,
          status: "applicable",
        },
      ],
    });
    const deps = dependencies(prepared);
    deps.confirm = vi.fn(async (publicPlan) => {
      expect(publicPlan.summary.skipped).toBe(1);
      expect(publicPlan.items[0]).toMatchObject({
        status: "skipped",
        reason: "Working changes overlap a managed exact fix.",
      });
      expect(publicPlan.items[1]).toMatchObject({ status: "applicable" });
      return false;
    });

    await expect(executeFixCommand(base, terminal, deps)).resolves.toBe(0);

    expect(terminal.stdout.join("")).toContain(
      'SKIP: "src/overlap.ts" — Working changes overlap a managed exact fix.',
    );
    expect(deps.applyFixPlan).not.toHaveBeenCalled();
  });
});
