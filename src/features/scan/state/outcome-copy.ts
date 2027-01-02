import { gatesCommit } from "#src/core/catalog/scan-mode.js";
import { countNoun } from "#src/shared/count-label.js";
import { type ScanReport, HEADINGS } from "#src/features/reports/index.js";
import {
  scanOutcomeHeading,
  scanOutcomeDetail,
  scanResultCountLine,
  allowedScanDetail,
  noCompletedChecksText,
  coverageLine,
} from "../domain/report/sections/check-coverage.js";
import { emptyChangesCopy } from "../domain/report/sections/source-identity.js";

export function copyFor(
  report: ScanReport,
  narrow: boolean,
): readonly [string, string, string] {
  const { passed, warnings } = report.summary;
  const warningLabel = countNoun(warnings, "warning");
  if (report.outcome === "blocked") {
    return [
      gatesCommit(report.mode)
        ? HEADINGS.blockedPersonality
        : scanOutcomeHeading(report),
      narrow && gatesCommit(report.mode)
        ? "Commit blocked."
        : scanOutcomeDetail(report),
      scanResultCountLine(report, true),
    ];
  }
  if (report.outcome === "incomplete") {
    return [
      HEADINGS.scanIncomplete,
      narrow && gatesCommit(report.mode)
        ? "Commit blocked."
        : scanOutcomeDetail(report),
      scanResultCountLine(report, true),
    ];
  }
  if (report.changedFileCount === 0) {
    return [
      gatesCommit(report.mode)
        ? HEADINGS.allowedPersonality
        : scanOutcomeHeading(report),
      emptyChangesCopy(report),
      "0 passed · 0 warnings",
    ];
  }
  return [
    gatesCommit(report.mode)
      ? HEADINGS.allowedPersonality
      : scanOutcomeHeading(report),
    narrow && allowedScanDetail(report) === "All checks passed. Commit allowed."
      ? "Commit allowed."
      : allowedScanDetail(report),
    `${report.summary.passed === 0 && report.checks.every((check) => check.status !== "completed") ? noCompletedChecksText(report) : `${passed} passed`} · ${warnings} ${warningLabel} · ${coverageLine(report)}`,
  ];
}
