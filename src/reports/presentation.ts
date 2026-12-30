import { comparePreviewFindings } from "./sections/finding-priority.js";
import { compareFindings } from "../findings/summarize.js";
import type { Finding } from "../findings/types.js";
import { renderJson } from "./formats/json.js";
import type { ScanReport } from "../scan/report.js";
import type {
  ReportingSurface as OutputFormat,
  RequestedOutputFormat,
} from "../scan/reporting-options.js";
import { parseTemporaryReportMaxAge } from "../configuration/report-age.js";
import { validateTemporaryReportPath } from "./report-path.js";
import type {
  ReportMaintenanceWarning,
  ReportMaintenanceDiagnostics,
  TemporaryReportResult,
  TemporaryReportStore,
} from "./temporary/store.js";

export type TerminalReportStatus =
  "available" | "unavailable" | "not-requested";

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
    ...(input.maximumAge === undefined ? {} : { maximumAge: input.maximumAge }),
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
  const canPreview = supportsAbbreviation(
    options.requestedFormat,
    options.selectedFormat,
  );
  const abbreviated =
    limit !== "all" && orderedFindings.length > limit && canPreview;
  const shouldPersist =
    automatic || (options.requestedFormat === "ink" && abbreviated);
  const maintenanceRequest = {
    repositoryRoot: report.repositoryRoot,
    ...(options.diagnostics === true ? { diagnostics: true } : {}),
    maxAgeMs: parseTemporaryReportMaxAge(policy.temporaryReportMaxAge),
  };

  if (!shouldPersist) {
    const maintained = await options.store
      .maintain(maintenanceRequest)
      .catch((): TemporaryReportResult => ({
        warnings: [cleanupFailureWarning()],
      }));
    return presentation({
      automatic,
      reportStatus: "not-requested",
      findings: orderedFindings,
      totalFindingCount: orderedFindings.length,
      abbreviated: false,
      warnings: maintained.warnings,
      ...maintenanceDiagnosticsField(maintained),
    });
  }

  let json: string;
  try {
    json = renderJson(report, {
      includeSourceExcerpts: policy.persistSourceExcerpts,
    });
  } catch {
    const maintained = await options.store
      .maintain(maintenanceRequest)
      .catch((): TemporaryReportResult => ({ warnings: [] }));
    return presentation({
      automatic,
      reportStatus: "unavailable",
      findings: orderedFindings,
      totalFindingCount: orderedFindings.length,
      abbreviated: false,
      ...maintenanceDiagnosticsField(maintained),
      warnings: [...maintained.warnings, writeFailureWarning()],
      completeOutputFallback: true,
    });
  }

  const maintained = await options.store
    .maintain({ ...maintenanceRequest, json })
    .catch(() => undefined);
  if (maintained?.reportPath === undefined) {
    return presentation({
      automatic,
      reportStatus: "unavailable",
      findings: orderedFindings,
      totalFindingCount: orderedFindings.length,
      abbreviated: false,
      ...maintenanceDiagnosticsField(maintained),
      warnings:
        maintained === undefined
          ? [writeFailureWarning()]
          : maintained.warnings,
      completeOutputFallback: true,
    });
  }

  return presentation({
    automatic,
    reportStatus: "available",
    findings: abbreviated
      ? prioritizePreview(orderedFindings, limit)
      : orderedFindings,
    totalFindingCount: orderedFindings.length,
    abbreviated,
    warnings: maintained.warnings,
    ...maintenanceDiagnosticsField(maintained),
    reportPath: maintained.reportPath,
    maximumAge: policy.temporaryReportMaxAge,
  });
}
