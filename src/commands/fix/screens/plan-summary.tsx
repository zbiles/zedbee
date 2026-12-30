import { Box, Text } from "ink";
import type { FixPlan } from "../../../fixes/types.js";
import { TonedText } from "../../../shared/ui/toned-text.js";
import { countLabel, countNoun } from "../../../shared/count-label.js";

function SeverityCounts({
  summary,
  color,
}: {
  readonly summary: FixPlan["summary"];
  readonly color: boolean;
}) {
  return (
    <TonedText tone="secondary" color={color}>
      <TonedText tone={summary.blocking > 0 ? "failure" : "pass"} color={color}>
        {countLabel(summary.blocking, "blocking", "blocking")}
      </TonedText>
      {" · "}
      <TonedText tone={summary.warnings > 0 ? "warning" : "pass"} color={color}>
        {countLabel(summary.warnings, "warning")}
      </TonedText>
      {" · "}
      <TonedText tone="secondary" color={color}>
        {countLabel(summary.skipped, "skipped", "skipped")}
      </TonedText>
    </TonedText>
  );
}

export function PlanSummary({
  plan,
  reportPath,
  color,
}: {
  readonly plan: FixPlan;
  readonly reportPath: string | undefined;
  readonly color: boolean;
}) {
  const unstaged = plan.files.filter((file) => file.hasUnstagedChanges).length;
  return (
    <Box flexDirection="column" paddingX={2}>
      <Text> </Text>
      <TonedText tone="secondary" color={color}>
        Review the planned managed fixes before Zedbee changes working files.
      </TonedText>
      <Text> </Text>
      <TonedText tone="secondary" color={color}>
        Checks: {plan.selectedChecks.join(", ") || "none"}
      </TonedText>
      <TonedText bold tone="primary" color={color}>
        {countLabel(plan.summary.fixes, "fix", "fixes")} across{" "}
        {countLabel(plan.summary.files, "file")}
      </TonedText>
      <SeverityCounts summary={plan.summary} color={color} />
      {unstaged > 0 ? (
        <TonedText tone="warning" color={color}>
          {countLabel(unstaged, "file")} {countNoun(unstaged, "has", "have")}{" "}
          unstaged work.
        </TonedText>
      ) : null}
      {reportPath === undefined ? null : (
        <TonedText tone="muted" color={color}>
          Complete plan: {reportPath}
        </TonedText>
      )}
      <Text> </Text>
    </Box>
  );
}
