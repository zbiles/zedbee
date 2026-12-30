import { fixPlanItem } from "../../../helpers/fix-plan.js";
import { describe, expect, it, vi } from "vitest";
import { execa } from "execa";
import {
  executeFixCommand,
  parseFixCheck,
} from "../../../../src/features/fix/cli/command.js";
import type { PreparedFixPlan } from "../../../../src/features/fix/contract/types.js";
import { FIXABLE_CHECK_IDS } from "../../../../src/core/catalog/fixable-checks.js";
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

function completedPlanWithoutFixes(): PreparedFixPlan {
  return plan({
    checks: [
      {
        checkId: "lint",
        status: "completed",
        fixes: 0,
        issues: [],
      },
    ],
  });
}

describe("parseFixCheck", () => {
  it.each(FIXABLE_CHECK_IDS)("accepts the supported %s selector", (value) => {
    expect(parseFixCheck(value)).toBe(value);
  });

  it.each(["types", "format", "lint ", "unknown"])(
    "rejects unsupported selector %s",
    (value) => {
      expect(() => parseFixCheck(value)).toThrow(
        /supported managed fix check/u,
      );
    },
  );
});

describe("executeFixCommand", () => {
  it("carries invocation-only project Prettier consent into plan and apply", async () => {
    const terminal = io(false);
    const deps = dependencies(applicablePlan());

    await executeFixCommand(
      { ...base, yes: true, projectPrettierTrust: true },
      terminal,
      deps,
    );

    expect(deps.buildFixPlan).toHaveBeenCalledWith(
      expect.objectContaining({ projectPrettierTrust: true }),
    );
    expect(deps.applyFixPlan).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ projectPrettierTrust: true }),
    );
  });

  it("does not apply when analysis completes without a trustworthy fix", async () => {
    const terminal = io(true);
    const deps = dependencies(completedPlanWithoutFixes());
    deps.confirm = vi.fn(async () => false);

    await expect(executeFixCommand(base, terminal, deps)).resolves.toBe(0);

    expect(deps.confirm).toHaveBeenCalledOnce();
    expect(deps.applyFixPlan).not.toHaveBeenCalled();
    expect(terminal.stdout.join("")).toContain("Zedbee fix closed.");
    expect(terminal.stdout.join("")).not.toContain("Zedbee fix cancelled.");
  });

  it("selects every supported check for a bare --yes command without prompting", async () => {
    const terminal = io(false);
    const deps = dependencies();

    await expect(
      executeFixCommand({ ...base, yes: true }, terminal, deps),
    ).resolves.toBe(0);
    expect(deps.buildFixPlan).toHaveBeenCalledWith(
      expect.objectContaining({ selectedChecks: FIXABLE_CHECK_IDS }),
    );
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(deps.applyFixPlan).toHaveBeenCalledOnce();
  });

  it("limits a named selector to its single supported check", async () => {
    const terminal = io(false);
    const deps = dependencies();

    await executeFixCommand(
      { ...base, check: "reactCorrectness", yes: true },
      terminal,
      deps,
    );

    expect(deps.buildFixPlan).toHaveBeenCalledWith(
      expect.objectContaining({ selectedChecks: ["reactCorrectness"] }),
    );
  });

  it("prints a non-interactive preview and never writes without --yes", async () => {
    const terminal = io(false);
    const deps = dependencies();

    await expect(executeFixCommand(base, terminal, deps)).resolves.toBe(0);
    expect(deps.applyFixPlan).not.toHaveBeenCalled();
    expect(terminal.stdout.join("")).toContain(
      "Run zedbee fix --yes to apply this plan.",
    );
  });

  it.each([
    ["narrow terminal", { width: 79 }],
    ["dumb terminal", { env: { TERM: "dumb" } }],
    ["CI", { env: { CI: "1" } }],
    ["non-interactive output", { stdoutIsTTY: false }],
    ["explicit text", { format: "text" as const }],
  ])("keeps %s fix results linear", async (_label, route) => {
    const terminal = io(true);
    Object.assign(terminal, {
      ...("width" in route ? { width: route.width } : {}),
      ...("stdoutIsTTY" in route ? { stdoutIsTTY: route.stdoutIsTTY } : {}),
    });
    if ("env" in route) Object.assign(terminal.env, route.env);
    const renderResultDashboard = vi.fn(async () => undefined);
    const deps = { ...dependencies(), renderResultDashboard };

    await executeFixCommand(
      {
        ...base,
        yes: true,
        format: "format" in route ? route.format : "auto",
      },
      terminal,
      deps,
    );

    expect(renderResultDashboard).not.toHaveBeenCalled();
    expect(terminal.stdout.join("")).toContain("Zedbee managed fixes applied.");
  });

  it("keeps every provider state in a source-free partial JSON preview", async () => {
    const terminal = io(false);
    const deps = dependencies(partialPlan());

    await expect(
      executeFixCommand({ ...base, format: "json" }, terminal, deps),
    ).resolves.toBe(0);

    expect(deps.applyFixPlan).not.toHaveBeenCalled();
    expect(JSON.parse(terminal.stdout.join(""))).toMatchObject({
      applied: false,
      exitCode: 0,
      plan: {
        exitCode: 1,
        checks: [
          { checkId: "formatting", status: "completed", fixes: 1 },
          {
            checkId: "lint",
            status: "incomplete",
            issues: [
              {
                code: "TYPED_LINT_ANALYSIS_FAILED",
                path: "src/value.ts",
              },
            ],
          },
          {
            checkId: "reactCorrectness",
            status: "not-applicable",
            reason: "No React renderer detected",
          },
        ],
      },
    });
    expect(terminal.stdout.join("")).not.toContain("replacement");
    expect(terminal.stdout.join("")).not.toContain("baseSource");
  });

  it("styles and separates checks in the permanent text plan", async () => {
    const terminal = io(true);
    const deps = dependencies(partialPlan(true));
    deps.confirm = vi.fn(async () => false);

    await executeFixCommand(base, terminal, deps);

    const output = terminal.stdout.join("");
    expect(output).toContain("\u001b[38;5;231mformatting");
    expect(output).toContain("\u001b[38;5;115mREADY");
    expect(output).toContain("\u001b[38;5;231mlint");
    expect(output).toContain("\u001b[38;5;210mINCOMPLETE");
    expect(output).toContain("\u001b[38;5;221mRemediation:");
    expect(output).toContain("available\u001b[39m\n\n\u001b[38;5;231mlint");
  });

  it("returns a source-free JSON preview without applying", async () => {
    const terminal = io(false);
    const deps = dependencies(
      plan({
        items: [
          fixPlanItem({
            file: "src/value.ts",
            findingIds: ["lint-1"],
            blocking: 1,
          }),
        ],
      }),
    );

    await expect(
      executeFixCommand({ ...base, format: "json" }, terminal, deps),
    ).resolves.toBe(0);
    expect(JSON.parse(terminal.stdout.join(""))).toMatchObject({
      applied: false,
      plan: { items: [{ file: "src/value.ts", findingIds: ["lint-1"] }] },
    });
    expect(terminal.stdout.join("")).not.toContain("baseSource");
    expect(deps.applyFixPlan).not.toHaveBeenCalled();
  });

  it("projects only approved public fields in a hostile JSON preview", async () => {
    const terminal = io(false);
    const deps = dependencies(hostilePlan());

    await expect(
      executeFixCommand({ ...base, format: "json" }, terminal, deps),
    ).resolves.toBe(0);

    expectPublicPlan(JSON.parse(terminal.stdout.join("")), false);
  });

  it("returns status 2 for an untrustworthy plan without writing", async () => {
    const terminal = io(false);
    const deps = dependencies(plan({ exitCode: 2 }));

    await expect(
      executeFixCommand({ ...base, yes: true }, terminal, deps),
    ).resolves.toBe(2);
    expect(deps.applyFixPlan).not.toHaveBeenCalled();
  });

  it("returns status 2 and a concise interruption message", async () => {
    const terminal = io(false);
    const controller = new AbortController();
    controller.abort();
    const deps = dependencies();

    await expect(
      executeFixCommand({ ...base, signal: controller.signal }, terminal, deps),
    ).resolves.toBe(2);
    expect(terminal.stderr.join("")).toBe("Zedbee fix was interrupted.\n");
  });
});

describe("fix CLI registration", () => {
  it("lists the optional managed selector exactly once in built help", async () => {
    const result = await execa(
      process.execPath,
      ["dist/cli.js", "fix", "--help"],
      {
        cwd: process.cwd(),
        reject: false,
        stdin: "ignore",
      },
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Usage: zedbee fix [options] [check]");
    expect(result.stdout).not.toContain("[check] [check]");
  });
});
