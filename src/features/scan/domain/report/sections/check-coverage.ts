import { HEADINGS } from "../../../../reports/index.js";
import { gatesCommit } from "../../../../../core/catalog/scan-mode.js";
import { checkDefinition } from "../../../../../core/catalog/check-definitions.js";
import { displayRepositoryPath } from "../../../../../shared/display-text.js";
import { SCOPE_REASONS } from "../../../../../core/catalog/scope-reason.js";
import type {
  CheckResult,
  Finding,
} from "../../../../../core/findings/types.js";
import { validateReportDisplayStrings } from "../../../../../core/checks/results/sanitize-result.js";
import {
  chunkTerminalCells,
  wrapTerminalWords,
} from "../../../../../shared/text/cells.js";
import { comparePreviewFindings } from "./finding-priority.js";
import { checkName } from "./check-label.js";
import { checkLabel } from "../../../../../core/catalog/check-label.js";
import type { ScanReport } from "../../../../reports/index.js";
import { changedScopeLabel, emptyChangesCopy } from "./source-identity.js";
import { countLabel, countNoun } from "../../../../../shared/count-label.js";

export function checkCoverage(
  report: ScanReport,
): Readonly<{ completed: number; skipped: number; incomplete: number }> {
  return {
    completed: report.checks.filter((check) => check.status === "completed")
      .length,
    skipped: report.checks.filter((check) => check.status === "skipped").length,
    incomplete: report.checks.filter((check) => check.status === "incomplete")
      .length,
  };
}

export function coverageLine(report: ScanReport): string {
  const { completed, skipped, incomplete } = checkCoverage(report);
  return `${countLabel(completed, "check")} run · ${skipped} skipped · ${incomplete} incomplete`;
}

export function skippedCheckSummaries(
  checks: readonly CheckResult[],
): readonly string[] {
  const groups = new Map<string, Set<string>>();
  for (const check of checks) {
    if (check.status !== "skipped") continue;
    const reason = check.skipReason ?? "Not applicable";
    let checksForReason = groups.get(reason);
    if (checksForReason === undefined) {
      checksForReason = new Set();
      groups.set(reason, checksForReason);
    }
    checksForReason.add(checkName(check));
  }
  return [...groups].map(
    ([reason, names]) => `${reason} — ${[...names].join(", ")}`,
  );
}

export function allowedScanDetail(report: ScanReport): string {
  if (report.changedFileCount === 0) return emptyChangesCopy(report);
  const verdict = gatesCommit(report.mode) ? "Commit allowed." : "Scan passed.";
  const coverage = checkCoverage(report);
  if (
    report.summary.warnings > 0 ||
    report.summary.incomplete > 0 ||
    coverage.incomplete > 0
  ) {
    const concerns = [
      ...(report.summary.warnings > 0 ? ["warnings"] : []),
      ...(report.summary.incomplete > 0 || coverage.incomplete > 0
        ? ["incomplete checks"]
        : []),
    ];
    return `${verdict} Review ${concerns.join(" and ")}.`;
  }
  if (coverage.completed === 0) {
    if (coverage.skipped === 0)
      return `No checks ran for the selected changes. ${verdict}`;
    return `No applicable checks for the ${changedScopeLabel(report.mode)}. ${verdict}`;
  }
  if (coverage.skipped > 0) {
    const completed = report.checks.filter(
      (check) => check.status === "completed",
    );
    const passed =
      completed.length === 1
        ? `${checkLabel(completed[0]!.checkId)} passed.`
        : `${coverage.completed} checks passed.`;
    return `${passed} Other checks were skipped. ${verdict}`;
  }
  return `All checks passed. ${verdict}`;
}

export function scanOutcomeHeading(report: ScanReport): string {
  if (report.outcome === "incomplete") return HEADINGS.scanIncomplete;
  if (report.outcome === "blocked")
    return gatesCommit(report.mode)
      ? HEADINGS.commitBlocked
      : HEADINGS.scanBlocked;
  return gatesCommit(report.mode)
    ? HEADINGS.commitAllowed
    : HEADINGS.scanPassed;
}

export function scanOutcomeDetail(
  report: ScanReport,
  detailed = false,
): string {
  const blocked = gatesCommit(report.mode)
    ? "Commit blocked."
    : "Scan blocked.";
  if (report.outcome === "blocked")
    return report.mode === "base"
      ? "Blocking findings in selected commits."
      : `A check failed. ${blocked}`;
  if (report.outcome === "incomplete") {
    const guidance = detailed
      ? " Review INCOMPLETE CHECKS above for details."
      : "";
    return `A required check could not finish.${guidance} ${gatesCommit(report.mode) ? blocked : "Scan incomplete."}`;
  }
  return allowedScanDetail(report);
}

