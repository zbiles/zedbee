import { HEADINGS } from "../../../features/reports/index.js";
import { Box, Text } from "ink";
import {
  presentFixResult,
  type FixResultPresentation,
} from "../../../fixes/result-presentation.js";
import type { FixPlan, FixResult } from "../../../fixes/types.js";
import {
  brandedCommandContentWidth,
  BrandedCommandFrame,
  BrandedCommandPanel,
} from "../../../shared/ui/branded-command-frame.js";
import { PanelItems } from "../../../shared/ui/panel-items.js";
import { renderStaticInk } from "../../../shared/ui/render-static.js";
import type { ThemeTone } from "../../../shared/ui/theme.js";
import { TonedText } from "../../../shared/ui/toned-text.js";
import { countNoun } from "../../../shared/count-label.js";

const NEXT_STEP_PREFIX =
  "Review Zedbee's changes, stage the ones you want to keep, then run ";

const NEXT_STEP_SUFFIX =
  " to verify the updated staged code and identify remaining findings.";

const OUTCOME_DISPLAY: Readonly<
  Record<FixResultPresentation["outcome"], { label: string; tone: ThemeTone }>
> = {
  applied: { label: "APPLIED", tone: "pass" },
  "partially-applied": { label: "PARTIALLY APPLIED", tone: "warning" },
  "already-present": { label: "FIXES ALREADY PRESENT", tone: "warning" },
  failed: { label: "FAILED", tone: "failure" },
};

interface PanelSize {
  readonly width: number;
  readonly color: boolean;
}

function SummaryRow({
  label,
  value,
  color,
}: {
  readonly label: string;
  readonly value: number;
  readonly color: boolean;
}) {
  return (
    <Box paddingX={2}>
      <TonedText tone="secondary" color={color}>
        {label}
      </TonedText>
      <Box flexGrow={1} minWidth={1} />
      <TonedText bold tone="primary" color={color}>
        {value}
      </TonedText>
    </Box>
  );
}

function AlreadyFixedNote({
  count,
  color,
}: {
  readonly count: number;
  readonly color: boolean;
}) {
  if (count === 0) return null;
  return (
    <Box flexDirection="column" paddingX={2}>
      <TonedText tone="secondary" color={color}>
        {count}{" "}
        {countNoun(count, "file already contains", "files already contain")}{" "}
        their planned fixes in the working tree.
      </TonedText>
      <TonedText tone="warning" color={color}>
        Stage the files you want to keep before running{" "}
        <TonedText bold tone="wordmark" color={color}>
          zedbee scan
        </TonedText>
        .
      </TonedText>
    </Box>
  );
}

function FixResultPanel({
  plan,
  result,
  width,
  color,
}: PanelSize & { readonly plan: FixPlan; readonly result: FixResult }) {
  const { outcome, alreadyFixedFiles, unresolvedFiles } = presentFixResult(
    plan,
    result,
  );
  const { label, tone } = OUTCOME_DISPLAY[outcome];
  const rows = [
    ["Applied fixes", result.appliedFixes],
    ["Changed files", result.changedFiles.length],
    ["Already fixed files", alreadyFixedFiles.length],
    ["Unresolved files", unresolvedFiles.length],
  ] as const;
  return (
    <BrandedCommandPanel title="FIX RESULT" width={width} color={color}>
      <Text> </Text>
      <Box paddingX={2}>
        <TonedText bold tone={tone} color={color}>
          {label}
        </TonedText>
      </Box>
      <Text> </Text>
      {rows.map(([rowLabel, value]) => (
        <SummaryRow
          key={rowLabel}
          label={rowLabel}
          value={value}
          color={color}
        />
      ))}
      <Text> </Text>
      <AlreadyFixedNote count={alreadyFixedFiles.length} color={color} />
      <Text> </Text>
    </BrandedCommandPanel>
  );
}

function ApplicationIssuesPanel({
  issues,
  width,
  color,
}: PanelSize & { readonly issues: FixResult["issues"] }) {
  return (
    <BrandedCommandPanel title="APPLICATION ISSUES" width={width} color={color}>
      <PanelItems
        items={issues}
        itemKey={(issue, index) =>
          `${issue.kind}:${issue.file}:${issue.checkIds.join(",")}:${index}`
        }
        renderItem={(issue) => (
          <Box flexDirection="column" paddingX={2}>
            <TonedText bold tone="failure" color={color}>
              {issue.kind.toUpperCase()} — {issue.file}
            </TonedText>
            <TonedText tone="secondary" color={color}>
              {issue.message}
            </TonedText>
            <TonedText tone="warning" color={color}>
              Remediation: {issue.remediation}
            </TonedText>
          </Box>
        )}
        width={width}
        color={color}
      />
      <Text> </Text>
    </BrandedCommandPanel>
  );
}

function NextStepPanel({ width, color }: PanelSize) {
  return (
    <BrandedCommandPanel title={HEADINGS.nextStep} width={width} color={color}>
      <Text> </Text>
      <Box paddingX={2}>
        <TonedText tone="secondary" color={color}>
          {NEXT_STEP_PREFIX}
          <TonedText bold tone="yellow" color={color}>
            zedbee scan
          </TonedText>
          {NEXT_STEP_SUFFIX}
        </TonedText>
      </Box>
      <Text> </Text>
    </BrandedCommandPanel>
  );
}

export function FixResultDashboard({
  plan,
  result,
  width,
  color,
}: {
  readonly plan: FixPlan;
  readonly result: FixResult;
  readonly width: number;
  readonly color: boolean;
}) {
  const panel = { width: brandedCommandContentWidth(width), color };
  return (
    <BrandedCommandFrame width={width} color={color}>
      <FixResultPanel plan={plan} result={result} {...panel} />
      {result.issues.length > 0 ? (
        <>
          <Text> </Text>
          <ApplicationIssuesPanel issues={result.issues} {...panel} />
        </>
      ) : null}
      <Text> </Text>
      <NextStepPanel {...panel} />
    </BrandedCommandFrame>
  );
}

export async function runInkFixResult(
  plan: FixPlan,
  result: FixResult,
  options: { readonly width: number; readonly color: boolean },
): Promise<void> {
  await renderStaticInk(
    <FixResultDashboard plan={plan} result={result} {...options} />,
    { width: options.width },
  );
}
