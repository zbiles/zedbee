import type {
  InitFormattingChoice,
  InitProposal,
} from "../../../setup/types.js";

const FORMATTING_CHOICES: readonly InitFormattingChoice[] = [
  "copy",
  "project",
  "managed",
  "off",
];

// Without a detected project setup, only the secondary choices are offered.
const SECONDARY_FORMATTING_CHOICES: readonly InitFormattingChoice[] = [
  "managed",
  "off",
];

export function offeredFormattingChoices(
  detection: InitProposal["formattingDetection"],
): readonly InitFormattingChoice[] {
  return (detection?.length ?? 0) > 0
    ? FORMATTING_CHOICES
    : SECONDARY_FORMATTING_CHOICES;
}
