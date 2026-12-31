import { expect, it } from "vitest";
import { renderText } from "../../../../../src/features/scan/domain/report/formats/text.js";
import { createReport } from "../../../../helpers/scan-report.js";
it("explains skips in the default text display", () => {
  const report = createReport({
    checks: [
      {
        checkId: "types",
        status: "skipped",
        durationMs: 0,
        findings: [],
        skipReason: "No supported changed TypeScript source files",
      },
    ],
  });
  expect(renderText(report, { width: 120, color: false })).toContain(
    "No supported changed TypeScript source files — TypeScript",
  );
});
it.each([40, 80, 120])(
  "adapts saved generated guidance in automatic text at %i columns",
  async (width) => {
    const { RECOMMENDED_AGENT_GUIDANCE } =
      await import("../../../../../src/core/configuration/agent-guidance.js");
    const report = createReport();
    const withGuidance = {
      ...report,
      presentationPolicy: {
        ...report.presentationPolicy,
        agentGuidance: RECOMMENDED_AGENT_GUIDANCE,
      },
    };
    const output = renderText(withGuidance, {
      width,
      color: false,
      presentation: {
        automatic: true,
        reportStatus: "available",
        reportPath: "/private/tmp/zedbee-reports/complete.json",
        findings: [],
        totalFindingCount: 0,
        abbreviated: false,
        warnings: [],
      },
    });
    expect(output).not.toContain("Fix every blocking finding");
    expect(output.replace(/\s+/g, " ")).toContain(
      "No findings require action.",
    );
    expect(output).toMatch(/action\.\n\nCOMPLETE REPORT/);
  },
);

it("prints one complete report path on its own logical line at narrow widths", () => {
  const path =
    "/tmp/temporary reports/" + "directory/".repeat(8) + "complete.json";
  const output = renderText(createReport(), {
    width: 40,
    color: false,
    presentation: {
      automatic: true,
      reportStatus: "available",
      reportPath: path,
      findings: [],
      totalFindingCount: 0,
      abbreviated: false,
      warnings: [],
    },
  });
  const encoded = path;
  expect(output.split("\n").filter((line) => line === encoded)).toHaveLength(1);
});
it("shows bounded escaped paths for partly staged files in terminal output", () => {
  const report = createReport({
    partlyStagedPaths: [
      "odd\nname.ts",
      ...Array.from({ length: 12 }, (_, i) => `file${i}.ts`),
    ],
  });
  const output = renderText(report, { width: 120, color: false });
  expect(output).toContain("working copies differ from the staged versions");
  expect(output).toContain("odd\\nname.ts");
  expect(output).toContain("3 more paths");
  expect(output).not.toContain("odd\nname.ts");
});
it("escapes C1 controls and bidi controls in partly staged paths", () => {
  const output = renderText(
    createReport({ partlyStagedPaths: ["x\u0085\u202ey"] }),
    { width: 120, color: false },
  );
  expect(output).toContain("x\\u0085\\u202ey");
});
it("includes selected partly staged paths as optional JSON metadata", async () => {
  const { renderJson } =
    await import("../../../../../src/features/scan/domain/report/formats/json.js");
  const report = createReport({ partlyStagedPaths: ["odd\nname.ts"] });
  expect(JSON.parse(renderJson(report)).partlyStagedPaths).toEqual([
    "odd\nname.ts",
  ]);
  expect(
    JSON.parse(renderJson(createReport())).partlyStagedPaths,
  ).toBeUndefined();
});
it("says no checks completed when analysis is incomplete", () => {
  const report = createReport({
    outcome: "incomplete",
    checks: [
      { checkId: "types", status: "incomplete", durationMs: 2, findings: [] },
    ],
    summary: { passed: 0, warnings: 0, failed: 0, incomplete: 1, findings: [] },
  });
  expect(
    renderText(report, {
      width: 120,
      color: false,
      presentation: {
        automatic: true,
        reportStatus: "not-requested",
        findings: [],
        totalFindingCount: 0,
        abbreviated: false,
        warnings: [],
      },
    }),
  ).toContain("No checks completed");
});
