import { checkDefinition } from "../../../core/catalog/check-definitions.js";
import type { ReactNode } from "react";
import { Box } from "ink";
import type { Finding } from "../../../core/findings/types.js";
import { findingCheckLabel } from "../domain/report/sections/check-label.js";
import type { ThemeTone } from "../../../shared/ui/theme.js";
import { TonedText } from "../../../shared/ui/toned-text.js";

const DETAIL_INDENT = 3;

/** An indented label with its text wrapped in a column beside it. */
function DetailRow({
  label,
  labelWidth,
  width,
  tone,
  color,
  boldLabel = false,
  children,
}: {
  readonly label: string;
  readonly labelWidth: number;
  readonly width: number;
  readonly tone: ThemeTone;
  readonly color: boolean;
  readonly boldLabel?: boolean;
  readonly children: ReactNode;
}) {
  const indent = Math.min(DETAIL_INDENT, Math.max(0, width - 1));
  const contentWidth = Math.max(1, width - indent);
  return (
    <Box width={width}>
      <Box width={indent} flexShrink={0} />
      <Box width={contentWidth}>
        <Box width={labelWidth} flexShrink={0}>
          <TonedText bold={boldLabel} tone={tone} color={color}>
            {label}
          </TonedText>
        </Box>
        <Box
          width={Math.max(1, contentWidth - labelWidth)}
          flexDirection="column"
        >
          <TonedText tone={tone} color={color}>
            {children}
          </TonedText>
        </Box>
      </Box>
    </Box>
  );
}

function FindingText({
  label,
  value,
  width,
  color,
}: {
  readonly label: string;
  readonly value: string;
  readonly width: number;
  readonly color: boolean;
}) {
  return (
    <DetailRow
      label={label}
      labelWidth={Array.from(label).length}
      width={width}
      tone="primary"
      color={color}
      boldLabel
    >
      {value}
    </DetailRow>
  );
}

function SourceExcerpt({
  finding,
  width,
  color,
}: {
  readonly finding: Finding;
  readonly width: number;
  readonly color: boolean;
}) {
  const excerpt = finding.sourceExcerpt;
  if (excerpt === undefined) return null;
  const label = `${excerpt.line} │ `;
  const redacted =
    checkDefinition(finding.check)?.redactsSource || excerpt.redacted;
  return (
    <DetailRow
      label={label}
      labelWidth={label.length}
      width={width}
      tone="secondary"
      color={color}
    >
      {redacted ? "[redacted]" : (excerpt.text ?? "")}
    </DetailRow>
  );
}

/** The rule and location, on one line when both fit. */
function FindingHeader({
  finding,
  width,
  color,
}: {
  readonly finding: Finding;
  readonly width: number;
  readonly color: boolean;
}) {
  const header = `${findingCheckLabel(finding.check)}  ${finding.rule}`;
  const location =
    finding.location === undefined
      ? undefined
      : `${finding.location.file}:${finding.location.startLine ?? 1}`;
  const title = (
    <TonedText
      tone={finding.severity === "error" ? "failure" : "warning"}
      color={color}
    >
      {header}
    </TonedText>
  );
  const place =
    location === undefined ? null : (
      <TonedText tone="secondary" color={color}>
        {location}
      </TonedText>
    );
  if (
    location !== undefined &&
    Array.from(header).length + Array.from(location).length + 8 <= width
  ) {
    return (
      <Box width={width} justifyContent="space-between">
        {title}
        {place}
      </Box>
    );
  }
  return (
    <Box flexDirection="column" width={width}>
      {title}
      {place === null ? null : (
        <Box width={width} justifyContent="flex-end">
          {place}
        </Box>
      )}
    </Box>
  );
}

export function FindingEntry({
  finding,
  width,
  color,
  marginTop,
}: {
  readonly finding: Finding;
  readonly width: number;
  readonly color: boolean;
  readonly marginTop: number;
}) {
  return (
    <Box flexDirection="column" marginTop={marginTop} width={width}>
      <FindingHeader finding={finding} width={width} color={color} />
      <SourceExcerpt finding={finding} width={width} color={color} />
      <FindingText
        label="Issue: "
        value={finding.message}
        width={width}
        color={color}
      />
      {finding.remediation === undefined ? null : (
        <FindingText
          label="Fix: "
          value={finding.remediation}
          width={width}
          color={color}
        />
      )}
    </Box>
  );
}
