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
import { pythonFormatFindings, type FormatPython } from "./format-findings.js";
import type { PythonInstallation } from "../data/staged-runtime.js";
import { pythonRuleFindings } from "./rule-findings.js";
import { isSyntaxCheck, type PythonFileResult } from "./snapshot-contract.js";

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

/** Formats text that is in neither captured side, such as an older version. */
function pythonFormatter(
  installation: AvailableInstallation,
  signal: AbortSignal,
): FormatPython {
  return async (path, text) => {
    const { files } = await analyzePythonSnapshot({
      executable: installation.executable,
      parserPath: installation.parser,
      files: [{ path, text, policy: { checks: ["formatting"] } }],
      signal,
    });
    return files[0]?.formattedText;
  };
}

function unparsedFiles(
  id: PythonCheckId,
  side: PythonSide,
): readonly PythonFileResult[] {
  return side.result.files.filter((file) =>
    file.incompleteChecks?.includes(engineCheck[id]),
  );
}

/** Ruff accepts the file, but the parser that scores functions does not. */
function isOnlyUnscored(id: PythonCheckId, file: PythonFileResult): boolean {
  return isSyntaxCheck(engineCheck[id]) && file.invalidSyntaxLine === undefined;
}

function unparsedReason(id: PythonCheckId, file: PythonFileResult) {
  if (isOnlyUnscored(id, file))
    return {
      message:
        "This file is valid Python, but it uses syntax that Zedbee cannot score yet.",
      remediation: `Nothing is wrong with the file. Exclude it from ${id}, then scan again.`,
    };
  const line = file.invalidSyntaxLine;
  return {
    message: `This file has invalid Python syntax${line === undefined ? "" : ` on line ${line}`}.`,
    remediation: "Fix the syntax, then scan again.",
  };
}

function requireParsedTarget(id: PythonCheckId, target: PythonSide): void {
  const [file] = unparsedFiles(id, target);
  if (file !== undefined)
    throw new CheckIncompleteError({
      code: "PYTHON_PARSE_INCOMPLETE",
      path: file.path,
      ...unparsedReason(id, file),
    });
}

/**
 * Old code that cannot be parsed only matters when the new code has a problem
 * to blame, so a commit that repairs broken syntax still completes.
 */
function requireParsedBaseline(
  id: PythonCheckId,
  { changeSet }: CheckRunContext,
  baseline: PythonSide,
  findings: readonly Finding[],
): void {
  if (!comparesBaseline(id)) return;
  const unparsed = new Map(
    unparsedFiles(id, baseline).map((file) => [file.path, file]),
  );
  const earlier = ({ file }: { readonly file: string }) =>
    unparsed.get(changeSet.files.get(file)?.previousPath ?? file);
  for (const { attribution, location } of findings) {
    if (!attribution.staged || location === undefined) continue;
    const file = earlier(location);
    if (file === undefined) continue;
    const reason = isOnlyUnscored(id, file)
      ? "uses syntax that Zedbee cannot score yet"
      : "has invalid syntax";
    throw new CheckIncompleteError({
      code: "PYTHON_PARSE_INCOMPLETE",
      message: `This file has a problem on line ${location.startLine}, but its earlier version ${reason}, so the problem may not be new.`,
      path: location.file,
      remediation: "Fix that problem or exclude the file, then scan again.",
    });
  }
}

async function collectFindings(
  id: PythonCheckId,
  context: CheckRunContext,
  sides: PythonSides,
  format: FormatPython,
): Promise<Finding[]> {
  switch (id) {
    case "formatting":
      return pythonFormatFindings(context, sides.target, format);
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
    requireParsedTarget(id, sides.target);
    const findings = await collectFindings(
      id,
      context,
      sides,
      pythonFormatter(installation, context.signal),
    );
    requireParsedBaseline(id, context, sides.baseline, findings);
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
