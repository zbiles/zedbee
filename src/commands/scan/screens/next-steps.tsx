import {
  HEADINGS,
  REPORT_PATH_PREFIX,
  type TerminalPresentation,
  managedFixGuidanceLines,
  nextStepsLines,
  buildScanResultSections,
  type ScanReport,
} from "../../../features/reports/index.js";
import { defined } from "../../../shared/defined.js";
import { Box, Text } from "ink";
import { TonedText } from "../../../shared/ui/toned-text.js";
import { reportPathLines } from "./report-path-lines.js";

interface NextStepsProps {
  readonly report: ScanReport;
  readonly presentation: TerminalPresentation;
  readonly width: number;
  readonly color: boolean;
}

/** The heading, then the lines, of the steps this presentation calls for. */
function stepLines({
  report,
  presentation,
}: NextStepsProps): readonly string[] {
  const { automaticFixes } = buildScanResultSections(report, presentation);
  const { installedCliCommand } = report;
  if (!presentation.abbreviated) {
    const managedFixes = managedFixGuidanceLines(
      automaticFixes,
      installedCliCommand,
    );
    return managedFixes.length === 0
      ? []
      : [HEADINGS.nextStep, ...managedFixes];
  }
  if (
    presentation.reportPath === undefined ||
    presentation.maximumAge === undefined
  ) {
    return [];
  }
  return nextStepsLines({
    outcome: report.outcome,
    mode: report.mode,
    shown: presentation.findings.length,
    total: presentation.totalFindingCount,
    reportPath: presentation.reportPath,
    maximumAge: presentation.maximumAge,
    automaticFixes,
    ...defined({ installedCliCommand }),
  });
}

function StepLine({
  line,
  reportPath,
  width,
  color,
}: {
  readonly line: string;
  readonly reportPath: string | undefined;
  readonly width: number;
  readonly color: boolean;
}) {
  if (line === "") return <Text> </Text>;
  if (reportPath === undefined || !line.startsWith(REPORT_PATH_PREFIX)) {
    return (
      <TonedText tone="primary" color={color}>
        {line}
      </TonedText>
    );
  }
  return (
    <Box flexDirection="column" width={width}>
      {reportPathLines("Full report", reportPath, width).map(
        (pathLine, index) => (
          <TonedText key={index} tone="primary" color={color}>
            {pathLine}
          </TonedText>
        ),
      )}
    </Box>
  );
}

export function NextSteps(props: NextStepsProps) {
  const { presentation, width, color } = props;
  const [heading, ...lines] = stepLines(props);
  if (heading === undefined) return null;
  return (
    <Box flexDirection="column" width={width} marginTop={1}>
      <TonedText bold tone="secondary" color={color}>
        {heading}
      </TonedText>
      {lines.map((line, index) => (
        <StepLine
          key={`${line}:${index}`}
          line={line}
          reportPath={presentation.reportPath}
          width={width}
          color={color}
        />
      ))}
    </Box>
  );
}
