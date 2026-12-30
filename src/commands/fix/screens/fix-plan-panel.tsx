import { Text } from "ink";
import type { FixPlan } from "../../../fixes/types.js";
import {
  BrandedCommandPanel,
  BrandedCommandPanelRule,
} from "../../../shared/ui/branded-command-frame.js";
import { FileSummaries } from "./file-summaries.js";
import { PlanSummary } from "./plan-summary.js";

export function FixPlanPanel({
  plan,
  width,
  reportPath,
  color,
}: {
  readonly plan: FixPlan;
  readonly width: number;
  readonly reportPath: string | undefined;
  readonly color: boolean;
}) {
  return (
    <BrandedCommandPanel title="FIX PLAN" width={width} color={color}>
      <PlanSummary plan={plan} reportPath={reportPath} color={color} />
      <BrandedCommandPanelRule width={width} color={color} />
      <FileSummaries
        plan={plan}
        width={width}
        reportPath={reportPath}
        color={color}
      />
      <Text> </Text>
    </BrandedCommandPanel>
  );
}
