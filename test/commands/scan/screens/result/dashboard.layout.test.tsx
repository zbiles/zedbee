import { stripVTControlCharacters } from "node:util";
import { describe, expect, it } from "vitest";
import { terminalCellWidth } from "../../../../../src/shared/ui/text/cells.js";
import type { ScanReport } from "../../../../../src/features/reports/domain/scan-report.js";
import {
  createFinding,
  createReport,
} from "../../../../helpers/scan-report.js";
import { presentation, dashboard, expectOrder } from "./dashboard-fixture.js";

function expectBlankRowAfterPanelHeading(
  output: string,
  heading: string,
): void {
  const lines = output.split("\n");
  const headingIndex = lines.findIndex((line) => line.includes(heading));
  expect(headingIndex, `${heading} is rendered`).toBeGreaterThanOrEqual(0);
  const headingLine = lines[headingIndex]!;
  const leftBorder = headingLine.indexOf("│");
  const rightBorder = headingLine.lastIndexOf("│");
  expect(
    leftBorder,
    `${heading} has a left panel border`,
  ).toBeGreaterThanOrEqual(0);
  expect(rightBorder, `${heading} has a right panel border`).toBeGreaterThan(
    leftBorder,
  );
  expect(
    lines[headingIndex + 2]!.slice(leftBorder, rightBorder + 1).replaceAll(
      " ",
      "",
    ),
    `${heading} content starts after one blank row`,
  ).toBe("││");
  expect(
    lines[headingIndex + 3]!.slice(leftBorder, rightBorder + 1).replaceAll(
      " ",
      "",
    ),
    `${heading} content follows the blank row immediately`,
  ).not.toBe("││");
}

function expectPanelsTouch(
  output: string,
  upperHeading: string,
  lowerHeading: string,
): void {
  const lines = output.split("\n");
  const upperHeadingIndex = lines.findIndex((line) =>
    line.includes(upperHeading),
  );
  const lowerHeadingIndex = lines.findIndex((line) =>
    line.includes(lowerHeading),
  );
  const upperBottomIndex = lines.findIndex(
    (line, index) => index > upperHeadingIndex && line.includes("└"),
  );
  let lowerTopIndex = lowerHeadingIndex;
  while (lowerTopIndex >= 0 && !lines[lowerTopIndex]!.includes("┌")) {
    lowerTopIndex -= 1;
  }

  expect(upperHeadingIndex).toBeGreaterThanOrEqual(0);
  expect(lowerHeadingIndex).toBeGreaterThan(upperHeadingIndex);
  expect(upperBottomIndex).toBeGreaterThan(upperHeadingIndex);
  expect(lowerTopIndex).toBeGreaterThan(upperBottomIndex);
  expect(
    lowerTopIndex,
    `${lowerHeading} starts immediately after ${upperHeading}`,
  ).toBe(upperBottomIndex + 1);
}

function dashboardWithFindingsAndDisclosures(): string {
  const blocking = createFinding({ id: "blocking", rule: "blocking" });
  const warning = createFinding({
    id: "warning",
    severity: "warning",
    rule: "warning",
  });
  return dashboard(
    createReport({
      outcome: "incomplete",
      exitCode: 2,
      summary: {
        passed: 0,
        warnings: 1,
        failed: 1,
        incomplete: 1,
        findings: [blocking, warning],
      },
      networkDisclosures: [
        {
          checkId: "vulnerabilities",
          target: ".",
          services: ["api.osv.dev"],
          metadata: ["package names"],
        },
      ],
      checks: [
        {
          checkId: "vulnerabilities",
          status: "incomplete",
          durationMs: 3,
          findings: [],
          error: {
            code: "OSV_UNAVAILABLE",
            message: "OSV is unavailable.",
            remediation: "Restore network access, then scan again.",
          },
        },
      ],
    }),
    presentation({
      findings: [blocking, warning],
      totalFindingCount: 2,
      warnings: [
        {
          code: "TEMP_REPORT_CLEANUP_FAILED",
          message: "An expired report remains.",
        },
      ],
    }),
  );
}

