import type { ThemeTone } from "../../../shared/ui/theme.js";
import type { ScanReport } from "../../reports/index.js";

export function outcomeTone(report: ScanReport): ThemeTone {
  return OUTCOME_TONES[report.outcome];
}
export const OUTCOME_TONES: Readonly<Record<ScanReport["outcome"], ThemeTone>> =
  {
    pass: "pass",
    blocked: "failure",
    incomplete: "warning",
  };
