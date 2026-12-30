import { Box } from "ink";
import type { TerminalPresentation } from "../../../reports/presentation.js";
import type { ReportMaintenanceWarning } from "../../../reports/temporary/common.js";
import { TonedText } from "../../../shared/ui/toned-text.js";
import { reportPathLines } from "./report-path-lines.js";
import { countNoun } from "../../../shared/count-label.js";

function MaintenanceWarning({
  warning,
  width,
  color,
  marginTop,
}: {
  readonly warning: ReportMaintenanceWarning;
  readonly width: number;
  readonly color: boolean;
  readonly marginTop: number;
}) {
  const pathLines =
    warning.path === undefined
      ? []
      : reportPathLines("Path", warning.path, width);
  return (
    <Box flexDirection="column" width={width} marginTop={marginTop}>
      <TonedText bold tone="warning" color={color}>
        REPORT MAINTENANCE WARNING
      </TonedText>
      <TonedText tone="secondary" color={color}>
        {warning.code.replaceAll("_", " ")}
      </TonedText>
      <TonedText tone="primary" color={color}>
        Issue: {warning.message}
      </TonedText>
      {pathLines.map((line, index) => (
        <TonedText key={`path:${index}`} tone="secondary" color={color}>
          {line}
        </TonedText>
      ))}
    </Box>
  );
}

export function MaintenanceWarnings({
  warnings,
  width,
  color,
}: {
  readonly warnings: readonly ReportMaintenanceWarning[];
  readonly width: number;
  readonly color: boolean;
}) {
  if (warnings.length === 0) return null;
  return (
    <Box flexDirection="column" width={width} marginTop={1}>
      {warnings.map((warning, index) => (
        <MaintenanceWarning
          key={`${warning.code}:${warning.path ?? ""}:${index}`}
          warning={warning}
          width={width}
          color={color}
          marginTop={index === 0 ? 0 : 1}
        />
      ))}
    </Box>
  );
}

/** Says why there is no saved report, and that nothing was left out. */
export function DeliveryFallback({
  presentation,
  width,
  color,
}: {
  readonly presentation: TerminalPresentation | undefined;
  readonly width: number;
  readonly color: boolean;
}) {
  if (presentation?.completeOutputFallback !== true) return null;
  const count = presentation.totalFindingCount;
  const findingLabel = countNoun(count, "finding is", "findings are");
  return (
    <Box flexDirection="column" width={width} marginTop={1}>
      <TonedText bold tone="warning" color={color}>
        REPORT DELIVERY WARNING
      </TonedText>
      <TonedText tone="primary" color={color}>
        Zedbee could not safely retain the temporary report, so it was removed.
      </TonedText>
      <TonedText tone="primary" color={color}>
        Nothing was hidden; all {count} {findingLabel} shown above.
      </TonedText>
    </Box>
  );
}
