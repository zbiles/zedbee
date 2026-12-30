import type { CommandIO } from "../../../src/commands/shared/command-io.js";
import { type ScanCommandDependencies } from "../../../src/commands/scan/command.js";
import type { InkRenderOptions } from "../../../src/commands/shared/ink-options.js";
import type { TerminalPresentation } from "../../../src/reports/presentation.js";
import type { ScanReport } from "../../../src/scan/report.js";
import { createFinding, createReport } from "../../helpers/scan-report.js";

export function io(tty: boolean): Omit<CommandIO, "width"> & {
  width: number;
  stdout: string[];
  stderr: string[];
} {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdinIsTTY: tty,
    stdoutIsTTY: tty,
    width: 80,
    env: {},
    stdout,
    stderr,
    writeStdout: (value) => stdout.push(value),
    writeStderr: (value) => stderr.push(value),
  };
}

export function dependencies(
  renderInk: (
    report: ScanReport,
    options: InkRenderOptions,
    presentation?: TerminalPresentation,
  ) => Promise<void> = async () => undefined,
): ScanCommandDependencies {
  return {
    resolveRepositoryRoot: async () => "/repo",
    scan: async () => createReport(),
    openInk: async (options) => ({
      update() {},
      finish: (report, presentation) =>
        renderInk(report, options, presentation),
      async close() {},
    }),
    preparePresentation: async (report) => completePresentation(report),
  };
}

export function reportWithFindings(count: number): ScanReport {
  const findings = Array.from({ length: count }, (_, index) =>
    createFinding({
      id: `finding-${index + 1}`,
      rule: `rule-${index + 1}`,
      location: { file: `src/file-${index + 1}.ts`, startLine: index + 1 },
    }),
  );
  return createReport({
    outcome: "blocked",
    exitCode: 1,
    summary: {
      passed: 0,
      warnings: 0,
      failed: count,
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

export function completePresentation(report: ScanReport): TerminalPresentation {
  return {
    automatic: false,
    reportStatus: "not-requested",
    findings: report.summary.findings,
    totalFindingCount: report.summary.findings.length,
    abbreviated: false,
    warnings: [],
  };
}
