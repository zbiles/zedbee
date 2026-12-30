import type { ResolvedConfig } from "../configuration/resolved-config.js";
import { summarizeConfiguration } from "../configuration/summary.js";
import {
  PRECONFIGURATION_PRESENTATION_POLICY,
  type ScanPresentationPolicy,
  type ScanReport,
} from "./report.js";
import {
  shouldIncludeSourceExcerpts,
  shouldPersistSourceExcerpts,
} from "./reporting-options.js";
import type { RunScanOptions } from "./run-scan-options.js";

export type DiagnosticMessages =
  ResolvedConfig["reporting"]["diagnosticMessages"];

const diagnosticPolicyForPresentation = new WeakMap<
  object,
  DiagnosticMessages
>();

/** The message policy of the scan that produced `report`, once configured. */
export function diagnosticMessagesOf(
  report: ScanReport,
): DiagnosticMessages | undefined {
  return diagnosticPolicyForPresentation.get(report.presentationPolicy);
}

/** How a scan may be reported: safe defaults until its configuration loads. */
export class ScanPresentation {
  diagnosticMessages: DiagnosticMessages;
  includeSourceExcerpts = false;
  policy: ScanPresentationPolicy = PRECONFIGURATION_PRESENTATION_POLICY;

  constructor(private readonly options: RunScanOptions) {
    this.diagnosticMessages = options.diagnosticMessages ?? "contextual";
  }

  configure(config: ResolvedConfig): void {
    const { options } = this;
    const { reporting } = config;
    this.diagnosticMessages = reporting.diagnosticMessages;
    try {
      options.onConfigurationSummary?.(summarizeConfiguration(config));
    } catch {
      // Optional metadata observers cannot change the scan outcome.
    }
    this.includeSourceExcerpts = shouldIncludeSourceExcerpts(
      reporting.sourceExcerpts,
      options.reportingSurface,
      options.sourceExcerpts,
    );
    this.policy = Object.freeze({
      terminalFindingLimit: reporting.terminalFindingLimit,
      temporaryReportMaxAge: reporting.temporaryReportMaxAge,
      persistSourceExcerpts: shouldPersistSourceExcerpts(
        reporting.sourceExcerpts,
        options.sourceExcerpts,
      ),
      agentGuidance: reporting.agentGuidance,
    });
    diagnosticPolicyForPresentation.set(this.policy, this.diagnosticMessages);
  }
}
