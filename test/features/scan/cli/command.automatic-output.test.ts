import type { CommandIO } from "../../../../src/shared/command/command-io.js";
import { render } from "ink-testing-library";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { executeScanCommand } from "../../../../src/features/scan/cli/command.js";
import type { InkRenderOptions } from "../../../../src/features/scan/state/ink-options.js";
import type {
  PreparePresentationOptions,
  TerminalPresentation,
} from "../../../../src/features/scan/domain/report/presentation.js";
import type { ScanReport } from "../../../../src/features/reports/contract/scan-report.js";
import { ScanResultDashboard } from "../../../../src/features/scan/ui/result/dashboard.js";
import { createFinding, createReport } from "../../../helpers/scan-report.js";
import {
  io,
  dependencies,
  reportWithFindings,
  completePresentation,
} from "./command-fixture.js";

function reportWithMixedFindings(count: number): ScanReport {
  const findings = Array.from({ length: count }, (_, index) =>
    createFinding({
      id: `finding-${index + 1}`,
      rule: `rule-${index + 1}`,
      severity: index % 2 === 0 ? "error" : "warning",
      location: { file: `src/file-${index + 1}.ts`, startLine: index + 1 },
    }),
  );
  const failed = findings.filter(({ severity }) => severity === "error").length;
  const warnings = findings.length - failed;
  return createReport({
    outcome: "blocked",
    exitCode: 1,
    summary: {
      passed: 0,
      warnings,
      failed,
      incomplete: 0,
      findings,
    },
    checks: [
      {
        checkId: "formatting",
        status: "completed",
        durationMs: 4,
        findings,
      },
    ],
  });
}

it("provides the complete canonical report to telemetry despite a bounded finding preview", async () => {
  const report = reportWithFindings(40);
  const deps = dependencies();
  deps.scan = async () => report;
  deps.preparePresentation = async () => ({
    ...completePresentation(report),
    findings: report.summary.findings.slice(0, 25),
  });
  let observed = 0;
  let root = "";
  const code = await executeScanCommand(
    {
      cwd: "/repo",
      format: "text",
      color: false,
      animations: false,
      telemetryObserver: {
        observeRepository(value) {
          root = value;
        },
        scanReport(value) {
          observed = value.summary.findings.length;
        },
      },
    },
    io(false),
    deps,
  );
  expect(code).toBe(1);
  expect(root).toBe("/repo");
  expect(observed).toBe(40);
});

function automaticPresentation(
  report: ScanReport,
  overrides: Partial<TerminalPresentation> = {},
): TerminalPresentation {
  const reportAvailable = overrides.reportStatus !== "unavailable";
  return {
    automatic: true,
    reportStatus: "available",
    findings: report.summary.findings,
    totalFindingCount: report.summary.findings.length,
    abbreviated: false,
    ...(reportAvailable
      ? {
          reportPath: "/tmp/zedbee-reports/hash/complete.json",
          maximumAge: "24h",
        }
      : {}),
    warnings: [],
    ...overrides,
  };
}

function renderAutomaticInk(
  terminal: CommandIO,
): (
  report: ScanReport,
  options: InkRenderOptions,
  presentation?: TerminalPresentation,
) => Promise<void> {
  return async (report, options, presentation) => {
    expect(options).toEqual({
      requestedFormat: "auto",
      color: false,
      animations: false,
      width: 120,
    });
    expect(presentation?.automatic).toBe(true);
    if (presentation === undefined) {
      throw new TypeError("Automatic Ink rendering requires a presentation");
    }
    const app = render(
      createElement(ScanResultDashboard, {
        report,
        presentation,
        width: options.width,
        color: options.color,
      }),
    );
    try {
      terminal.writeStdout(
        `${app.lastFrame() ?? ""}\n${presentation.reportPath ?? ""}\n`,
      );
    } finally {
      app.unmount();
    }
  };
}

