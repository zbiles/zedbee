import type { ThemeTone } from "../../../shared/ui/theme.js";
import type { FixPlanCheck } from "../contract/types.js";

export function statusLabel(
  status: FixPlanCheck["status"],
  compact: boolean,
): string {
  return compact && status === "not-applicable"
    ? "N/A"
    : STATUS_DISPLAY[status].label;
}
export const STATUS_DISPLAY: Readonly<
  Record<FixPlanCheck["status"], { label: string; tone: ThemeTone }>
> = {
  completed: { label: "READY", tone: "pass" },
  incomplete: { label: "INCOMPLETE", tone: "failure" },
  "not-applicable": { label: "NOT APPLICABLE", tone: "muted" },
};
