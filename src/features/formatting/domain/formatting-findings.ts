import { defined } from "../../../shared/defined.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import { incompleteResult } from "../../../core/checks/results/incomplete-result.js";
import { managedAutomaticFixFor } from "../../../core/findings/attribution/fingerprint.js";
import type { CheckResult, Finding } from "../../../core/findings/types.js";
import type { LineRange } from "../../../core/git/change-set.js";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import { formattingFingerprint } from "./fingerprint.js";
import {
  formattingProblems,
  type FormattedVersion,
} from "./formatting-problems.js";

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
        ? "This code does not match Zedbee's managed Prettier format."
        : "This code does not match this project's Prettier format.",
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

/** A problem on lines the change did not add, such as next to a deletion. */
function findingElsewhere(
  file: string,
  { start, end }: LineRange,
  engine: "managed" | "project",
): Finding {
  const found = finding(file, start, end, engine);
  return {
    ...found,
    attribution: {
      ...found.attribution,
      evidence: ["The file matched the Prettier format before this change"],
    },
  };
}

interface FormattedFile extends FormattedVersion {
  readonly engine: "managed" | "project";
}

/** Reports the formatting problems this change causes. */
export async function attributeFormatting(
  context: CheckRunContext,
  input: FormattedFile,
): Promise<Finding[]> {
  try {
    const { file, engine } = input;
    const { onStagedLines, elsewhere } = await formattingProblems(
      context,
      input,
    );
    return [
      ...onStagedLines.map(({ start, end }) =>
        finding(file, start, end, engine),
      ),
      ...elsewhere.map((range) => findingElsewhere(file, range, engine)),
    ].sort((a, b) => a.location!.startLine! - b.location!.startLine!);
  } catch (error) {
    if (!(error instanceof CheckIncompleteError)) throw error;
    throw new CheckIncompleteError({
      code: error.code,
      message: `The formatting comparison for ${input.file} exceeded its time limit.`,
      path: input.file,
      remediation: error.remediation,
    });
  }
}

export function comparisonIncomplete(error: CheckIncompleteError): CheckResult {
  return incompleteResult({
    checkId: "formatting",
    durationMs: 0,
    code: error.code,
    message: error.message,
    ...defined({ path: error.path }),
    remediation: error.remediation,
  });
}
