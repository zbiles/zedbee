import { HEADINGS } from "../../../../reports/headings.js";
import { Box } from "ink";
import type { TerminalPresentation } from "../../../../reports/presentation.js";
import {
  buildReportCallouts,
  type ReportCalloutLine,
} from "../../../../reports/sections/callouts.js";
import { buildScanResultSections } from "../../../../reports/sections/result-sections.js";
import type { ScanReport } from "../../../../scan/report.js";
import {
  brandedCommandContentWidth,
  BrandedCommandFrame,
  BrandedCommandPanel,
} from "../../../../terminal/branded-command-frame.js";
import { TonedText } from "../../../../terminal/toned-text.js";
import { ReportNotices } from "../../../shared/report-notices.js";
import { Callouts } from "./callouts.js";
import { HookUpdatePanel } from "./hook-update-panel.js";
import { OutcomePanel } from "./outcome-panel.js";
import {
  DisclosuresPanel,
  FindingPanel,
  IncompleteChecksPanel,
  ReportWarningsPanel,
} from "./panels.js";

interface DashboardProps {
  readonly report: ScanReport;
  readonly presentation: TerminalPresentation;
  readonly width: number;
  readonly color: boolean;
}

function PreviewNotes({
  notes,
  color,
}: {
  readonly notes: readonly string[];
  readonly color: boolean;
}) {
  return notes.map((note) => (
    <Box key={note} paddingX={2} marginY={1}>
      <TonedText tone="secondary" color={color}>
        {note}
      </TonedText>
    </Box>
  ));
}

function SectionPanels({ report, presentation, ...size }: DashboardProps) {
  const sections = buildScanResultSections(report, presentation);
  return (
    <>
      <FindingPanel
        title={HEADINGS.blockingFindings}
        findings={sections.blockingFindings}
        {...size}
      />
      <FindingPanel
        title={HEADINGS.warnings}
        findings={sections.warningFindings}
        {...size}
      />
      <PreviewNotes notes={sections.previewNotes} color={size.color} />
      <DisclosuresPanel disclosures={sections.disclosures} {...size} />
      <ReportWarningsPanel warnings={sections.reportWarnings} {...size} />
      <IncompleteChecksPanel checks={sections.incompleteChecks} {...size} />
    </>
  );
}

function NextStepsPanel({
  lines,
  width,
  color,
}: {
  readonly lines: readonly ReportCalloutLine[];
  readonly width: number;
  readonly color: boolean;
}) {
  if (lines.length === 0) return null;
  return (
    <BrandedCommandPanel title="NEXT STEPS" width={width} color={color}>
      <Callouts
        lines={lines}
        width={Math.max(1, width - 2)}
        color={color}
        paddingX={2}
      />
    </BrandedCommandPanel>
  );
}

export function ScanResultDashboard({
  report,
  presentation,
  width,
  color,
}: DashboardProps) {
  const panel = { width: brandedCommandContentWidth(width), color };
  const callouts = buildReportCallouts(
    presentation,
    report.presentationPolicy.agentGuidance,
    report,
  );
  return (
    <Box flexDirection="column" width={width}>
      <Callouts lines={callouts.opening} width={width} color={color} />
      <BrandedCommandFrame width={width} color={color}>
        <ReportNotices report={report} />
        <SectionPanels report={report} presentation={presentation} {...panel} />
        <OutcomePanel report={report} presentation={presentation} {...panel} />
        <HookUpdatePanel report={report} {...panel} />
        <NextStepsPanel lines={callouts.closing} {...panel} />
      </BrandedCommandFrame>
    </Box>
  );
}
