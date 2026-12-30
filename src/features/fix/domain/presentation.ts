import { SNAPSHOT_CLEANUP_MESSAGE } from "../../../checks/runner/cleanup-failure.js";
import { defined } from "../../../shared/defined.js";
import { jsonDocument } from "../../../shared/json-document.js";
import { sanitizeAnalyzerDiagnostic } from "../../../checks/results/diagnostics.js";
import { FIXABLE_CHECK_IDS } from "../../../core/catalog/fixable-checks.js";
import { validateReportableSnapshotPath } from "../../../core/git/snapshot/path.js";
import {
  opaqueTemporaryReportPath,
  type ReportMaintenanceWarning,
} from "../../reports/index.js";
import type { AnalysisSessionCleanupError } from "../../../checks/runner/cleanup-failure.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { displayProse } from "../../../shared/display-text.js";
import {
  type TerminalTextTone,
  terminalText,
} from "../../../shared/ui/text/style.js";
import { projectPublicFixPlan } from "./public-plan.js";

import { presentFixResult } from "./result-presentation.js";
import type {
  FixPlan,
  FixPlanCheckIssue,
  FixResult,
} from "../contract/types.js";
import { countLabel } from "../../../shared/count-label.js";

function safeText(value: unknown, field: string): string {
  try {
    return displayProse(value, field);
  } catch {
    return "unavailable";
  }
}

function checkIssueLines(
  issue: FixPlanCheckIssue,
): readonly { readonly text: string; readonly tone: TerminalTextTone }[] {
  return [
    {
      text: `Issue: ${safeText(issue.code.replaceAll("_", " "), "check error code")} — ${safeText(issue.message, "check error")}`,
      tone: "secondary",
    },
    ...(issue.path === undefined
      ? []
      : [
          {
            text: `Path: ${JSON.stringify(safeText(issue.path, "check error path"))}`,
            tone: "secondary" as const,
          },
        ]),
    ...(issue.remediation === undefined
      ? []
      : [
          {
            text: `Remediation: ${safeText(issue.remediation, "check remediation")}`,
            tone: "reason" as const,
          },
        ]),
  ];
}

function fixLabel(count: number): string {
  return countLabel(count, "fix", "fixes");
}

type StyledText = readonly [text: string, tone: TerminalTextTone];

function styledLine(color: boolean, ...parts: readonly StyledText[]): string {
  return parts.map(([text, tone]) => terminalText(text, tone, color)).join("");
}

function planCheckLines(
  check: NonNullable<FixPlan["checks"]>[number],
  color: boolean,
): readonly string[] {
  if (check.status === "completed")
    return [
      styledLine(
        color,
        [check.checkId, "primary"],
        [": ", "secondary"],
        ["READY", "pass"],
        [` — ${fixLabel(check.fixes)} available`, "secondary"],
      ),
    ];
  if (check.status === "not-applicable")
    return [
      styledLine(
        color,
        [check.checkId, "primary"],
        [": NOT APPLICABLE — ", "secondary"],
        [safeText(check.reason, "check reason"), "reason"],
      ),
    ];
  return [
    styledLine(
      color,
      [check.checkId, "primary"],
      [": ", "secondary"],
      ["INCOMPLETE", "failure"],
    ),
    ...check.issues
      .flatMap(checkIssueLines)
      .map((line) => terminalText(line.text, line.tone, color)),
  ];
}

function planItemLine(item: FixPlan["items"][number], color: boolean): string {
  const file = JSON.stringify(safeText(item.file, "fix file"));
  return item.status === "skipped"
    ? terminalText(
        `SKIP: ${file} — ${safeText(item.reason, "skip reason")}`,
        "reason",
        color,
      )
    : styledLine(
        color,
        [item.checkId, "primary"],
        [`: ${file} (${item.scope}, ${fixLabel(item.fixes)})`, "secondary"],
      );
}

export function renderPlanText(
  plan: FixPlan,
  reportPath?: string,
  color = false,
): string {
  const { summary } = plan;
  const secondary = (text: string) => terminalText(text, "secondary", color);
  const lines = [
    terminalText("Zedbee managed fix plan.", "primary", color),
    secondary(`Checks: ${plan.selectedChecks.join(", ")}`),
    secondary(
      `${fixLabel(summary.fixes)} across ${countLabel(summary.files, "file")}`,
    ),
    secondary(
      `Blocking: ${summary.blocking}; warnings: ${summary.warnings}; skipped: ${summary.skipped}`,
    ),
  ];
  for (const check of plan.checks)
    lines.push("", ...planCheckLines(check, color));
  if (plan.checks.length > 0 && plan.items.length > 0) lines.push("");
  const items =
    reportPath === undefined
      ? plan.items
      : plan.items.slice(0, LIMITS.fixes.compactDetails);
  for (const item of items) lines.push(planItemLine(item, color));
  if (plan.items.length > items.length) {
    lines.push(
      `Showing ${items.reduce((total, item) => total + item.fixes, 0)} of ${summary.fixes} planned fixes.`,
    );
  }
  if (reportPath !== undefined)
    lines.push(
      secondary(`Complete plan: ${opaqueTemporaryReportPath(reportPath)}`),
    );
  return `${lines.join("\n")}\n`;
}

interface CleanupFailureDetails {
  readonly code: "SNAPSHOT_CLEANUP_FAILED";
  readonly message: string;
  readonly remediation: string;
  readonly path?: string;
}

export function cleanupFailureDetails(
  error: AnalysisSessionCleanupError,
): CleanupFailureDetails {
  let path: string | undefined;
  try {
    path = validateReportableSnapshotPath(error.temporaryPath ?? "");
    opaqueTemporaryReportPath(path);
  } catch {
    path = undefined;
  }
  return {
    code: "SNAPSHOT_CLEANUP_FAILED",
    message: SNAPSHOT_CLEANUP_MESSAGE,
    remediation:
      path === undefined
        ? "Inspect temporary-directory permissions and review applied changes before retrying."
        : "Review applied changes, then remove the retained temporary snapshot after confirming Zedbee has stopped.",
    ...defined({ path }),
  };
}

