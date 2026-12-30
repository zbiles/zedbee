import { pythonCoverageNotices } from "../../reports/sections/python-coverage.js";
import {
  noCompletedChecksText,
  allowedScanDetail,
  scanOutcomeHeading,
  scanOutcomeDetail,
  blockedFindingLines,
  coverageLine,
  skippedCheckSummaries,
  broadScopeSummaries,
  rangeCoverageSummaries,
} from "../../reports/sections/check-coverage.js";
import { partialStagingLines } from "../../reports/sections/partial-staging.js";
import type { IncompleteCheckPresentation } from "../../reports/sections/incomplete-checks.js";
import { projectEslintNotices } from "../../reports/sections/project-eslint-notices.js";
import {
  hookUpdateNotice,
  HOOK_UPDATE_TITLE,
} from "../../hooks/notice-messages.js";
import {
  selectedChangesLine,
  emptyChangesCopy,
  emptyStagedGuidance,
  scanSourceIdentityLine,
} from "../../reports/sections/source-identity.js";
import type { ReactNode } from "react";
import { Box, Text } from "ink";
import {
  buildReportCallouts,
  type ReportCalloutLine,
} from "../../reports/sections/callouts.js";
import { opaqueTemporaryReportPath } from "../../reports/report-path.js";
import { buildScanResultSections } from "../../reports/sections/result-sections.js";
import type { TerminalPresentation } from "../../reports/presentation.js";
import type { ScanReport } from "../../scan/report.js";
import {
  brandedCommandContentWidth,
  BrandedCommandFrame,
  BrandedCommandPanel,
} from "../../terminal/branded-command-frame.js";
import { FindingsList } from "./findings-list.js";
import { networkDisclosureLine } from "./network-disclosure-line.js";
import { colorProp, ZEDBEE_THEME } from "../../terminal/theme.js";
import {
  incompleteFieldTone,
  LabeledValue,
} from "../../terminal/labeled-value.js";

function calloutHeading(value: string): boolean {
  return (
    value === "AGENT GUIDANCE" ||
    value === "AGENT NEXT STEP" ||
    value === "COMPLETE REPORT" ||
    value === "REPORT UNAVAILABLE"
  );
}

function Callouts({
  lines,
  width,
  color,
  paddingX = 1,
}: {
  readonly lines: readonly ReportCalloutLine[];
  readonly width: number;
  readonly color: boolean;
  readonly paddingX?: number;
}) {
  if (lines.length === 0) return null;
  return (
    <Box flexDirection="column" width={width} paddingX={paddingX} marginY={1}>
      {lines.flatMap((line, index) =>
        line.kind === "text"
          ? [
              <Text
                key={`text:${index}`}
                bold={calloutHeading(line.value)}
                wrap="wrap"
                {...colorProp(
                  color,
                  calloutHeading(line.value)
                    ? ZEDBEE_THEME.secondary
                    : ZEDBEE_THEME.primary,
                )}
              >
                {line.value === "" ? " " : line.value}
              </Text>,
            ]
          : [],
      )}
    </Box>
  );
}

function outcomeCopy(report: ScanReport): {
  readonly heading: string;
  readonly detail: string;
  readonly tone: string;
  readonly symbol: string;
} {
  if (report.outcome === "blocked") {
    return {
      heading: scanOutcomeHeading(report),
      detail: scanOutcomeDetail(report),
      tone: ZEDBEE_THEME.failure,
      symbol: "×",
    };
  }
  if (report.outcome === "incomplete") {
    return {
      heading: scanOutcomeHeading(report),
      detail: scanOutcomeDetail(report, true),
      tone: ZEDBEE_THEME.warning,
      symbol: "!",
    };
  }
  return {
    heading: scanOutcomeHeading(report),
    detail: allowedScanDetail(report),
    tone: ZEDBEE_THEME.pass,
    symbol: "✓",
  };
}

