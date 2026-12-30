import { comparesBaseline } from "./selection.js";
import type { SnapshotSide } from "../../../core/configuration/file-policy.js";
import {
  coverageEvidence,
  type CoverageEvidence,
} from "../../../core/findings/coverage-evidence.js";
import type { CheckResult, Finding } from "../../../core/findings/types.js";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import type { PythonCheckId } from "./adapters.js";
import {
  engineCheck,
  isEnabled,
  type PythonSide,
  type PythonSides,
} from "./analysis-side.js";
import { createPythonBatch } from "./batch.js";
import { capturePythonSources } from "./capture-sources.js";
import { pythonComplexityFindings } from "./complexity-findings.js";
import { analyzePythonSnapshot } from "./engine.js";
import { pythonFormatFindings } from "./format-findings.js";
import type { PythonInstallation } from "../data/staged-runtime.js";
import { pythonRuleFindings } from "./rule-findings.js";

type AvailableInstallation = Extract<
  PythonInstallation,
  { status: "available" }
>;

async function analyzeSide(
  installation: AvailableInstallation,
  context: CheckRunContext,
  side: SnapshotSide,
): Promise<PythonSide> {
  const sources = await capturePythonSources(context, side);
  if (!sources.length) return { result: { files: [] }, files: {} };
  const files: Record<string, string> = {};
  for (const { path, text } of sources) files[path] = text;
  const result = await analyzePythonSnapshot({
    executable: installation.executable,
    parserPath: installation.parser,
    files: sources,
    signal: context.signal,
  });
  return { result, files };
}

function requireComplete(
  id: PythonCheckId,
  { baseline, target }: PythonSides,
): void {
  const incomplete = [
    ...(comparesBaseline(id) ? baseline.result.files : []),
    ...target.result.files,
  ].find((file) => file.incompleteChecks?.includes(engineCheck[id]));
  if (incomplete)
    throw new CheckIncompleteError({
      code: "PYTHON_PARSE_INCOMPLETE",
      message: "Python analysis could not parse a selected file.",
      path: incomplete.path,
      remediation: "Fix the syntax or exclude the file, then scan again.",
    });
}

async function collectFindings(
  id: PythonCheckId,
  context: CheckRunContext,
  sides: PythonSides,
): Promise<Finding[]> {
  switch (id) {
    case "formatting":
      return pythonFormatFindings(context, sides.target);
    case "lint":
    case "structuralSecurity":
      return pythonRuleFindings(id, context, sides);
    case "cyclomaticComplexity":
    case "readabilityComplexity":
      return pythonComplexityFindings(id, context, sides);
  }
}

function analyzedCoverage(
  id: PythonCheckId,
  context: CheckRunContext,
  { baseline, target }: PythonSides,
): CoverageEvidence {
  const compares = comparesBaseline(id);
  const before = compares ? baseline.result.files : [];
  return coverageEvidence("selected", [
    ...before
      .filter((file) => isEnabled(context, id, file.path, "baseline"))
      .map((file) => file.path),
    ...target.result.files
      .filter(
        (file) =>
          isEnabled(context, id, file.path, "target") &&
          (compares || file.formattedText !== undefined),
      )
      .map((file) => file.path),
  ]);
}

export function createPythonAnalysis(installation: AvailableInstallation) {
  let batch: (() => Promise<PythonSides>) | undefined;
  return async (
    id: PythonCheckId,
    context: CheckRunContext,
  ): Promise<CheckResult> => {
    batch ??= createPythonBatch((side) =>
      analyzeSide(installation, context, side),
    );
    const sides = await batch();
    requireComplete(id, sides);
    const findings = await collectFindings(id, context, sides);
    return {
      checkId: id,
      ...(context.baseComparison === true
        ? { coverageEvidence: analyzedCoverage(id, context, sides) }
        : {}),
      target: context.target.id,
      status: "completed",
      durationMs: 0,
      findings,
    };
  };
}
