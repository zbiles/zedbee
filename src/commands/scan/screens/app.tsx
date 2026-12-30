import { Box } from "ink";
import { gatesCommit } from "../../../catalog/scan-mode.js";
import type { ScanEvent } from "../../../checks/dispatch/events.js";
import type { TerminalPresentation } from "../../../reports/presentation.js";
import { repairFindingForMode } from "../../../scan/comparison-repair.js";
import type { ScanReport } from "../../../scan/report.js";
import { TonedText } from "../../../terminal/toned-text.js";
import { OutcomeStrip } from "../../shared/outcome-strip.js";
import { ReportNotices } from "../../shared/report-notices.js";
import { networkDisclosureLine } from "../network-disclosure-line.js";
import { DeliveryFallback, MaintenanceWarnings } from "./delivery-warnings.js";
import { FindingsList } from "./findings-list.js";
import { IncompleteList } from "./incomplete-list.js";
import { LiveDashboard } from "./live/dashboard.js";
import type { ScanProgress } from "./live/progress.js";
import { NextSteps } from "./next-steps.js";

export interface ScanAppProps {
  events?: readonly ScanEvent[];
  progress?: ScanProgress;
  startedAt?: number;
  elapsedMs: number;
  width: number;
  color: boolean;
  animations: boolean;
  report?: ScanReport;
  presentation?: TerminalPresentation;
}

function instructionFor({ outcome, mode }: ScanReport): string {
  if (outcome === "pass") {
    return gatesCommit(mode) ? "✓ Commit allowed." : "✓ Scan passed.";
  }
  if (outcome !== "blocked") {
    return "✕ Restore the incomplete check, then scan again.";
  }
  if (mode === "base") {
    return "✕ Resolve the findings above, then scan the updated committed changes.";
  }
  return gatesCommit(mode)
    ? "✕ Resolve the findings above, then stage the result."
    : "✕ Resolve the findings above, then scan the working tree again.";
}

function Instruction({
  report,
  color,
}: {
  readonly report: ScanReport;
  readonly color: boolean;
}) {
  return (
    <Box marginTop={1}>
      <TonedText
        tone={report.outcome === "pass" ? "pass" : "failure"}
        color={color}
      >
        {instructionFor(report)}
      </TonedText>
    </Box>
  );
}

function NetworkDisclosures({
  disclosures,
  color,
}: {
  readonly disclosures: ScanReport["networkDisclosures"];
  readonly color: boolean;
}) {
  return disclosures.map((disclosure) => (
    <Box key={`${disclosure.checkId}:${disclosure.target}`} marginTop={1}>
      <TonedText tone="secondary" color={color}>
        {networkDisclosureLine(disclosure)}
      </TonedText>
    </Box>
  ));
}

function ScanResult({
  report,
  presentation,
  width,
  color,
}: {
  readonly report: ScanReport;
  readonly presentation: TerminalPresentation | undefined;
  readonly width: number;
  readonly color: boolean;
}) {
  const size = { width, color };
  const findings = (presentation?.findings ?? report.summary.findings).map(
    (finding) => repairFindingForMode(finding, report.mode),
  );
  return (
    <Box flexDirection="column" width={width}>
      <ReportNotices report={report} />
      <OutcomeStrip report={report} findings={findings} {...size} />
      <IncompleteList checks={report.checks} comparison={report} {...size} />
      <FindingsList findings={findings} {...size} />
      <NetworkDisclosures
        disclosures={report.networkDisclosures}
        color={color}
      />
      {presentation?.abbreviated === true ? null : (
        <Instruction report={report} color={color} />
      )}
      {presentation === undefined ? null : (
        <NextSteps report={report} presentation={presentation} {...size} />
      )}
      <MaintenanceWarnings warnings={presentation?.warnings ?? []} {...size} />
      <DeliveryFallback presentation={presentation} {...size} />
    </Box>
  );
}

export function ScanApp(props: ScanAppProps) {
  const { report, presentation, width, color } = props;
  if (report === undefined) return <LiveDashboard {...props} />;
  return (
    <ScanResult
      report={report}
      presentation={presentation}
      width={width}
      color={color}
    />
  );
}
