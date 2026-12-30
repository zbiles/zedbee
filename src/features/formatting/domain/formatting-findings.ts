import { managedAutomaticFixFor } from "../../../core/findings/attribution/fingerprint.js";
import type { Finding } from "../../../core/findings/types.js";
import type { ChangedFile } from "../../../core/git/change-set.js";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import { formattingFingerprint } from "./fingerprint.js";
import {
  formattingTransformationRanges,
  intersectRanges,
} from "../data/format-diff.js";

function stagedRanges(
  context: CheckRunContext,
  file: string,
): ChangedFile["addedRanges"] {
  return context.changeSet.files.get(file)?.addedRanges ?? [];
}

export function finding(
  file: string,
  startLine: number,
  endLine: number,
  engine: "managed" | "project",
): Finding {
  return {
    id: formattingFingerprint(file, startLine, endLine),
    check: "formatting",
    rule: "prettier",
    severity: "error",
    message:
      engine === "managed"
        ? "Staged code does not match Zedbee's managed Prettier format."
        : "Staged code does not match this project's Prettier format.",
    location: { file, startLine, endLine },
    remediation:
      "Run zedbee fix formatting, review the working-file changes, and stage the desired result.",
    automaticFix: managedAutomaticFixFor("formatting")!,
    attribution: {
      kind: "transformation-diff",
      staged: true,
      evidence: [
        `Prettier transformation overlaps staged target lines ${startLine}-${endLine}`,
      ],
    },
  };
}

interface FormattedFile {
  readonly file: string;
  readonly source: string;
  readonly formatted: string;
  readonly engine: "managed" | "project";
}

/** Reports only the formatting changes that overlap staged lines. */
export async function attributeFormatting(
  context: CheckRunContext,
  { file, source, formatted, engine }: FormattedFile,
): Promise<Finding[]> {
  const transformations = await formattingTransformationRanges(
    source,
    formatted,
    { signal: context.signal },
  );
  return intersectRanges(transformations, stagedRanges(context, file)).map(
    (range) => finding(file, range.start, range.end, engine),
  );
}