describe("ScanResultDashboard", () => {
  it("frames a passing result with opening report information and closing next steps", () => {
    const output = dashboard(
      createReport({
        presentationPolicy: {
          terminalFindingLimit: 25,
          temporaryReportMaxAge: "24h",
          persistSourceExcerpts: false,
          agentGuidance: {
            opening: "Review the complete result before continuing.",
            nextStep: "Continue only when the report outcome allows it.",
          },
        },
      }),
    );

    expect(output).toContain("SCAN RESULT");
    expect(output).toContain("COMMIT ALLOWED");
    expect(output).toContain("▀▀▀▀█ █▀▀▀▀");
    expect(output).toContain("█");
    expect(output.match(/COMPLETE REPORT/gu)).toHaveLength(1);
    expect(output).not.toContain("complete.json");
    expectOrder(output, [
      "AGENT GUIDANCE",
      "SCAN RESULT",
      "NEXT STEPS",
      "AGENT NEXT STEP",
      "COMPLETE REPORT",
    ]);
  });

  for (const width of [40, 80, 120]) {
    for (const color of [false, true]) {
      it.each([
        ["pass", {}],
        [
          "warnings",
          {
            summary: {
              passed: 1,
              failed: 0,
              warnings: 1,
              incomplete: 0,
              findings: [],
            },
          },
        ],
        ["blocked", { outcome: "blocked", exitCode: 1 }],
        ["incomplete", { outcome: "incomplete", exitCode: 2 }],
        ["no changes", { changedFileCount: 0, checks: [] }],
        [
          "all checks skipped",
          {
            checks: [
              {
                checkId: "types",
                status: "skipped",
                durationMs: 0,
                findings: [],
                skipReason: "No relevant inputs.",
              },
            ],
          },
        ],
      ] satisfies [string, Partial<ScanReport>][])(
        `contains closing guidance and every opaque path character for %s at ${width} cells (color: ${color})`,
        (_state, overrides) => {
          const path =
            '/private/var/folders/temporary reports/分析/e\u0301/"quoted"/\\reports/' +
            "long-report-directory/".repeat(5) +
            "complete.json";
          const output = stripVTControlCharacters(
            dashboard(
              createReport({
                ...overrides,
                presentationPolicy: {
                  terminalFindingLimit: 25,
                  temporaryReportMaxAge: "24h",
                  persistSourceExcerpts: false,
                  agentGuidance: {
                    opening: "Read the complete report.",
                    nextStep:
                      "Apply the configured next step after reviewing this result.",
                  },
                },
              }),
              presentation({ reportPath: path }),
              { width, color },
            ),
          );
          expectOrder(output, [
            "AGENT GUIDANCE",
            "SCAN RESULT",
            "NEXT STEPS",
            "AGENT NEXT STEP",
            "COMPLETE REPORT",
          ]);
          expectPanelsTouch(output, "SCAN RESULT", "NEXT STEPS");
          expectBlankRowAfterPanelHeading(output, "NEXT STEPS");
          const lines = output.split("\n");
          const heading = lines.findIndex((line) =>
            line.includes("NEXT STEPS"),
          );
          const bottom = lines.findIndex(
            (line, index) => index > heading && line.includes("└"),
          );
          const closingLines = lines.slice(heading + 3, bottom);
          for (const line of closingLines) {
            expect(line).toMatch(/^ ██.*│.*│.*██ *$/u);
          }
          const content = closingLines.map((line) =>
            line.slice(line.indexOf("│") + 1, line.lastIndexOf("│")).trim(),
          );
          const reportLabel = content.indexOf("COMPLETE REPORT");
          expect(content.slice(0, reportLabel).join(" ")).toContain(
            "Apply the configured next step after reviewing this result.",
          );
          expect(content.slice(reportLabel + 1).join("")).toBe("");
          expect(output.match(/AGENT NEXT STEP/gu)).toHaveLength(1);
          expect(output.match(/COMPLETE REPORT/gu)).toHaveLength(1);
          const frameBottom = lines.findIndex(
            (line, index) => index > bottom && /^ █+ *$/u.test(line),
          );
          expect(frameBottom).toBeGreaterThan(bottom);
          expect(
            lines
              .slice(frameBottom + 1)
              .join("")
              .trim(),
          ).toBe("");
          expect(Math.max(...lines.map(terminalCellWidth))).toBeLessThanOrEqual(
            width,
          );
        },
      );
    }
  }

  it("orders disclosures, incomplete checks, and report warnings after findings", () => {
    const output = dashboardWithFindingsAndDisclosures();

    expectOrder(output, [
      "BLOCKING FINDINGS",
      "WARNINGS",
      "DISCLOSURES",
      "REPORT WARNINGS",
      "INCOMPLETE CHECKS",
      "SCAN RESULT",
    ]);
    for (const [upper, lower] of [
      ["BLOCKING FINDINGS", "WARNINGS"],
      ["WARNINGS", "DISCLOSURES"],
      ["DISCLOSURES", "REPORT WARNINGS"],
      ["REPORT WARNINGS", "INCOMPLETE CHECKS"],
      ["INCOMPLETE CHECKS", "SCAN RESULT"],
    ] as const) {
      expectPanelsTouch(output, upper, lower);
    }
    expect(output).toContain(
      "vulnerabilities sent package names to api.osv.dev.",
    );
    expect(output).toContain("OSV UNAVAILABLE");
    expect(output).toContain("Fix: Restore network access, then scan again.");
    expect(output).toContain("TEMP REPORT CLEANUP FAILED");
    expect(output).toContain(
      "Review INCOMPLETE CHECKS above for details. Commit blocked.",
    );
    expect(output).toContain(
      "No checks completed · 1 blocking finding · 1 warning finding",
    );
  });

  it("stacks blocking findings directly against incomplete checks", () => {
    const blocking = createFinding({ id: "blocking", rule: "blocking" });
    const output = dashboard(
      createReport({
        outcome: "incomplete",
        exitCode: 2,
        summary: {
          passed: 0,
          warnings: 0,
          failed: 1,
          incomplete: 1,
          findings: [blocking],
        },
        checks: [
          {
            checkId: "lint",
            status: "incomplete",
            durationMs: 3,
            findings: [],
            error: {
              code: "TYPED_LINT_PROJECT_MISMATCH",
              message:
                "Zedbee found TypeScript files outside every loaded project.",
              path: "tools/remotion.config.ts",
              paths: ["docs/.vitepress/config.mts", "tools/remotion.config.ts"],
              snapshot: "last-commit",
              projectPaths: ["tools/tsconfig.json"],
            },
          },
        ],
      }),
      presentation({ findings: [blocking], totalFindingCount: 1 }),
    );

    expectPanelsTouch(output, "BLOCKING FINDINGS", "INCOMPLETE CHECKS");
    expect(output).toContain("Checked version: Previous commit");
    expect(output).toContain("Loaded project: tools/tsconfig.json");
    expect(output).toContain("Affected files: 2");
    expect(output).toContain("File: docs/.vitepress/config.mts");
    expect(output).toContain("File: tools/remotion.config.ts");
  });

  it("balances every result panel with a blank row above its content", () => {
    const output = dashboardWithFindingsAndDisclosures();

    for (const heading of [
      "SCAN RESULT",
      "BLOCKING FINDINGS",
      "WARNINGS",
      "DISCLOSURES",
      "INCOMPLETE CHECKS",
      "REPORT WARNINGS",
    ]) {
      expectBlankRowAfterPanelHeading(output, heading);
    }
  });

  it("omits empty panels and remains meaningful without color at narrow width", () => {
    const output = dashboard(createReport(), presentation(), {
      width: 40,
      color: false,
    });

    expect(output).toContain("SCAN RESULT");
    expect(output).not.toContain("BLOCKING FINDINGS");
    expect(output).not.toContain("WARNINGS");
    expect(output).not.toContain("DISCLOSURES");
    expect(output).not.toContain("INCOMPLETE CHECKS");
    expect(output).not.toContain("REPORT WARNINGS");
    expect(output).not.toMatch(/\u001B\[[0-9;]*m/u);
    expect(
      Math.max(...output.split("\n").map((line) => [...line].length)),
    ).toBeLessThanOrEqual(40);
  });
});
