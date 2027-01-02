import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import type { LRParser } from "@lezer/lr";
import { incompletePythonAnalysis } from "../contract/analysis-error.js";
import { scorePythonReadability, type PythonMetric } from "./readability.js";
import {
  isSyntaxCheck,
  selectedChecks,
  type PythonFileResult,
  type PythonSnapshotFile,
  type PythonSnapshotOptions,
} from "./snapshot-contract.js";

/** Load the verified companion parser, only when a selected check needs it. */
export async function loadPythonParser(
  options: PythonSnapshotOptions,
): Promise<LRParser | undefined> {
  if (!options.files.some((file) => selectedChecks(file).some(isSyntaxCheck)))
    return undefined;
  const path = options.parserPath;
  if (
    !path ||
    (!isAbsolute(path) && !path.startsWith("data:text/javascript;base64,"))
  )
    throw incompletePythonAnalysis();
  try {
    const { parser } = (await import(
      path.startsWith("data:") ? path : pathToFileURL(path).href
    )) as { parser: LRParser };
    if (!parser || typeof parser.parse !== "function")
      throw incompletePythonAnalysis();
    return parser;
  } catch {
    throw incompletePythonAnalysis();
  }
}

/** Record readability scores, and placeholders that Ruff's C901 fills in. */
export async function recordSyntaxMetrics(
  file: PythonSnapshotFile,
  parser: LRParser,
  result: PythonFileResult,
): Promise<void> {
  const checks = selectedChecks(file);
  if (!checks.some(isSyntaxCheck)) return;
  let metrics: PythonMetric[];
  try {
    metrics = await scorePythonReadability(file.text, parser);
  } catch {
    result.incompleteChecks = checks.filter(isSyntaxCheck);
    return;
  }
  const readability = checks.includes("readability");
  const complexity = checks.includes("complexity");
  for (const metric of metrics) {
    const entity = {
      name: metric.name,
      identity: metric.identity,
      startLine: metric.startLine,
      endLine: metric.endLine,
    };
    if (readability)
      result.diagnostics.push({
        check: "readability",
        ruleId: "readability-complexity",
        message: "Readability complexity metric.",
        line: metric.startLine,
        endLine: metric.endLine,
        column: 1,
        endColumn: 1,
        metric: metric.score,
        entity,
      });
    if (complexity && metric.name !== "<lambda>")
      result.diagnostics.push({
        check: "complexity",
        ruleId: "C901",
        message: "Cyclomatic complexity metric.",
        line: metric.definitionLine,
        endLine: metric.endLine,
        column: metric.definitionColumn,
        endColumn: metric.definitionColumn,
        metric: 1,
        entity,
      });
  }
}
