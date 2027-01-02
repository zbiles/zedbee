import { HEADINGS } from "#src/features/reports/index.js";
import type { CheckResult } from "#src/core/findings/types.js";
import {
  hookUpdateNotice,
  HOOK_UPDATE_TITLE,
} from "#src/features/hooks/index.js";
import type { ScanReport } from "#src/features/reports/index.js";
import { countNoun } from "#src/shared/count-label.js";
import { wrapPrefixedTerminalWords as wrapWords } from "#src/shared/text/cells.js";
import type { TerminalPresentation } from "#src/features/scan/domain/report/presentation.js";
import { skippedCheckSummaries } from "#src/features/scan/domain/report/sections/check-coverage.js";
import { networkDisclosureSentence } from "#src/features/scan/domain/report/sections/network-disclosure.js";
import type { ReportMaintenanceWarning } from "#src/features/reports/index.js";
import { descriptionLines } from "./findings.js";
import { opaquePathLines } from "./report-paths.js";

function disclosureSentenceLines(
  disclosures: ScanReport["networkDisclosures"],
  width: number,
): string[] {
  return disclosures.flatMap((disclosure) =>
    wrapWords(networkDisclosureSentence(disclosure), width, "  "),
  );
}

export function disclosureSectionLines(
  heading: "NETWORK DISCLOSURE" | "DISCLOSURES",
  disclosures: ScanReport["networkDisclosures"],
  width: number,
): string[] {
  if (disclosures.length === 0) return [];
  return ["", heading, ...disclosureSentenceLines(disclosures, width)];
}

function warningBodyLines(
  warning: ReportMaintenanceWarning,
  width: number,
): string[] {
  return [
    ...wrapWords(warning.code.replaceAll("_", " "), width),
    ...descriptionLines("Issue", warning.message, width),
    ...(warning.path === undefined
      ? []
      : opaquePathLines("Path", warning.path, width)),
  ];
}

export function maintenanceWarningLines(
  warnings: readonly ReportMaintenanceWarning[],
  width: number,
): string[] {
  if (warnings.length === 0) return [];
  return warnings.flatMap((warning) => [
    "",
    HEADINGS.reportMaintenance,
    ...warningBodyLines(warning, width),
  ]);
}

export function reportWarningsSectionLines(
  warnings: readonly ReportMaintenanceWarning[],
  width: number,
): string[] {
  if (warnings.length === 0) return [];
  return [
    "",
    HEADINGS.reportWarnings,
    ...warnings.flatMap((warning, index) => [
      ...(index === 0 ? [] : [""]),
      ...warningBodyLines(warning, width),
    ]),
  ];
}

export function skippedReasonLines(
  checks: readonly CheckResult[],
  width: number,
): string[] {
  const summaries = skippedCheckSummaries(checks);
  return summaries.length === 0
    ? []
    : [
        "",
        HEADINGS.skippedChecks,
        ...summaries.flatMap((line) => wrapWords(line, width)),
      ];
}

export function hookUpdateLines(report: ScanReport, width: number): string[] {
  const notice = hookUpdateNotice(report);
  return notice === undefined
    ? []
    : [
        "",
        HOOK_UPDATE_TITLE,
        ...wrapWords(notice.message, width),
        ...wrapWords(notice.remediation, width),
        "",
      ];
}

export function deliveryFallbackLines(
  presentation: TerminalPresentation | undefined,
  width: number,
): string[] {
  if (presentation?.completeOutputFallback !== true) return [];
  const count = presentation.totalFindingCount;
  const findingLabel = countNoun(count, "finding is", "findings are");
  return [
    "",
    HEADINGS.reportDelivery,
    ...wrapWords(
      "Zedbee could not safely retain the temporary report, so it was removed.",
      width,
    ),
    ...wrapWords(
      `Nothing was hidden; all ${count} ${findingLabel} shown above.`,
      width,
    ),
  ];
}
