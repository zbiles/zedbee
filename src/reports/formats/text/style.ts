import { CHECK_IDS } from "../../../configuration/schema.js";
import { HOOK_UPDATE_TITLE } from "../../../hooks/notice-messages.js";
import {
  terminalText,
  type TerminalTextTone,
} from "../../../terminal/text/style.js";
import { findingCheckLabel } from "../../sections/check-label.js";

const PRIMARY_TEXT_HEADINGS = new Set([
  "THAT STINGS",
  "SCAN INCOMPLETE",
  "SCAN PASSED",
  "SCAN BLOCKED",
  "BEE-UTIFUL",
  "COMMIT BLOCKED",
  "COMMIT ALLOWED",
  "BLOCKING FINDINGS",
  "WARNINGS",
  "NETWORK DISCLOSURE",
  "DISCLOSURES",
  "REPORT WARNINGS",
  "REPORT MAINTENANCE WARNING",
  "REPORT DELIVERY WARNING",
  "INCOMPLETE CHECKS",
  "SKIPPED CHECKS",
  "SCAN RESULT",
  HOOK_UPDATE_TITLE,
  "NEXT STEP",
  "COMPLETE REPORT",
]);

const FINDING_TEXT_LABELS: readonly string[] = [
  ...new Set(
    [...CHECK_IDS, "zedbee"].map((checkId) => findingCheckLabel(checkId)),
  ),
];

const FIX_LABEL_PATTERN = /^(\s*Fix:)(.*)$/u;

const FIX_CONTINUATION_PREFIX = " ".repeat("       Fix: ".length);

const MANAGED_FIX_COMMAND = "zedbee fix";

function textLineTone(line: string): TerminalTextTone {
  const trimmed = line.trimStart();
  if (PRIMARY_TEXT_HEADINGS.has(line)) return "primary";
  if (/^(?:Fix|Reason|Remediation): /u.test(trimmed)) return "reason";
  if (
    !line.startsWith(" ") &&
    FINDING_TEXT_LABELS.some(
      (label) => line === label || line.startsWith(`${label}  `),
    )
  ) {
    return "primary";
  }
  return "secondary";
}

export function styleTextLines(
  lines: readonly string[],
  color: boolean,
): string[] {
  if (!color) return [...lines];
  let insideFix = false;
  return lines.map((line) => {
    const fix = FIX_LABEL_PATTERN.exec(line);
    if (fix !== null) {
      insideFix = true;
      return `${terminalText(fix[1]!, "reason", true)}${styleFixExplanation(fix[2]!)}`;
    }
    if (
      insideFix &&
      line.startsWith(FIX_CONTINUATION_PREFIX) &&
      line.trim().length > 0
    ) {
      return styleFixExplanation(line);
    }
    insideFix = false;
    return line.length === 0
      ? line
      : terminalText(line, textLineTone(line), true);
  });
}

function styleFixExplanation(value: string): string {
  return value
    .split(MANAGED_FIX_COMMAND)
    .flatMap((part, index, parts) => [
      terminalText(part, "primary", true),
      ...(index === parts.length - 1
        ? []
        : [terminalText(MANAGED_FIX_COMMAND, "reason", true)]),
    ])
    .join("");
}