function countLine(report: ScanReport): string {
  const checkLabel = report.summary.passed === 1 ? "check" : "checks";
  const blockingLabel = report.summary.failed === 1 ? "finding" : "findings";
  const warningLabel = report.summary.warnings === 1 ? "finding" : "findings";
  const passedText =
    report.summary.passed === 0 &&
    report.checks.every((check) => check.status !== "completed")
      ? noCompletedChecksText(report)
      : `${report.summary.passed} ${checkLabel} passed`;
  return `${passedText} · ${report.summary.failed} blocking ${blockingLabel} · ${report.summary.warnings} warning ${warningLabel}`;
}

function ResultContent({
  report,
  presentation,
  width,
  color,
}: {
  readonly report: ScanReport;
  readonly presentation: TerminalPresentation;
  readonly width: number;
  readonly color: boolean;
}) {
  const outcome = outcomeCopy(report);
  const blocker = blockedFindingLines(report, presentation.findings, width - 6);
  const sourceIdentity = scanSourceIdentityLine(report);
  const skipped = skippedCheckSummaries(report.checks);
  return (
    <Box
      flexDirection="column"
      width={width}
      paddingX={2}
      paddingTop={1}
      paddingBottom={1}
    >
      <Text bold {...colorProp(color, outcome.tone)}>
        {outcome.symbol} {outcome.heading}
      </Text>
      {(blocker.length > 0 ? blocker : [outcome.detail]).map((line, index) => (
        <Text
          key={index}
          wrap="wrap"
          {...colorProp(color, ZEDBEE_THEME.primary)}
        >
          {line}
        </Text>
      ))}
      {selectedChangesLine(report) === undefined ? null : (
        <Text wrap="wrap">{selectedChangesLine(report)}</Text>
      )}
      {sourceIdentity === undefined ? null : (
        <Text wrap="wrap" {...colorProp(color, ZEDBEE_THEME.secondary)}>
          {sourceIdentity}
        </Text>
      )}
      <Text wrap="wrap" {...colorProp(color, ZEDBEE_THEME.secondary)}>
        {countLine(report)}
        {" · "}
        {coverageLine(report)}
      </Text>
      {emptyStagedGuidance(report).map((line) => (
        <Text key={line} wrap="wrap">
          {line}
        </Text>
      ))}
      {partialStagingLines(report).map((line, index) => (
        <Text key={index} wrap="wrap">
          {line}
        </Text>
      ))}
      {(report.mode === "base"
        ? rangeCoverageSummaries(report)
        : broadScopeSummaries(report.checks)
      ).map((line) => (
        <Text
          key={line}
          wrap="wrap"
          {...colorProp(color, ZEDBEE_THEME.secondary)}
        >
          {line}
        </Text>
      ))}
      {skipped.length === 0 ? null : (
        <Box flexDirection="column" marginTop={1}>
          <Text bold {...colorProp(color, ZEDBEE_THEME.secondary)}>
            SKIPPED CHECKS
          </Text>
          {skipped.map((line) => (
            <Text
              key={line}
              wrap="wrap"
              {...colorProp(color, ZEDBEE_THEME.secondary)}
            >
              {line}
            </Text>
          ))}
        </Box>
      )}
      {presentation.abbreviated ? (
        <Text wrap="wrap" {...colorProp(color, ZEDBEE_THEME.secondary)}>
          Showing {presentation.findings.length} of{" "}
          {presentation.totalFindingCount} findings.
        </Text>
      ) : null}
    </Box>
  );
}

function FindingPanel({
  title,
  findings,
  width,
  color,
}: {
  readonly title: "BLOCKING FINDINGS" | "WARNINGS";
  readonly findings: TerminalPresentation["findings"];
  readonly width: number;
  readonly color: boolean;
}) {
  if (findings.length === 0) return null;
  const contentWidth = Math.max(1, width - 6);
  return (
    <Box>
      <BrandedCommandPanel title={title} width={width} color={color}>
        <Box
          flexDirection="column"
          paddingX={2}
          paddingTop={1}
          paddingBottom={1}
        >
          <FindingsList
            findings={findings}
            width={contentWidth}
            color={color}
            firstItemMarginTop={0}
          />
        </Box>
      </BrandedCommandPanel>
    </Box>
  );
}

