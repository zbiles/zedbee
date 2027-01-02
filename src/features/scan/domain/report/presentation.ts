import type {
  ReportingSurface as OutputFormat,
  RequestedOutputFormat,
} from "#src/shared/command/output-format.js";
import { defined } from "#src/shared/defined.js";
import { comparePreviewFindings } from "./sections/finding-priority.js";
import { compareFindings } from "#src/core/findings/summarize.js";
import type { Finding } from "#src/core/findings/types.js";
import { renderJson } from "./formats/json.js";
import type { ScanReport } from "#src/features/reports/index.js";
import { parseTemporaryReportMaxAge } from "#src/core/configuration/report-age.js";
import { validateTemporaryReportPath } from "#src/features/reports/index.js";
import type { ReportMaintenanceWarning } from "#src/features/reports/index.js";
import type { ReportMaintenanceDiagnostics } from "#src/features/reports/index.js";
import type { TemporaryReportRequest } from "#src/features/reports/index.js";
import type { TemporaryReportResult } from "#src/features/reports/index.js";
import type { TemporaryReportStore } from "#src/features/reports/index.js";

type TerminalReportStatus = "available" | "unavailable" | "not-requested";

export interface TerminalPresentation {
  readonly maintenanceDiagnostics?: Readonly<ReportMaintenanceDiagnostics>;
  readonly automatic: boolean;
  readonly reportStatus: TerminalReportStatus;
  readonly findings: readonly Finding[];
  readonly totalFindingCount: number;
  readonly abbreviated: boolean;
  readonly reportPath?: string;
  readonly maximumAge?: string;
  readonly completeOutputFallback?: boolean;
  readonly warnings: readonly ReportMaintenanceWarning[];
}

export interface PreparePresentationOptions {
  readonly diagnostics?: boolean;
  readonly requestedFormat: RequestedOutputFormat;
  readonly selectedFormat: OutputFormat;
  readonly store: TemporaryReportStore;
}

function freezeWarnings(
  warnings: readonly ReportMaintenanceWarning[],
): readonly ReportMaintenanceWarning[] {
  return Object.freeze(
    warnings.map((warning) =>
      Object.freeze({
        ...warning,
        ...(warning.path === undefined
          ? {}
          : { path: validateTemporaryReportPath(warning.path) }),
      }),
    ),
  );
}

function presentation(input: {
  readonly maintenanceDiagnostics?: Readonly<ReportMaintenanceDiagnostics>;
  readonly automatic: boolean;
  readonly reportStatus: TerminalReportStatus;
  readonly findings: readonly Finding[];
  readonly totalFindingCount: number;
  readonly abbreviated: boolean;
  readonly warnings: readonly ReportMaintenanceWarning[];
  readonly reportPath?: string;
  readonly maximumAge?: string;
  readonly completeOutputFallback?: boolean;
}): TerminalPresentation {
  return Object.freeze({
    automatic: input.automatic,
    ...(input.maintenanceDiagnostics === undefined
      ? {}
      : {
          maintenanceDiagnostics: Object.freeze({
            ...input.maintenanceDiagnostics,
          }),
        }),
    reportStatus: input.reportStatus,
    findings: Object.freeze([...input.findings]),
    totalFindingCount: input.totalFindingCount,
    abbreviated: input.abbreviated,
    ...(input.reportPath === undefined
      ? {}
      : { reportPath: validateTemporaryReportPath(input.reportPath) }),
    ...defined({ maximumAge: input.maximumAge }),
    ...(input.completeOutputFallback ? { completeOutputFallback: true } : {}),
    warnings: freezeWarnings(input.warnings),
  });
}

function supportsAbbreviation(
  requestedFormat: RequestedOutputFormat,
  selectedFormat: OutputFormat,
): boolean {
  if (requestedFormat === "auto") {
    return selectedFormat === "ink" || selectedFormat === "text";
  }
  return requestedFormat === "ink" && selectedFormat === "ink";
}

function prioritizePreview(
  findings: readonly Finding[],
  limit: number,
): readonly Finding[] {
  return Object.freeze(
    [...findings].sort(comparePreviewFindings).slice(0, limit),
  );
}

