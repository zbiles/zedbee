import type { ThemeTone } from "#src/shared/ui/theme.js";
import type { ScanReport } from "#src/features/reports/index.js";

export function outcomeTone(report: ScanReport): ThemeTone {
  return OUTCOME_TONES[report.outcome];
}
export const OUTCOME_TONES: Readonly<Record<ScanReport["outcome"], ThemeTone>> =
  {
    pass: "pass",
    blocked: "failure",
    incomplete: "warning",
  };
