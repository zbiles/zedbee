import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckResult } from "../../../../src/findings/types.js";

const originalForceColor = process.env.FORCE_COLOR;
const cleanupPath = "/private/tmp/zedbee-snapshot-validated-123";
const remediation = "Remove the temporary directory manually, then scan again.";

const checks: readonly CheckResult[] = [
  {
    checkId: "formatting",
    status: "completed",
    durationMs: 1,
    findings: [],
  },
  {
    checkId: "zedbee",
    status: "incomplete",
    durationMs: 4,
    findings: [],
    error: {
      code: "SNAPSHOT_CLEANUP_FAILED",
      message: "Zedbee could not remove its temporary snapshot.",
      path: "src/app.ts",
      paths: ["src/app.ts", "src/other.ts"],
      snapshot: "staged",
      projectPaths: ["tsconfig.json"],
      temporaryPath: cleanupPath,
      remediation,
    },
  },
];

function visible(value: string): string {
  return value.replaceAll(/\u001b\[[0-9;]*m/gu, "");
}

afterEach(() => {
  if (originalForceColor === undefined) {
    delete process.env.FORCE_COLOR;
  } else {
    process.env.FORCE_COLOR = originalForceColor;
  }
  vi.resetModules();
});

beforeEach(() => {
  process.env.FORCE_COLOR = "3";
  vi.resetModules();
});

describe("IncompleteList", () => {
  it("renders only incomplete checks in deterministic report order", async () => {
    const React = await import("react");
    const { render } = await import("ink-testing-library");
    const { IncompleteList } =
      await import("../../../../src/commands/scan/screens/incomplete-list.js");
    const second: CheckResult = {
      checkId: "types",
      status: "incomplete",
      durationMs: 2,
      findings: [],
      error: {
        code: "TYPES_UNAVAILABLE",
        message: "TypeScript could not start.",
        remediation: "Install the managed analyzer, then scan again.",
      },
    };
    const frame = render(
      React.createElement(IncompleteList, {
        checks: [...checks, second],
        width: 96,
        color: false,
      }),
    ).lastFrame()!;

    expect(frame).toContain("⚠ INCOMPLETE CHECKS");
    expect(frame).not.toContain("Formatting");
    expect(frame.indexOf("SNAPSHOT CLEANUP FAILED")).toBeLessThan(
      frame.indexOf("TYPES UNAVAILABLE"),
    );
    expect(frame).toContain("Zedbee could not remove its temporary snapshot.");
    expect(frame).toContain("Path: src/app.ts");
    expect(frame).toContain("Checked version: Staged files");
    expect(frame).toContain("Loaded project: tsconfig.json");
    expect(frame).toContain("Affected files: 2");
    expect(frame).toContain("src/other.ts");
    expect(frame).toContain(`Cleanup: ${cleanupPath}`);
    expect(frame).toContain(`Fix: ${remediation}`);
  });

  it.each([20, 40, 60])(
    "wraps incomplete details within %i columns without dropping the validated path",
    async (width) => {
      const React = await import("react");
      const { render } = await import("ink-testing-library");
      const { IncompleteList } =
        await import("../../../../src/commands/scan/screens/incomplete-list.js");
      const frame = render(
        React.createElement(IncompleteList, {
          checks,
          width,
          color: false,
        }),
      ).lastFrame()!;

      expect(
        Math.max(...frame.split("\n").map((line) => [...visible(line)].length)),
      ).toBeLessThanOrEqual(width);
      expect(visible(frame).replaceAll(/\s/gu, "")).toContain(cleanupPath);
      expect(visible(frame).replaceAll(/\s+/gu, " ")).toContain(
        "Remove the temporary directory manually, then scan again.",
      );
    },
  );

  it("uses warning for the section and primary/secondary tones for safe copy and paths", async () => {
    process.env.FORCE_COLOR = "3";
    vi.resetModules();
    const React = await import("react");
    const { render } = await import("ink-testing-library");
    const { IncompleteList } =
      await import("../../../../src/commands/scan/screens/incomplete-list.js");
    const frame = render(
      React.createElement(IncompleteList, {
        checks,
        width: 96,
        color: true,
      }),
    ).lastFrame()!;
    const lines = frame.split("\n");
    const heading = lines.find((line) =>
      visible(line).includes("INCOMPLETE CHECKS"),
    )!;
    const message = lines.find((line) =>
      visible(line).includes("could not remove"),
    )!;
    const path = lines.find((line) =>
      visible(line).includes("Path: src/app.ts"),
    )!;
    const cleanup = lines.find((line) => visible(line).includes(cleanupPath))!;
    const fix = lines.find((line) => visible(line).includes("Fix:"))!;

    expect(heading).toContain("\u001b[38;2;232;184;76m");
    expect(message).toContain("\u001b[38;2;231;233;239m");
    expect(path).toContain("\u001b[38;2;146;152;165m");
    expect(cleanup).toContain("\u001b[38;2;146;152;165m");
    expect(fix).toContain("\u001b[38;2;231;233;239m");
  });
});

it("renders parse locations and both omission counts in a narrow terminal", async () => {
  const React = await import("react");
  const { render } = await import("ink-testing-library");
  const { IncompleteList } =
    await import("../../../../src/commands/scan/screens/incomplete-list.js");
  const { incompleteSectionLines } =
    await import("../../../../src/reports/formats/incomplete.js");
  const { presentIncompleteChecks } =
    await import("../../../../src/reports/sections/incomplete-checks.js");
  const check: CheckResult = {
    checkId: "structuralSecurity",
    status: "incomplete",
    durationMs: 1,
    findings: [],
    error: {
      code: "STRUCTURAL_SECURITY_PARSE_FAILED",
      message: "Could not parse selected files.",
      path: "src/file-0.ts",
      parseFailures: {
        files: Array.from({ length: 11 }, (_, index) => ({
          path: `src/file-${index}.ts`,
          snapshot: index === 0 ? "baseline" : "staged",
          line: 3,
          column: 7,
          reason: "Expression expected.",
        })),
        omitted: 2,
      },
    },
  };
  const width = 40;
  const frame = render(
    React.createElement(IncompleteList, {
      checks: [check],
      width,
      color: false,
    }),
  ).lastFrame()!;
  for (const output of [
    visible(frame),
    incompleteSectionLines(presentIncompleteChecks([check]), width).join("\n"),
  ]) {
    expect(
      Math.max(...output.split("\n").map((line) => [...line.trimEnd()].length)),
      output,
    ).toBeLessThanOrEqual(width);
    expect(output).toContain("Baseline: src/file-0.ts:3:7");
    expect(output).toContain("Staged: src/file-9.ts:3:7");
    expect(output.replaceAll(/\s+/gu, " ")).toContain(
      "1 more. Use --format json for all recorded failures.",
    );
    expect(output.replaceAll(/\s+/gu, " ")).toContain(
      "2 additional parse failures exceeded the report limit.",
    );
  }
});

it("groups matching installation failures in the final Ink dashboard", async () => {
  const React = await import("react");
  const { render } = await import("ink-testing-library");
  const { ScanResultDashboard } =
    await import("../../../../src/commands/scan/screens/result/dashboard.js");
  const { createReport } = await import("../../../helpers/scan-report.js");
  const incomplete: CheckResult[] = ["e2e", "extension"].flatMap((target) =>
    ["lint", "types"].map((checkId) => ({
      checkId,
      target,
      status: "incomplete",
      incompleteDisposition: "block",
      durationMs: 1,
      findings: [],
      error: {
        code: "COMPARISON_INSTALLATION_UNAVAILABLE",
        message: `This checkout cannot resolve 'fixture' for workspace '${target}'.`,
        path: `${target}/package.json`,
        remediation: `Run npm --prefix ${target} ci, then rerun the scan.`,
        snapshot: "last-commit",
      },
    })),
  );
  const frame = render(
    React.createElement(ScanResultDashboard, {
      report: createReport({
        checks: incomplete,
        outcome: "incomplete",
        exitCode: 2,
      }),
      presentation: {
        automatic: true,
        reportStatus: "available",
        findings: [],
        totalFindingCount: 0,
        abbreviated: false,
        reportPath: "/private/tmp/zedbee-reports/complete.json",
        maximumAge: "24h",
        warnings: [],
      },
      width: 80,
      color: false,
    }),
  ).lastFrame()!;
  expect(frame.match(/COMPARISON INSTALLATION UNAVAILABLE/gu)).toHaveLength(2);
  expect(
    visible(frame).match(/Checks:\s+Lint, TypeScript/gu),
    frame,
  ).toHaveLength(2);
  expect(frame).toContain("npm --prefix e2e ci");
  expect(frame).toContain("npm --prefix extension ci");
  expect(frame).toContain("4 incomplete");
  expect(frame).toContain("COMPLETE REPORT");
  expect(frame).not.toContain("/private/tmp/zedbee-reports/complete.json");
});
