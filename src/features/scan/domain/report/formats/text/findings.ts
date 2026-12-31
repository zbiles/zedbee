import type { Finding } from "../../../../../../core/findings/types.js";
import { compareCodeUnits } from "../../../../../../shared/compare.js";
import {
  chunkTerminalCells,
  padStartTerminalCells,
  terminalCellWidth,
  truncateTerminalCells,
  wrapLabeledTerminalWords,
} from "../../../../../../shared/text/cells.js";
import { findingCheckLabel } from "../../sections/check-label.js";

export function descriptionLines(
  label: "Issue" | "Fix" | "Attribution" | "Path",
  value: string,
  width: number,
): string[] {
  const indent = label === "Attribution" ? "    " : "       ";
  return wrapLabeledTerminalWords(`${indent}${label}: `, value, width);
}

function findingHeader(finding: Finding, width: number): string[] {
  const left = `${findingCheckLabel(finding.check)}  ${finding.rule}`;
  const location = finding.location;
  if (location === undefined) return chunkTerminalCells(left, width);
  const right = `${location.file}:${location.startLine ?? 1}`;
  const gap = width - terminalCellWidth(left) - terminalCellWidth(right);
  if (gap >= 8) return [`${left}${" ".repeat(gap)}${right}`];
  return [
    ...chunkTerminalCells(left, width),
    ...chunkTerminalCells(right, width).map((line) =>
      padStartTerminalCells(line, width),
    ),
  ];
}

function sourceLine(finding: Finding, width: number): string | undefined {
  const excerpt = finding.sourceExcerpt;
  if (excerpt === undefined) return undefined;
  const text = excerpt.redacted ? "[redacted]" : (excerpt.text ?? "");
  return truncateTerminalCells(
    `${String(excerpt.line).padStart(4)} │ ${text}`,
    width,
  );
}

function findingLines(
  finding: Finding,
  width: number,
  verbose: boolean,
): string[] {
  const source = sourceLine(finding, width);
  const lines = [
    ...findingHeader(finding, width),
    ...(source === undefined ? [] : [source]),
    ...descriptionLines("Issue", finding.message, width),
  ];
  if (finding.remediation !== undefined) {
    lines.push(...descriptionLines("Fix", finding.remediation, width));
  }
  if (verbose) {
    const evidence = [...finding.attribution.evidence].sort(compareCodeUnits);
    lines.push(
      ...descriptionLines(
        "Attribution",
        `${finding.attribution.kind}${
          evidence.length === 0 ? "" : ` · ${evidence.join(" · ")}`
        }`,
        width,
      ),
    );
  }
  return lines;
}

export function renderedFindings(
  findings: readonly Finding[],
  width: number,
  verbose: boolean,
): string[] {
  return findings.flatMap((finding) => [
    "",
    ...findingLines(finding, width, verbose),
  ]);
}

export function findingSectionLines(
  heading: "BLOCKING FINDINGS" | "WARNINGS",
  findings: readonly Finding[],
  width: number,
  verbose: boolean,
): string[] {
  if (findings.length === 0) return [];
  return ["", heading, ...renderedFindings(findings, width, verbose)];
}