function DisclosuresPanel({
  disclosures,
  width,
  color,
}: {
  readonly disclosures: ScanReport["networkDisclosures"];
  readonly width: number;
  readonly color: boolean;
}) {
  if (disclosures.length === 0) return null;
  return (
    <Box>
      <BrandedCommandPanel title="DISCLOSURES" width={width} color={color}>
        <Box
          flexDirection="column"
          paddingX={2}
          paddingTop={1}
          paddingBottom={1}
        >
          {disclosures.map((disclosure, index) => (
            <Text
              key={`${disclosure.checkId}:${disclosure.target}:${index}`}
              wrap="wrap"
              {...colorProp(color, ZEDBEE_THEME.secondary)}
            >
              {networkDisclosureLine(disclosure)}
            </Text>
          ))}
        </Box>
      </BrandedCommandPanel>
    </Box>
  );
}

function IncompleteChecksPanel({
  checks,
  width,
  color,
}: {
  readonly checks: readonly IncompleteCheckPresentation[];
  readonly width: number;
  readonly color: boolean;
}) {
  if (checks.length === 0) return null;
  const contentWidth = Math.max(1, width - 6);
  return (
    <Box>
      <BrandedCommandPanel
        title="INCOMPLETE CHECKS"
        width={width}
        color={color}
      >
        <Box
          flexDirection="column"
          paddingX={2}
          paddingTop={1}
          paddingBottom={1}
        >
          {checks.map(({ title, fields }, index) => (
            <Box
              key={index}
              flexDirection="column"
              width={contentWidth}
              marginTop={index === 0 ? 0 : 1}
            >
              <Text
                bold
                wrap="wrap"
                {...colorProp(color, ZEDBEE_THEME.warning)}
              >
                ! {title}
              </Text>
              {fields.map(({ label, value }, fieldIndex) => (
                <LabeledValue
                  bold
                  key={fieldIndex}
                  label={label}
                  value={value}
                  width={contentWidth}
                  color={color}
                  tone={incompleteFieldTone(label)}
                />
              ))}
            </Box>
          ))}
        </Box>
      </BrandedCommandPanel>
    </Box>
  );
}

function ReportWarningsPanel({
  warnings,
  width,
  color,
}: {
  readonly warnings: TerminalPresentation["warnings"];
  readonly width: number;
  readonly color: boolean;
}) {
  if (warnings.length === 0) return null;
  const contentWidth = Math.max(1, width - 6);
  return (
    <Box>
      <BrandedCommandPanel title="REPORT WARNINGS" width={width} color={color}>
        <Box
          flexDirection="column"
          paddingX={2}
          paddingTop={1}
          paddingBottom={1}
        >
          {warnings.map((warning, index) => (
            <Box
              key={`${warning.code}:${warning.path ?? ""}:${index}`}
              flexDirection="column"
              width={contentWidth}
              marginTop={index === 0 ? 0 : 1}
            >
              <Text
                bold
                wrap="wrap"
                {...colorProp(color, ZEDBEE_THEME.warning)}
              >
                ! {warning.code.replaceAll("_", " ")}
              </Text>
              <LabeledValue
                bold
                label="Issue"
                value={warning.message}
                width={contentWidth}
                color={color}
              />
              {warning.path === undefined ? null : (
                <LabeledValue
                  bold
                  label="Path"
                  value={opaqueTemporaryReportPath(warning.path)}
                  width={contentWidth}
                  color={color}
                  tone={ZEDBEE_THEME.secondary}
                />
              )}
            </Box>
          ))}
        </Box>
      </BrandedCommandPanel>
    </Box>
  );
}

const INIT_COMMAND = "zedbee init";

