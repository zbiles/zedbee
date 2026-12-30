import { HEADINGS } from "../../../../reports/headings.js";
import type { ReactNode } from "react";
import { Box } from "ink";
import { opaqueTemporaryReportPath } from "../../../../reports/report-path.js";
import type { TerminalPresentation } from "../../../../reports/presentation.js";
import type { IncompleteCheckPresentation } from "../../../../reports/sections/incomplete-checks.js";
import type { ScanReport } from "../../../../scan/report.js";
import { BrandedCommandPanel } from "../../../../shared/ui/branded-command-frame.js";
import { LabeledValue } from "../../../../shared/ui/labeled-value.js";
import { ZEDBEE_THEME } from "../../../../shared/ui/theme.js";
import { TonedText } from "../../../../shared/ui/toned-text.js";
import { networkDisclosureLine } from "../../network-disclosure-line.js";
import { FindingsList } from "../findings-list.js";
import { IncompleteCheckEntry } from "../incomplete-check-entry.js";

interface PanelSize {
  readonly width: number;
  readonly color: boolean;
}

/** The width left inside a panel's borders and padding. */
function panelContentWidth(width: number): number {
  return Math.max(1, width - 6);
}

function PaddedPanel({
  title,
  width,
  color,
  children,
}: PanelSize & {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <Box>
      <BrandedCommandPanel title={title} width={width} color={color}>
        <Box flexDirection="column" paddingX={2} paddingY={1}>
          {children}
        </Box>
      </BrandedCommandPanel>
    </Box>
  );
}

export function FindingPanel({
  title,
  findings,
  width,
  color,
}: PanelSize & {
  readonly title: "BLOCKING FINDINGS" | "WARNINGS";
  readonly findings: TerminalPresentation["findings"];
}) {
  if (findings.length === 0) return null;
  return (
    <PaddedPanel title={title} width={width} color={color}>
      <FindingsList
        findings={findings}
        width={panelContentWidth(width)}
        color={color}
        firstItemMarginTop={0}
      />
    </PaddedPanel>
  );
}

export function DisclosuresPanel({
  disclosures,
  width,
  color,
}: PanelSize & { readonly disclosures: ScanReport["networkDisclosures"] }) {
  if (disclosures.length === 0) return null;
  return (
    <PaddedPanel title={HEADINGS.disclosures} width={width} color={color}>
      {disclosures.map((disclosure, index) => (
        <TonedText
          key={`${disclosure.checkId}:${disclosure.target}:${index}`}
          tone="secondary"
          color={color}
        >
          {networkDisclosureLine(disclosure)}
        </TonedText>
      ))}
    </PaddedPanel>
  );
}

export function IncompleteChecksPanel({
  checks,
  width,
  color,
}: PanelSize & { readonly checks: readonly IncompleteCheckPresentation[] }) {
  if (checks.length === 0) return null;
  return (
    <PaddedPanel title={HEADINGS.incompleteChecks} width={width} color={color}>
      {checks.map(({ title, fields }, index) => (
        <IncompleteCheckEntry
          key={index}
          title={`! ${title}`}
          fields={fields}
          width={panelContentWidth(width)}
          color={color}
          boldLabels
          marginTop={index === 0 ? 0 : 1}
        />
      ))}
    </PaddedPanel>
  );
}

function ReportWarning({
  warning,
  width,
  color,
  marginTop,
}: PanelSize & {
  readonly warning: TerminalPresentation["warnings"][number];
  readonly marginTop: number;
}) {
  return (
    <Box flexDirection="column" width={width} marginTop={marginTop}>
      <TonedText bold tone="warning" color={color}>
        ! {warning.code.replaceAll("_", " ")}
      </TonedText>
      <LabeledValue
        bold
        label="Issue"
        value={warning.message}
        width={width}
        color={color}
      />
      {warning.path === undefined ? null : (
        <LabeledValue
          bold
          label="Path"
          value={opaqueTemporaryReportPath(warning.path)}
          width={width}
          color={color}
          tone={ZEDBEE_THEME.secondary}
        />
      )}
    </Box>
  );
}

export function ReportWarningsPanel({
  warnings,
  width,
  color,
}: PanelSize & { readonly warnings: TerminalPresentation["warnings"] }) {
  if (warnings.length === 0) return null;
  return (
    <PaddedPanel title={HEADINGS.reportWarnings} width={width} color={color}>
      {warnings.map((warning, index) => (
        <ReportWarning
          key={`${warning.code}:${warning.path ?? ""}:${index}`}
          warning={warning}
          width={panelContentWidth(width)}
          color={color}
          marginTop={index === 0 ? 0 : 1}
        />
      ))}
    </PaddedPanel>
  );
}
