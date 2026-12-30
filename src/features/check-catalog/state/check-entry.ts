import type { CheckDescription } from "../../../core/checks/contract/description.js";
import type { ThemeTone } from "../../../shared/ui/theme.js";

export function applicabilityDisplay(
  applicability: CheckDescription["applicability"],
): { readonly label: string; readonly tone: ThemeTone } {
  if (applicability === "incomplete")
    return { label: "● INCOMPLETE", tone: "warning" };
  if (applicability === "applicable")
    return { label: "● APPLICABLE", tone: "pass" };
  return { label: "○ NOT APPLICABLE", tone: "muted" };
}
export function severityTone(severity: string): ThemeTone {
  if (severity === "error") return "failure";
  if (severity === "warn") return "warning";
  return "muted";
}

const FORMATTING_SETTING_PREFIX = "settings.";

/** Every formatting setting, whether or not the repository changed it. */
export function formattingSettings({ configuration }: CheckDescription) {
  return Object.entries(configuration.values)
    .filter(([key]) => key.startsWith(FORMATTING_SETTING_PREFIX))
    .map(([key, value]) => ({
      key,
      name: key.slice(FORMATTING_SETTING_PREFIX.length),
      value,
    }));
}

export function customizedValues({ configuration }: CheckDescription) {
  return Object.entries(configuration.values).filter(
    ([, value]) => value.customized,
  );
}