/** Identify the first visible blocker without repeating its diagnostic prose. */
export function blockedFindingLines(
  report: ScanReport,
  visibleFindings: readonly Finding[],
  width: number,
): readonly string[] {
  if (report.outcome !== "blocked") return [];

  const candidates =
    report.summary.findings.length > 0
      ? report.summary.findings
      : visibleFindings;
  const ordered = candidates
    .filter(
      ({ severity, attribution }) => severity === "error" && attribution.staged,
    )
    .sort(comparePreviewFindings);
  const seen = new Set<string>();
  const visibleIds = new Set(visibleFindings.map((finding) => finding.id));
  const selection = [
    ...ordered.filter((finding) => visibleIds.has(finding.id)),
    ...ordered.filter((finding) => !visibleIds.has(finding.id)),
  ];
  const firstPerCheck = selection.filter((finding) => {
    if (seen.has(finding.check)) return false;
    seen.add(finding.check);
    return true;
  });
  firstPerCheck.sort(comparePreviewFindings);
  const findings = validateReportDisplayStrings({
    checks: [],
    summary: { findings: firstPerCheck },
  }).summaryFindings;
  if (findings.length === 0) return [];
  const lines: string[] = [];
  for (const finding of findings) {
    lines.push(
      ...wrapTerminalWords(
        `${checkLabel(finding.check)} · ${finding.rule}`,
        width,
      ),
    );
    if (finding.location !== undefined) {
      const { file, startLine, startColumn } = finding.location;
      const line = startLine === undefined ? "" : `:${startLine}`;
      const column =
        startLine === undefined || startColumn === undefined
          ? ""
          : `:${startColumn}`;
      lines.push(...chunkTerminalCells(`${file}${line}${column}`, width));
    }
  }
  const remaining = report.summary.failed - findings.length;
  if (remaining > 0) {
    const label = countNoun(remaining, "finding");
    lines.push(
      ...wrapTerminalWords(
        `${remaining} more blocking ${label}. See the detailed findings.`,
        width,
      ),
    );
  }
  return lines;
}

export function noCompletedChecksText(report: ScanReport): string {
  return checkCoverage(report).incomplete > 0
    ? "No checks completed"
    : "No checks ran";
}

export function scanResultCountLine(
  report: ScanReport,
  includeFailed: boolean,
): string {
  const { passed, warnings, failed } = report.summary;
  const passedText =
    passed === 0 && checkCoverage(report).completed === 0
      ? noCompletedChecksText(report)
      : `${passed} passed`;
  return `${passedText} · ${countLabel(warnings, "warning")}${includeFailed ? ` · ${failed} failed` : ""}`;
}

/** Joins the listed paths, then counts any that were left out. */
function pathList(paths: readonly string[], total: number): string {
  const more = total - paths.length;
  return [
    ...paths.map(displayRepositoryPath),
    ...(more > 0 ? [`+${more} more`] : []),
  ].join(", ");
}

const BROADENING_PATHS = "Changed files that can affect others";

function broadScopeLines({
  scopeReason,
  coverageEvidence: evidence,
}: CheckResult): readonly string[] {
  if (scopeReason === undefined) return [];
  const reason = SCOPE_REASONS[scopeReason];
  if (scopeReason !== "inputs" || evidence === undefined) return [reason];
  if (evidence.kind === "cached")
    return [
      reason,
      "  Cached; run again with --no-cache to list those files, where available.",
    ];
  return evidence.kind === "trigger" && evidence.total > 0
    ? [
        reason,
        `  ${BROADENING_PATHS}: ${pathList(evidence.paths, evidence.total)}`,
      ]
    : [reason];
}

/** Gives each reason once, with every check that it applies to. */
export function broadScopeSummaries(
  checks: readonly CheckResult[],
): readonly string[] {
  const groups = new Map<
    string,
    { readonly lines: readonly string[]; readonly names: string[] }
  >();
  for (const check of checks) {
    const lines = broadScopeLines(check);
    if (lines.length === 0) continue;
    const key = JSON.stringify(lines);
    const group = groups.get(key) ?? { lines, names: [] };
    group.names.push(checkName(check));
    groups.set(key, group);
  }
  return [...groups.values()].flatMap(
    ({ lines: [reason, ...details], names }) => [
      `${names.join(", ")}: ${reason}`,
      ...details,
    ],
  );
}

function rangeCheckLines(check: CheckResult): readonly string[] {
  const name = checkName(check);
  if (check.status !== "completed")
    return [`${name}: ${check.status}; coverage is not complete.`];
  const description =
    check.scopeReason === undefined
      ? (checkDefinition(check.checkId)?.rangeScope ??
        "Check-specific inputs; exact analyzed files are not recorded.")
      : SCOPE_REASONS[check.scopeReason];
  const evidence = check.coverageEvidence;
  if (evidence?.kind === "cached") return [`${name}: ${description} Cached.`];
  const summary = `${name}: ${description}`;
  if (evidence === undefined || evidence.total === 0) return [summary];
  const label =
    evidence.kind === "trigger"
      ? BROADENING_PATHS
      : "Selected paths (baseline and target)";
  return [summary, `  ${label}: ${pathList(evidence.paths, evidence.total)}`];
}

/** Range paths describe the comparison, not an inventory of analyzer inputs. */
export function rangeCoverageSummaries(report: ScanReport): readonly string[] {
  if (report.mode !== "base") return [];
  const { changedPaths, checks } = report;
  if (changedPaths === undefined) return broadScopeSummaries(checks);
  const total = report.changedFileCount ?? changedPaths.length;
  const lines =
    changedPaths.length === 0
      ? []
      : [`Changed range paths: ${pathList(changedPaths, total)}`];
  if (checks.length === 0) return lines;
  lines.push("Check scope:", ...checks.flatMap(rangeCheckLines));
  const hasCached = checks.some(
    (check) =>
      check.status === "completed" && check.coverageEvidence?.kind === "cached",
  );
  if (hasCached)
    lines.push(
      "Run again with --no-cache to list selected paths for cached checks, where available.",
    );
  return lines;
}