function writeFailureWarning(): ReportMaintenanceWarning {
  return Object.freeze({
    code: "TEMP_REPORT_WRITE_FAILED",
    message: "The temporary report could not be written.",
  });
}

function cleanupFailureWarning(): ReportMaintenanceWarning {
  return Object.freeze({
    code: "TEMP_REPORT_CLEANUP_FAILED",
    message: "Temporary-report maintenance could not run.",
  });
}

function maintenanceDiagnosticsField(
  maintained: TemporaryReportResult | undefined,
): {
  readonly maintenanceDiagnostics?: Readonly<ReportMaintenanceDiagnostics>;
} {
  return maintained?.diagnostics === undefined
    ? {}
    : { maintenanceDiagnostics: maintained.diagnostics };
}

type PresentationInput = Parameters<typeof presentation>[0];

/** Runs routine cleanup when this format needs no complete report. */
async function presentWithoutReport(
  store: TemporaryReportStore,
  request: TemporaryReportRequest,
  complete: Pick<
    PresentationInput,
    "automatic" | "findings" | "totalFindingCount"
  >,
): Promise<TerminalPresentation> {
  const maintained = await store
    .maintain(request)
    .catch((): TemporaryReportResult => ({
      warnings: [cleanupFailureWarning()],
    }));
  return presentation({
    ...complete,
    reportStatus: "not-requested",
    abbreviated: false,
    warnings: maintained.warnings,
    ...maintenanceDiagnosticsField(maintained),
  });
}

export async function prepareTerminalPresentation(
  report: ScanReport,
  options: PreparePresentationOptions,
): Promise<TerminalPresentation> {
  const policy = report.presentationPolicy;
  const orderedFindings = Object.freeze(
    [...report.summary.findings].sort(compareFindings),
  );
  const limit = policy.terminalFindingLimit;
  const automatic = options.requestedFormat === "auto";
  const abbreviated =
    limit !== "all" &&
    orderedFindings.length > limit &&
    supportsAbbreviation(options.requestedFormat, options.selectedFormat);
  const maintenanceRequest = {
    repositoryRoot: report.repositoryRoot,
    ...(options.diagnostics === true ? { diagnostics: true } : {}),
    maxAgeMs: parseTemporaryReportMaxAge(policy.temporaryReportMaxAge),
  };
  const complete = {
    automatic,
    findings: orderedFindings,
    totalFindingCount: orderedFindings.length,
  };
  if (!automatic && !(options.requestedFormat === "ink" && abbreviated))
    return presentWithoutReport(options.store, maintenanceRequest, complete);

  /** Without a saved report, everything has to be shown here. */
  const unavailable = (
    maintained: TemporaryReportResult | undefined,
    warnings: readonly ReportMaintenanceWarning[],
  ) =>
    presentation({
      ...complete,
      reportStatus: "unavailable",
      abbreviated: false,
      ...maintenanceDiagnosticsField(maintained),
      warnings,
      completeOutputFallback: true,
    });

  let json: string;
  try {
    json = renderJson(report, {
      includeSourceExcerpts: policy.persistSourceExcerpts,
    });
  } catch {
    const maintained = await options.store
      .maintain(maintenanceRequest)
      .catch((): TemporaryReportResult => ({ warnings: [] }));
    return unavailable(maintained, [
      ...maintained.warnings,
      writeFailureWarning(),
    ]);
  }

  const maintained = await options.store
    .maintain({ ...maintenanceRequest, json })
    .catch(() => undefined);
  if (maintained?.reportPath === undefined)
    return unavailable(
      maintained,
      maintained?.warnings ?? [writeFailureWarning()],
    );
  return presentation({
    ...complete,
    reportStatus: "available",
    findings: abbreviated
      ? prioritizePreview(orderedFindings, limit)
      : orderedFindings,
    abbreviated,
    warnings: maintained.warnings,
    ...maintenanceDiagnosticsField(maintained),
    reportPath: maintained.reportPath,
    maximumAge: policy.temporaryReportMaxAge,
  });
}