/**
 * The remediation is rendered verbatim — every notice is already a complete
 * sentence, so nothing is sliced off it. `zedbee init` is bolded only where it
 * actually appears; the rest of the text prints exactly as written.
 */
function HookRemediation({
  remediation,
  color,
}: {
  readonly remediation: string;
  readonly color: ReturnType<typeof colorProp>;
}) {
  const parts = remediation.split(INIT_COMMAND);
  return (
    <Text wrap="wrap" {...color}>
      {parts.flatMap((part, index) => {
        const nodes: ReactNode[] = [];
        if (part !== "") nodes.push(part);
        if (index < parts.length - 1) {
          nodes.push(
            <Text bold key={`init-${index}`}>
              {INIT_COMMAND}
            </Text>,
          );
        }
        return nodes;
      })}
    </Text>
  );
}

export function ScanResultDashboard({
  report,
  presentation,
  width,
  color,
}: {
  readonly report: ScanReport;
  readonly presentation: TerminalPresentation;
  readonly width: number;
  readonly color: boolean;
}) {
  const panelWidth = brandedCommandContentWidth(width);
  const hookUpdate = hookUpdateNotice(report);
  const sections = buildScanResultSections(report, presentation);
  const callouts = buildReportCallouts(
    presentation,
    report.presentationPolicy.agentGuidance,
    report,
  );
  return (
    <Box flexDirection="column" width={width}>
      <Callouts lines={callouts.opening} width={width} color={color} />
      <BrandedCommandFrame width={width} color={color}>
        {[
          ...projectEslintNotices(report),
          ...pythonCoverageNotices(report),
        ].map((notice) => (
          <Box key={notice} marginY={1}>
            <Text>{notice}</Text>
          </Box>
        ))}
        <FindingPanel
          title="BLOCKING FINDINGS"
          findings={sections.blockingFindings}
          width={panelWidth}
          color={color}
        />
        <FindingPanel
          title="WARNINGS"
          findings={sections.warningFindings}
          width={panelWidth}
          color={color}
        />
        {sections.previewNotes.map((note) => (
          <Box key={note} paddingX={2} marginY={1}>
            <Text wrap="wrap" {...colorProp(color, ZEDBEE_THEME.secondary)}>
              {note}
            </Text>
          </Box>
        ))}
        <DisclosuresPanel
          disclosures={sections.disclosures}
          width={panelWidth}
          color={color}
        />
        <ReportWarningsPanel
          warnings={sections.reportWarnings}
          width={panelWidth}
          color={color}
        />
        <IncompleteChecksPanel
          checks={sections.incompleteChecks}
          width={panelWidth}
          color={color}
        />
        <BrandedCommandPanel
          title="SCAN RESULT"
          width={panelWidth}
          color={color}
        >
          <ResultContent
            report={report}
            presentation={presentation}
            width={panelWidth}
            color={color}
          />
        </BrandedCommandPanel>
        {hookUpdate === undefined ? null : (
          <BrandedCommandPanel
            title={HOOK_UPDATE_TITLE}
            width={panelWidth}
            color={color}
          >
            <Box flexDirection="column" paddingX={2} marginY={1}>
              <Text wrap="wrap" {...colorProp(color, ZEDBEE_THEME.primary)}>
                {hookUpdate.message}
              </Text>
              <HookRemediation
                remediation={hookUpdate.remediation}
                color={colorProp(color, ZEDBEE_THEME.primary)}
              />
            </Box>
          </BrandedCommandPanel>
        )}
        {callouts.closing.length === 0 ? null : (
          <BrandedCommandPanel
            title="NEXT STEPS"
            width={panelWidth}
            color={color}
          >
            <Callouts
              lines={callouts.closing}
              width={Math.max(1, panelWidth - 2)}
              color={color}
              paddingX={2}
            />
          </BrandedCommandPanel>
        )}
      </BrandedCommandFrame>
    </Box>
  );
}
