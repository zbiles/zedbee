import type { ScanReport } from "../../../../reports/index.js";
import type { ManagedAutomaticFix } from "../../../../../core/findings/types.js";
import { compareCodeUnits } from "../../../../../shared/compare.js";
import { formatTemporaryReportMaxAge } from "../../../../../core/configuration/report-age.js";
import { opaqueTemporaryReportPath } from "../../../../reports/index.js";
import { fixCommandText } from "../fix-command.js";

interface NextStepsInput {
  readonly outcome: ScanReport["outcome"];
  readonly mode?: ScanReport["mode"];
  readonly shown: number;
  readonly total: number;
  readonly reportPath: string;
  readonly maximumAge: string;
  readonly automaticFixes?: readonly ManagedAutomaticFix[];
  readonly installedCliCommand?: readonly string[];
}

export function managedFixGuidanceLines(
  automaticFixes: readonly ManagedAutomaticFix[],
  installedCliCommand?: readonly string[],
): readonly string[] {
  const commands = [
    ...new Set(
      automaticFixes.map((automaticFix) =>
        fixCommandText(automaticFix, installedCliCommand),
      ),
    ),
  ].sort(compareCodeUnits);
  return Object.freeze(
    commands.length === 0
      ? []
      : [
          "Managed fix commands write the working tree; they do not stage changes.",
          ...commands,
        ],
  );
}

function outcomeInstructions(
  outcome: ScanReport["outcome"],
  mode?: ScanReport["mode"],
): readonly string[] {
  if (outcome === "blocked") {
    return [
      {
        base: "Correct every blocking finding, commit the fixes, then rerun Zedbee over the same base range.",
        worktree:
          "Fix every blocking finding, then run zedbee scan --working-tree again.",
        index:
          "Fix every blocking finding, stage the changes, then run Zedbee again.",
      }[mode ?? "index"],
    ];
  }
  if (outcome === "incomplete") {
    return [
      "Restore every required incomplete check, then run Zedbee again.",
      "Do not treat the scan as clean.",
    ];
  }
  return [
    "Review every warning, make any appropriate changes, and run Zedbee again when changes are made.",
  ];
}

export function nextStepsLines(input: NextStepsInput): readonly string[] {
  const age = formatTemporaryReportMaxAge(input.maximumAge);
  const managedFixes = managedFixGuidanceLines(
    input.automaticFixes ?? [],
    input.installedCliCommand,
  );
  return Object.freeze([
    "NEXT STEPS",
    "",
    `Showing ${input.shown} of ${input.total} findings.`,
    `Full report: ${opaqueTemporaryReportPath(input.reportPath)}`,
    `Zedbee will remove this report on the first run after ${age}.`,
    "The operating system may remove it sooner.",
    "",
    ...outcomeInstructions(input.outcome, input.mode),
    ...managedFixes,
    "The terminal output is abbreviated; do not treat it as the complete report.",
  ]);
}
