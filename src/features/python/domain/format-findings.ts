import { sha256Hex } from "../../../shared/sha256.js";
import type { Finding } from "../../../core/findings/types.js";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import { formattingTransformationRanges } from "../../formatting/index.js";
import { intersectRanges } from "../../../core/git/change-set.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import { isEnabled, type PythonSide } from "./analysis-side.js";

function formatFinding(
  file: string,
  range: { readonly start: number; readonly end: number },
): Finding {
  return {
    id: sha256Hex(`python-format\0${file}\0${range.start}\0${range.end}`),
    check: "formatting",
    rule: "ruff-format",
    severity: "error",
    message: "This Python code does not match the managed format.",
    location: { file, startLine: range.start, endLine: range.end },
    attribution: {
      kind: "transformation-diff",
      staged: true,
      evidence: ["Python formatting overlaps staged lines"],
    },
  };
}

function comparisonTimeout(
  { code }: CheckIncompleteError,
  path: string,
): CheckIncompleteError {
  return new CheckIncompleteError({
    code,
    message: `The formatting comparison for ${path} exceeded its time limit.`,
    path,
    remediation:
      "Format the file with Ruff directly, then review and stage it and scan again.",
  });
}

/** Report the staged lines that the formatter would change. */
export async function pythonFormatFindings(
  context: CheckRunContext,
  target: PythonSide,
): Promise<Finding[]> {
  const findings: Finding[] = [];
  for (const { path, formattedText } of target.result.files) {
    if (
      !isEnabled(context, "formatting", path, "target") ||
      formattedText === undefined
    )
      continue;
    const ranges = await formattingTransformationRanges(
      target.files[path]!,
      formattedText,
      { signal: context.signal },
    ).catch((error: unknown) => {
      throw error instanceof CheckIncompleteError
        ? comparisonTimeout(error, path)
        : error;
    });
    const added = context.changeSet.files.get(path)?.addedRanges ?? [];
    for (const range of intersectRanges(ranges, added))
      findings.push(formatFinding(path, range));
  }
  return findings;
}