/** The JSON output of a fix run that ends with `exitCode`. */
export function renderFixJson(
  plan: FixPlan,
  exitCode: 0 | 1 | 2,
  {
    result,
    cleanupFailure,
    interrupted = false,
  }: {
    readonly result?: FixResult | undefined;
    readonly cleanupFailure?: CleanupFailureDetails | undefined;
    readonly interrupted?: boolean;
  } = {},
): string {
  return jsonDocument("fix", exitCode, {
    applied: result !== undefined,
    plan: projectPublicFixPlan(plan),
    ...(interrupted ? { interrupted: true } : {}),
    ...defined({ cleanupFailure }),
    ...(result === undefined
      ? {}
      : {
          result: {
            exitCode: result.exitCode,
            appliedFixes: result.appliedFixes,
            changedFiles: [...result.changedFiles],
            unchangedFiles: [...result.unchangedFiles],
            issues: result.issues.map((issue) => ({
              kind: issue.kind,
              ...(issue.diagnostic === undefined
                ? {}
                : { diagnostic: sanitizeAnalyzerDiagnostic(issue.diagnostic) }),
              file: issue.file,
              checkIds: [...issue.checkIds],
              message: issue.message,
              remediation: issue.remediation,
            })),
          },
        }),
  });
}

function styleFixResultLine(line: string, color: boolean): string {
  if (!color || line.length === 0) return line;
  if (
    line.startsWith("Zedbee managed fixes") ||
    line.startsWith("Zedbee managed fix")
  ) {
    return terminalText(line, "primary", true);
  }
  if (/^(?:Remediation|Next step): /u.test(line)) {
    return terminalText(line, "reason", true);
  }
  const checkId = FIXABLE_CHECK_IDS.find((id) => line.startsWith(`${id}:`));
  if (checkId !== undefined) {
    const remainder = line.slice(checkId.length);
    const status = /^: (READY|INCOMPLETE|NOT APPLICABLE)(.*)$/u.exec(remainder);
    if (status !== null) {
      const statusTone =
        status[1] === "READY"
          ? "pass"
          : status[1] === "INCOMPLETE"
            ? "failure"
            : "secondary";
      return `${terminalText(checkId, "primary", true)}${terminalText(": ", "secondary", true)}${terminalText(status[1]!, statusTone, true)}${terminalText(status[2]!, status[1] === "NOT APPLICABLE" ? "reason" : "secondary", true)}`;
    }
    return `${terminalText(checkId, "primary", true)}${terminalText(remainder, "secondary", true)}`;
  }
  return terminalText(line, "secondary", true);
}

export function renderResultText(
  plan: FixPlan,
  result: FixResult,
  color = false,
): string {
  const presentation = presentFixResult(plan, result);
  const headline =
    presentation.outcome === "applied"
      ? "Zedbee managed fixes applied."
      : presentation.outcome === "already-present"
        ? "Zedbee managed fixes are already present in the working tree."
        : presentation.outcome === "partially-applied"
          ? "Zedbee managed fixes partially applied."
          : "Zedbee managed fixes failed.";
  const lines = [
    headline,
    `Applied fixes: ${result.appliedFixes}`,
    `Changed files: ${result.changedFiles.length}`,
    `Already fixed files: ${presentation.alreadyFixedFiles.length}`,
    `Unresolved files: ${presentation.unresolvedFiles.length}`,
    "",
  ];
  if (presentation.alreadyFixedFiles.length > 0) {
    lines.push(
      `${countLabel(presentation.alreadyFixedFiles.length, "file already contains", "files already contain")} the planned fixes in the working tree.`,
      "Stage the files you want to keep before running zedbee scan.",
    );
  }
  for (const check of plan.checks) {
    if (lines.at(-1) !== "") lines.push("");
    if (check.status === "completed") {
      lines.push(
        `${check.checkId}: READY — ${countLabel(check.fixes, "fix", "fixes")} found in plan`,
      );
    } else if (check.status === "incomplete") {
      lines.push(`${check.checkId}: INCOMPLETE`);
      for (const issue of check.issues) {
        lines.push(...checkIssueLines(issue).map((line) => line.text));
      }
    } else if (check.status === "not-applicable") {
      lines.push(
        `${check.checkId}: NOT APPLICABLE — ${safeText(check.reason, "check reason")}`,
      );
    }
  }
  for (const issue of result.issues) {
    lines.push(
      `${issue.kind}: ${JSON.stringify(safeText(issue.file, "fix file"))} — ${safeText(issue.message, "fix issue")}`,
      `Remediation: ${safeText(issue.remediation, "fix remediation")}`,
    );
  }
  lines.push(
    "Next step: Review Zedbee's changes, stage the ones you want to keep, then run zedbee scan to verify the updated staged code and identify remaining findings.",
  );
  return `${lines.map((line) => styleFixResultLine(line, color)).join("\n")}\n`;
}

export function renderWarnings(
  warnings: readonly ReportMaintenanceWarning[],
): string {
  if (warnings.length === 0) return "";
  return `${warnings
    .flatMap((warning) => [
      "FIX PLAN MAINTENANCE WARNING",
      safeText(warning.code.replaceAll("_", " "), "warning code"),
      `Issue: ${safeText(warning.message, "warning message")}`,
      ...(warning.path === undefined
        ? []
        : [`Path: ${opaqueTemporaryReportPath(warning.path)}`]),
    ])
    .join("\n")}\n`;
}
