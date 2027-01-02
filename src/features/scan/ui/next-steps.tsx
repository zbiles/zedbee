import {
  REPORT_PATH_PREFIX,
  type ScanReport,
} from "#src/features/reports/index.js";
import type { TerminalPresentation } from "../domain/report/presentation.js";
import { Box, Text } from "ink";
import { TonedText } from "#src/shared/ui/toned-text.js";
import { reportPathLines } from "../state/report-path-lines.js";
import { stepLines } from "../state/next-step-lines.js";

export interface NextStepsProps {
  readonly report: ScanReport;
  readonly presentation: TerminalPresentation;
  readonly width: number;
  readonly color: boolean;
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
