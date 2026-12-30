import { describe, expect, it } from "vitest";
import { nextStepsLines } from "../../../../../../src/features/scan/domain/report/sections/next-steps.js";
import type { TerminalPresentation } from "../../../../../../src/features/scan/domain/report/presentation.js";
import { renderText } from "../../../../../../src/features/scan/domain/report/formats/text.js";
import {
  createFinding,
  createReport,
} from "../../../../../helpers/scan-report.js";
import { fixtureTerminalWidth } from "./text-fixture.js";

describe("renderText", () => {
  it("renders automatic sections and callouts in stable linear order", () => {
    const blocking = createFinding({ id: "blocking", rule: "blocking" });
    const warning = createFinding({
      id: "warning",
      severity: "warning",
      rule: "warning",
    });
    const report = createReport({
      outcome: "incomplete",
      exitCode: 2,
      summary: {
        passed: 1,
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
          incompleteDisposition: "block",
          durationMs: 2,
          findings: [],
          error: { code: "OSV_UNAVAILABLE", message: "OSV is unavailable." },
        },
      ],
      presentationPolicy: {
        terminalFindingLimit: 1,
        temporaryReportMaxAge: "24h",
        persistSourceExcerpts: false,
        agentGuidance: {
          opening: "Read the complete report.",
          nextStep: "Resolve blocking findings.",
        },
      },
    });
    const output = renderText(report, {
      width: 100,
      color: false,
      presentation: {
        automatic: true,
        reportStatus: "available",
        findings: [blocking, warning],
        totalFindingCount: 2,
        abbreviated: true,
        reportPath: "/private/tmp/zedbee-reports/complete.json",
        maximumAge: "24h",
        warnings: [
          {
            code: "TEMP_REPORT_CLEANUP_FAILED",
            message: "An older report could not be removed.",
          },
        ],
      },
    });

    const headings = [
      "AGENT GUIDANCE",
      "BLOCKING FINDINGS",
      "WARNINGS",
      "DISCLOSURES",
      "REPORT WARNINGS",
      "INCOMPLETE CHECKS",
      "SCAN RESULT",
      "AGENT NEXT STEP",
      "COMPLETE REPORT",
    ];
    let prior = -1;
    for (const heading of headings) {
      const index = output.indexOf(heading, prior + 1);
      expect(index).toBeGreaterThan(prior);
      prior = index;
    }
    expect(
      output.lastIndexOf("/private/tmp/zedbee-reports/complete.json"),
    ).toBeGreaterThan(output.indexOf("REPORT WARNINGS"));
  });

  it("omits blank automatic guidance headings while keeping complete-report callouts", () => {
    const report = createReport({
      presentationPolicy: {
        terminalFindingLimit: 25,
        temporaryReportMaxAge: "24h",
        persistSourceExcerpts: false,
        agentGuidance: { opening: "", nextStep: "" },
      },
    });
    const output = renderText(report, {
      width: 100,
      color: false,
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
    });

    expect(output).not.toContain("AGENT GUIDANCE");
    expect(output).not.toContain("AGENT NEXT STEP");
    expect(output.match(/COMPLETE REPORT/g)).toHaveLength(1);
    expect(output).toContain("SCAN RESULT");
  });

  it("keeps the complete pass, warning, and failure counts in automatic linear output", () => {
    const report = createReport({
      summary: {
        passed: 1,
        warnings: 2,
        failed: 0,
        incomplete: 0,
        findings: [],
      },
    });
    const output = renderText(report, {
      width: 100,
      color: false,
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
    });

    expect(output).toContain(
      "1 check passed · 0 blocking findings · 2 warning findings",
    );
  });

  it("directs an automatic incomplete scan to the details above its final result", () => {
    const report = createReport({
      outcome: "incomplete",
      exitCode: 2,
      summary: {
        passed: 0,
        warnings: 0,
        failed: 0,
        incomplete: 1,
        findings: [],
      },
      checks: [
        {
          checkId: "lint",
          status: "incomplete",
          incompleteDisposition: "block",
          durationMs: 2,
          findings: [],
          error: {
            code: "TYPED_LINT_PROJECT_MISMATCH",
            message:
              "Zedbee found TypeScript files outside its loaded projects.",
            path: "docs/config.mts",
            paths: ["docs/config.mts", "docs/theme.ts"],
            snapshot: "last-commit",
            projectPaths: ["tools/tsconfig.json"],
          },
        },
      ],
    });
    const output = renderText(report, {
      width: 60,
      color: false,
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
    });

    expect(output.indexOf("INCOMPLETE CHECKS")).toBeLessThan(
      output.indexOf("SCAN RESULT"),
    );
    expect(output).toContain("Checked version: Previous commit");
    expect(output).toContain("Loaded project: tools/tsconfig.json");
    expect(output).toContain("Affected files: 2");
    expect(output).toContain("docs/config.mts");
    expect(output).toContain("docs/theme.ts");
    expect(output).toMatch(
      /A required check could not finish\. Review INCOMPLETE CHECKS\s+above for details\. Commit blocked\./u,
    );
  });

  it("prints fixed complete-output callouts and every finding when automatic report persistence fails", () => {
    const first = createFinding({ id: "first", rule: "first" });
    const second = createFinding({ id: "second", rule: "second" });
    const report = createReport({
      outcome: "blocked",
      exitCode: 1,
      summary: {
        passed: 0,
        warnings: 0,
        failed: 2,
        incomplete: 0,
        findings: [first, second],
      },
      presentationPolicy: {
        terminalFindingLimit: 1,
        temporaryReportMaxAge: "24h",
        persistSourceExcerpts: false,
        agentGuidance: {
          opening: "Read the report.",
          nextStep: "Use the report.",
        },
      },
    });
    const output = renderText(report, {
      width: 100,
      color: false,
      presentation: {
        automatic: true,
        reportStatus: "unavailable",
        findings: [first, second],
        totalFindingCount: 2,
        abbreviated: false,
        completeOutputFallback: true,
        warnings: [
          {
            code: "TEMP_REPORT_WRITE_FAILED",
            message: "The temporary report could not be written.",
          },
        ],
      },
    });

    expect(output.match(/REPORT UNAVAILABLE/g)).toHaveLength(2);
    expect(output).toContain(
      "The terminal output is the complete source of truth.",
    );
    expect(output).toContain("first");
    expect(output).toContain("second");
    expect(output).not.toContain("AGENT GUIDANCE");
    expect(output).not.toContain("AGENT NEXT STEP");
    expect(output).not.toContain("/private/tmp/zedbee-reports/complete.json");
  });

  it("integrates abbreviated automatic commands into the closing callout once", () => {
    const finding = createFinding({
      check: "lint",
      automaticFix: {
        available: true,
        command: ["npx", "--no-install", "zedbee", "fix", "lint"],
        scope: "finding",
        writes: "working-tree",
        stagesChanges: false,
      },
    });
    const reportPath = "/private/tmp/zedbee-reports/complete.json";
    const output = renderText(
      createReport({
        outcome: "blocked",
        exitCode: 1,
        summary: {
          passed: 0,
          warnings: 0,
          failed: 2,
          incomplete: 0,
          findings: [finding, createFinding({ id: "hidden" })],
        },
        presentationPolicy: {
          terminalFindingLimit: 1,
          temporaryReportMaxAge: "24h",
          persistSourceExcerpts: false,
          agentGuidance: { opening: "", nextStep: "Apply the managed fix." },
        },
      }),
      {
        width: 100,
        color: false,
        presentation: {
          automatic: true,
          reportStatus: "available",
          findings: [finding],
          totalFindingCount: 2,
          abbreviated: true,
          reportPath,
          maximumAge: "24h",
          warnings: [],
        },
      },
    );

    expect(output).not.toContain("NEXT STEPS");
    expect(output.match(/Showing 1 of 2 findings\./gu)).toHaveLength(1);
    expect(output.match(/complete\.json/gu)).toHaveLength(1);
    expect(output.match(/npx --no-install zedbee fix lint/gu)).toHaveLength(1);
    expect(output.indexOf("AGENT NEXT STEP")).toBeLessThan(
      output.indexOf("npx --no-install zedbee fix lint"),
    );
  });

  it("provides neutral outcome-aware guidance for abbreviated reports", () => {
    const base = {
      shown: 25,
      total: 712,
      reportPath: "/temporary/path/zedbee-report.json",
      maximumAge: "24h",
    } as const;

    expect(nextStepsLines({ ...base, outcome: "blocked" })).toEqual([
      "NEXT STEPS",
      "",
      "Showing 25 of 712 findings.",
      'Full report: "/temporary/path/zedbee-report.json"',
      "Zedbee will remove this report on the first run after 24 hours.",
      "The operating system may remove it sooner.",
      "",
      "Fix every blocking finding, stage the changes, then run Zedbee again.",
      "The terminal output is abbreviated; do not treat it as the complete report.",
    ]);
    expect(nextStepsLines({ ...base, outcome: "pass" })).toContain(
      "Review every warning, make any appropriate changes, and run Zedbee again when changes are made.",
    );
    expect(nextStepsLines({ ...base, outcome: "incomplete" })).toContain(
      "Restore every required incomplete check, then run Zedbee again.",
    );
    expect(nextStepsLines({ ...base, outcome: "incomplete" })).toContain(
      "Do not treat the scan as clean.",
    );
    expect(
      nextStepsLines({ ...base, outcome: "blocked" }).join("\n"),
    ).not.toMatch(/\bAI\b|Claude|Codex|Copilot/iu);
    expect(
      nextStepsLines({ ...base, outcome: "blocked", maximumAge: "1h" }),
    ).toContain(
      "Zedbee will remove this report on the first run after 1 hour.",
    );
  });

  it("lists each managed fix command once in abbreviated next steps", () => {
    const lines = nextStepsLines({
      outcome: "blocked",
      shown: 2,
      total: 3,
      reportPath: "/temporary/path/zedbee-report.json",
      maximumAge: "24h",
      automaticFixes: [
        {
          available: true,
          command: ["npx", "--no-install", "zedbee", "fix", "lint"],
          scope: "finding",
          writes: "working-tree",
          stagesChanges: false,
        },
        {
          available: true,
          command: ["npx", "--no-install", "zedbee", "fix", "lint"],
          scope: "finding",
          writes: "working-tree",
          stagesChanges: false,
        },
        {
          available: true,
          command: ["npx", "--no-install", "zedbee", "fix", "formatting"],
          scope: "working-file",
          writes: "working-tree",
          stagesChanges: false,
        },
      ],
    } as Parameters<typeof nextStepsLines>[0]);

    expect(lines).toContain(
      "Managed fix commands write the working tree; they do not stage changes.",
    );
    expect(
      lines.filter((line) => line === "npx --no-install zedbee fix lint"),
    ).toHaveLength(1);
    expect(
      lines.filter((line) => line === "npx --no-install zedbee fix formatting"),
    ).toHaveLength(1);
  });

  it("renders only preview findings while retaining canonical diagnostics and disclosures", () => {
    const shown = createFinding({ id: "shown", rule: "shown-rule" });
    const hidden = createFinding({ id: "hidden", rule: "hidden-rule" });
    const report = createReport({
      outcome: "incomplete",
      exitCode: 2,
      checks: [
        {
          checkId: "vulnerabilities",
          status: "incomplete",
          incompleteDisposition: "block",
          durationMs: 2,
          findings: [],
          error: {
            code: "OSV_UNAVAILABLE",
            message: "OSV is temporarily unavailable.",
          },
        },
      ],
      summary: {
        passed: 4,
        warnings: 3,
        failed: 2,
        incomplete: 1,
        findings: [shown, hidden],
      },
      networkDisclosures: [
        {
          checkId: "vulnerabilities",
          target: ".",
          services: ["api.osv.dev"],
          metadata: ["package names"],
        },
      ],
    });
    const presentation: TerminalPresentation = {
      automatic: true,
      reportStatus: "available",
      findings: [shown],
      totalFindingCount: 2,
      abbreviated: true,
      reportPath: "/private/tmp/zedbee-reports/hash/full.json",
      maximumAge: "24h",
      warnings: [],
    };

    const output = renderText(report, {
      width: 80,
      color: false,
      presentation,
    });

    expect(output).toContain("SCAN RESULT");
    expect(output).toContain(
      "4 checks passed · 2 blocking findings · 3 warning findings",
    );
    expect(output).toContain("OSV UNAVAILABLE");
    expect(output).toContain("DISCLOSURES");
    expect(output).toContain("shown-rule");
    expect(output.replace(/\s+/gu, " ")).toContain(
      "1 more blocking finding: formatting / hidden-rule.",
    );
    expect(output).toContain("COMPLETE REPORT");
  });

  it("renders maintenance warnings even when terminal output is complete", () => {
    const report = createReport();
    const cleanupPath =
      "/private/tmp/zedbee-reports/0123456789abcdef0123456789abcdef/stuck.json";
    const presentation: TerminalPresentation = {
      automatic: false,
      reportStatus: "not-requested",
      findings: report.summary.findings,
      totalFindingCount: 0,
      abbreviated: false,
      warnings: [
        {
          code: "TEMP_REPORT_CLEANUP_FAILED",
          message: "A retained report could not be removed.",
          path: cleanupPath,
        },
      ],
    };

    const output = renderText(report, {
      width: 40,
      color: false,
      presentation,
    });

    expect(output).toContain("REPORT MAINTENANCE WARNING");
    expect(output.replaceAll(/\s/gu, "")).toContain(
      "A retained report could not be removed.".replaceAll(/\s/gu, ""),
    );
    expect(output.match(/Path:/gu)).toHaveLength(1);
    expect(output.replaceAll(/\s/gu, "")).toContain(
      cleanupPath.replaceAll(/\s/gu, ""),
    );
    expect(output).not.toContain("NEXT STEPS");
  });

  it("ends automatic report persistence failure with a fixed complete-output notice", () => {
    const finding = createFinding({ id: "complete", rule: "complete-rule" });
    const report = createReport({
      summary: {
        passed: 0,
        warnings: 0,
        failed: 1,
        incomplete: 0,
        findings: [finding],
      },
    });
    const presentation: TerminalPresentation = {
      automatic: true,
      reportStatus: "unavailable",
      findings: report.summary.findings,
      totalFindingCount: report.summary.findings.length,
      abbreviated: false,
      completeOutputFallback: true,
      warnings: [
        {
          code: "TEMP_REPORT_WRITE_FAILED",
          message: "Temporary-report tracking could not be saved.",
        },
      ],
    };

    const output = renderText(report, {
      width: 80,
      color: false,
      presentation,
    });

    expect(output.match(/REPORT UNAVAILABLE/g)).toHaveLength(2);
    expect(output).toContain("REPORT WARNINGS");
    expect(
      output
        .trimEnd()
        .endsWith("The terminal output is the complete source of truth."),
    ).toBe(true);
  });

  it("renders a spaced report path as one opaque value at narrow width", () => {
    const finding = createFinding({ id: "shown", rule: "shown-rule" });
    const report = createReport({
      outcome: "blocked",
      exitCode: 1,
      summary: {
        passed: 0,
        warnings: 0,
        failed: 2,
        incomplete: 0,
        findings: [finding, createFinding({ id: "hidden" })],
      },
    });
    const reportPath =
      "/private/tmp/zedbee reports/0123456789abcdef0123456789abcdef/full report.json";
    const presentation: TerminalPresentation = {
      automatic: true,
      reportStatus: "available",
      findings: [finding],
      totalFindingCount: 2,
      abbreviated: true,
      reportPath,
      maximumAge: "24h",
      warnings: [],
    };

    const output = renderText(report, {
      width: 20,
      color: false,
      presentation,
    });

    expect(output).not.toMatch(/\u001B\[[0-9;]*m/u);
    expect(
      output.split("\n").filter((line) => line === reportPath),
    ).toHaveLength(1);
    expect(
      Math.max(
        ...output
          .split("\n")
          .filter((line) => line !== reportPath)
          .map(fixtureTerminalWidth),
      ),
    ).toBeLessThanOrEqual(20);
  });

  it.each([
    "/tmp/report\u001b[31m.json",
    "/tmp/report\n.json",
    "/tmp/report\u202e.json",
  ])("rejects an unsafe report path before rendering %j", (reportPath) => {
    expect(() =>
      nextStepsLines({
        shown: 1,
        total: 2,
        outcome: "blocked",
        reportPath,
        maximumAge: "24h",
      }),
    ).toThrow(/safe temporary report path display text/u);
  });
});
