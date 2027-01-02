import { sha256Hex } from "../../../shared/sha256.js";
import type { Finding } from "../../../core/findings/types.js";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import { formattingProblems } from "../../formatting/index.js";
import type { LineRange } from "../../../core/git/change-set.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import { isEnabled, type PythonSide } from "./analysis-side.js";

function formatFinding(
  file: string,
  range: LineRange,
  evidence: string,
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
      evidence: [evidence],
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

/** Formats one version of a file, or returns undefined when Ruff cannot. */
export type FormatPython = (
  path: string,
  text: string,
) => Promise<string | undefined>;

/** Reports the formatting problems this change causes. */
export async function pythonFormatFindings(
  context: CheckRunContext,
  target: PythonSide,
  format: FormatPython,
): Promise<Finding[]> {
  const findings: Finding[] = [];
  for (const { path, formattedText } of target.result.files) {
    if (
      !isEnabled(context, "formatting", path, "target") ||
      formattedText === undefined
    )
      continue;
    const { onStagedLines, elsewhere } = await formattingProblems(context, {
      file: path,
      source: target.files[path]!,
      formatted: formattedText,
      format: (text) => format(path, text),
    }).catch((error: unknown) => {
      throw error instanceof CheckIncompleteError
        ? comparisonTimeout(error, path)
        : error;
    });
    for (const range of onStagedLines)
      findings.push(
        formatFinding(path, range, "Python formatting overlaps staged lines"),
      );
    for (const range of elsewhere)
      findings.push(
        formatFinding(
          path,
          range,
          "The file matched the managed format before this change",
        ),
      );
  }
  return findings;
}