describe("executeScanCommand", () => {
  it.each([
    ["text", false],
    ["ink", true],
  ] as const)(
    "delivers a successful zero-finding automatic %s result with a report path",
    async (selectedFormat, tty) => {
      const terminal = io(tty);
      terminal.width = tty ? 120 : 80;
      const report = createReport();
      const deps = dependencies(renderAutomaticInk(terminal));
      deps.preparePresentation = async (_report, options) => {
        expect(options).toEqual({
          requestedFormat: "auto",
          selectedFormat,
        });
        return automaticPresentation(report);
      };

      const exitCode = await executeScanCommand(
        { cwd: "/repo", format: "auto", color: false, animations: false },
        terminal,
        deps,
      );

      const output = terminal.stdout.join("");
      expect(exitCode).toBe(0);
      expect(output).toContain("COMMIT ALLOWED");
      expect(output.match(/COMPLETE REPORT/gu)).toHaveLength(1);
      expect(output.match(/complete\.json/gu)).toHaveLength(1);
      if (selectedFormat === "ink") {
        expect(output).toContain("▀▀▀▀█ █▀▀▀▀");
      } else {
        expect(output).not.toContain("▀▀▀▀█ █▀▀▀▀");
      }
    },
  );

  it.each([
    ["text", false],
    ["ink", true],
  ] as const)(
    "bounds 26 mixed findings in automatic %s output and points to the complete report",
    async (selectedFormat, tty) => {
      const terminal = io(tty);
      terminal.width = tty ? 120 : 80;
      const report = reportWithMixedFindings(26);
      const deps = dependencies(renderAutomaticInk(terminal));
      deps.scan = async () => report;
      deps.preparePresentation = async (_report, options) => {
        expect(options).toEqual({
          requestedFormat: "auto",
          selectedFormat,
        });
        return {
          automatic: true,
          reportStatus: "available",
          findings: report.summary.findings.slice(0, 25),
          totalFindingCount: 26,
          abbreviated: true,
          reportPath: "/tmp/zedbee-reports/hash/complete.json",
          maximumAge: "24h",
          warnings: [],
        };
      };

      const exitCode = await executeScanCommand(
        { cwd: "/repo", format: "auto", color: false, animations: false },
        terminal,
        deps,
      );

      const output = terminal.stdout.join("");
      expect(exitCode).toBe(1);
      expect(output).toContain("Showing 25 of 26 findings.");
      expect(output).toContain("/tmp/zedbee-reports/hash/complete.json");
      expect(output).toContain("rule-25");
      expect(output.replace(/\s+/gu, " ")).toContain(
        "1 more warning finding: formatting / rule-26.",
      );
      if (selectedFormat === "ink") {
        expect(output).toContain("▀▀▀▀█ █▀▀▀▀");
      } else {
        expect(output).not.toContain("▀▀▀▀█ █▀▀▀▀");
      }
    },
  );

  it.each(["text", "json", "sarif"] as const)(
    "keeps explicit %s output complete while advancing maintenance once",
    async (format) => {
      const terminal = io(false);
      const report = reportWithFindings(26);
      const deps = dependencies();
      deps.scan = async () => report;
      const preparations: Omit<PreparePresentationOptions, "store">[] = [];
      deps.preparePresentation = async (preparedReport, options) => {
        preparations.push(options);
        return completePresentation(preparedReport);
      };

      const exitCode = await executeScanCommand(
        { cwd: "/repo", format, color: false, animations: false },
        terminal,
        deps,
      );

      expect(exitCode).toBe(1);
      expect(preparations).toEqual([
        { requestedFormat: format, selectedFormat: format },
      ]);
      expect(terminal.stdout.join("")).toContain("rule-26");
    },
  );

  it.each([
    ["text", false],
    ["ink", true],
  ] as const)(
    "prints every finding and fixed automatic %s notices when report persistence fails",
    async (selectedFormat, tty) => {
      const terminal = io(tty);
      terminal.width = tty ? 120 : 80;
      const baseReport = reportWithMixedFindings(26);
      const report: ScanReport = {
        ...baseReport,
        presentationPolicy: {
          ...baseReport.presentationPolicy,
          agentGuidance: {
            opening: "Read the configured report path.",
            nextStep: "Continue from the configured report path.",
          },
        },
      };
      const deps = dependencies(renderAutomaticInk(terminal));
      deps.scan = async () => report;
      deps.preparePresentation = async () =>
        automaticPresentation(report, {
          reportStatus: "unavailable",
          abbreviated: false,
          completeOutputFallback: true,
          warnings: [
            {
              code: "TEMP_REPORT_WRITE_FAILED",
              message: "The complete report could not be written.",
            },
          ],
        });

      const exitCode = await executeScanCommand(
        { cwd: "/repo", format: "auto", color: false, animations: false },
        terminal,
        deps,
      );

      const output = terminal.stdout.join("");
      expect(exitCode).toBe(1);
      expect(output).toContain("rule-1");
      expect(output).toContain("rule-26");
      expect(output.match(/REPORT UNAVAILABLE/gu)).toHaveLength(2);
      expect(output).toContain("REPORT WARNINGS");
      expect(output).toContain("The complete report could not be written.");
      expect(output).not.toContain("AGENT GUIDANCE");
      expect(output).not.toContain("AGENT NEXT STEP");
      expect(output).not.toContain("complete.json");
      if (selectedFormat === "ink") {
        expect(output).toContain("▀▀▀▀█ █▀▀▀▀");
      } else {
        expect(output).not.toContain("▀▀▀▀█ █▀▀▀▀");
      }
    },
  );

  it.each([
    ["text", false],
    ["ink", true],
  ] as const)(
    "retains automatic %s guidance and report paths when cleanup warns",
    async (selectedFormat, tty) => {
      const terminal = io(tty);
      terminal.width = tty ? 120 : 80;
      const report = createReport({
        presentationPolicy: {
          terminalFindingLimit: 25,
          temporaryReportMaxAge: "24h",
          persistSourceExcerpts: false,
          agentGuidance: {
            opening: "Read this report.",
            nextStep: "Continue from this report.",
          },
        },
      });
      const deps = dependencies(renderAutomaticInk(terminal));
      deps.scan = async () => report;
      deps.preparePresentation = async () =>
        automaticPresentation(report, {
          warnings: [
            {
              code: "TEMP_REPORT_CLEANUP_FAILED",
              message: "An expired report remains.",
              path: "/tmp/zedbee-reports/hash/expired.json",
            },
          ],
        });

      const exitCode = await executeScanCommand(
        { cwd: "/repo", format: "auto", color: false, animations: false },
        terminal,
        deps,
      );

      const output = terminal.stdout.join("");
      expect(exitCode).toBe(0);
      expect(output).toContain("AGENT GUIDANCE");
      expect(output).toContain("AGENT NEXT STEP");
      expect(output.match(/complete\.json/gu)).toHaveLength(1);
      expect(output).toContain("REPORT WARNINGS");
      expect(output).toContain("expired.json");
      if (selectedFormat === "ink") {
        expect(output).toContain("▀▀▀▀█ █▀▀▀▀");
      } else {
        expect(output).not.toContain("▀▀▀▀█ █▀▀▀▀");
      }
    },
  );

  it.each([
    ["blocked", "text", 1, false],
    ["blocked", "ink", 1, true],
    ["incomplete", "text", 2, false],
    ["incomplete", "ink", 2, true],
  ] as const)(
    "preserves canonical exit after automatic report failure for an %s scan in automatic %s",
    async (outcome, selectedFormat, expectedExitCode, tty) => {
      const terminal = io(tty);
      terminal.width = tty ? 120 : 80;
      const report: ScanReport = {
        ...reportWithFindings(1),
        outcome,
        exitCode: expectedExitCode,
      };
      const deps = dependencies(renderAutomaticInk(terminal));
      deps.scan = async () => report;
      deps.preparePresentation = async (_report, options) => {
        expect(options).toEqual({
          requestedFormat: "auto",
          selectedFormat,
        });
        return automaticPresentation(report, {
          reportStatus: "unavailable",
          completeOutputFallback: true,
          warnings: [
            {
              code: "TEMP_REPORT_WRITE_FAILED",
              message: "The complete report could not be written.",
            },
          ],
        });
      };

      const exitCode = await executeScanCommand(
        { cwd: "/repo", format: "auto", color: false, animations: false },
        terminal,
        deps,
      );

      expect(exitCode).toBe(expectedExitCode);
      const output = terminal.stdout.join("");
      expect(output).toContain("REPORT UNAVAILABLE");
      if (selectedFormat === "ink") {
        expect(output).toContain("▀▀▀▀█ █▀▀▀▀");
      } else {
        expect(output).not.toContain("▀▀▀▀█ █▀▀▀▀");
      }
    },
  );
});
