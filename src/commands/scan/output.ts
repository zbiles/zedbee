import { HEADINGS } from "../../reports/headings.js";
import { terminalColorEnabled } from "../../shared/ui/text/style.js";
import { renderSarif } from "../../reports/formats/sarif.js";
import { renderText } from "../../reports/formats/text.js";
import { renderJson } from "../../reports/formats/json.js";
import type { TerminalPresentation } from "../../reports/presentation.js";
import { opaqueTemporaryReportPath } from "../../reports/report-path.js";
import type { ReportMaintenanceWarning } from "../../reports/temporary/common.js";
import type { ScanReport } from "../../scan/report.js";
import { compactRebaseLine } from "./rebase-output.js";
import { closeSession, type PreparedScanRun } from "./run.js";
import type { CommandIO } from "../../shared/command/command-io.js";

function renderMaintenanceWarnings(
  warnings: readonly ReportMaintenanceWarning[],
): string {
  if (warnings.length === 0) return "";
  return `${warnings
    .flatMap((warning) => [
      HEADINGS.reportMaintenance,
      warning.code.replaceAll("_", " "),
      `Issue: ${warning.message}`,
      ...(warning.path === undefined
        ? []
        : [`Path: ${opaqueTemporaryReportPath(warning.path)}`]),
    ])
    .join("\n")}\n`;
}

function writeMaintenanceWarnings(
  io: CommandIO,
  warnings: readonly ReportMaintenanceWarning[],
): void {
  const output = renderMaintenanceWarnings(warnings);
  if (output !== "") io.writeStderr(output);
}

function writeTextReport(
  run: PreparedScanRun,
  report: ScanReport,
  presentation: TerminalPresentation,
): void {
  run.io.writeStdout(
    renderText(report, {
      width: run.io.width,
      color: terminalColorEnabled(
        run.options.color,
        run.io.stdoutIsTTY,
        run.io.env,
      ),
      presentation,
    }),
  );
}

/** Finishes the Ink session, or prints the full text report if it failed. */
async function finishInkReport(
  run: PreparedScanRun,
  report: ScanReport,
  presentation: TerminalPresentation,
): Promise<void> {
  if (!run.renderingFailed) {
    try {
      await run.session?.finish(report, presentation);
    } catch (error) {
      if (run.options.signal?.aborted === true) throw error;
      run.renderingFailed = true;
    }
  }
  await closeSession(run);
  run.options.signal?.throwIfAborted();
  if (run.renderingFailed) {
    writeTextReport(run, report, {
      ...presentation,
      automatic: false,
      findings: report.summary.findings,
      abbreviated: false,
    });
  }
}

export async function writeScanReport(
  run: PreparedScanRun,
  report: ScanReport,
  presentation: TerminalPresentation,
): Promise<void> {
  const { compactRebase, format, io } = run;
  const compactLine = compactRebase
    ? compactRebaseLine(report, presentation)
    : undefined;
  if (compactLine !== undefined) {
    io.writeStdout(`${compactLine}\n`);
  } else if (compactRebase && format === "ink") {
    writeTextReport(run, report, presentation);
  } else if (format === "json") {
    const json = renderJson(report);
    io.writeStdout(json);
    writeMaintenanceWarnings(io, presentation.warnings);
  } else if (format === "sarif") {
    const sarif = renderSarif(report);
    io.writeStdout(`${sarif}\n`);
    writeMaintenanceWarnings(io, presentation.warnings);
  } else if (format === "text") {
    writeTextReport(run, report, presentation);
  } else {
    await finishInkReport(run, report, presentation);
  }
}
