import { HEADINGS } from "../headings.js";
import type { IncompleteCheckPresentation } from "../sections/incomplete-checks.js";
import {
  wrapLabeledTerminalWords,
  wrapTerminalWords,
} from "../../../../shared/ui/text/cells.js";

export function incompleteSectionLines(
  incomplete: readonly IncompleteCheckPresentation[],
  width: number,
): string[] {
  if (incomplete.length === 0) return [];
  return [
    "",
    HEADINGS.incompleteChecks,
    ...incomplete.flatMap(({ title, fields }, index) => [
      ...(index === 0 ? [] : [""]),
      ...wrapTerminalWords(title, width),
      ...fields.flatMap(({ label, value }) =>
        wrapLabeledTerminalWords(`  ${label}: `, value, width),
      ),
    ]),
  ];
}
