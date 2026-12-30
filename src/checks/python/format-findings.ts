import { createHash } from "node:crypto";
import type { Finding } from "../../findings/types.js";
import type { CheckRunContext } from "../contract/adapter.js";
import {
  formattingTransformationRanges,
  intersectRanges,
} from "../prettier/format-diff.js";
import { isEnabled, type PythonSide } from "./analysis-side.js";

function formatFinding(
  file: string,
  range: { readonly start: number; readonly end: number },
): Finding {
  return {
    id: createHash("sha256")
      .update(`python-format\0${file}\0${range.start}\0${range.end}`)
      .digest("hex"),
    check: "formatting",
    rule: "ruff-format",
    severity: "error",
    message: "Staged Python code does not match the managed format.",
    location: { file, startLine: range.start, endLine: range.end },
    attribution: {
      kind: "transformation-diff",
      staged: true,
      evidence: ["Python formatting overlaps staged lines"],
    },
  };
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
    );
    const added = context.changeSet.files.get(path)?.addedRanges ?? [];
    for (const range of intersectRanges(ranges, added))
      findings.push(formatFinding(path, range));
  }
  return findings;
}
