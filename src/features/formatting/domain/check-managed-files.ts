import * as prettier from "prettier";
import { prettierOptions } from "../../../core/configuration/checks/formatting.js";
import type { Finding, CheckResult } from "../../../core/findings/types.js";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import { incompleteResult } from "../../../core/checks/results/incomplete-result.js";
import {
  attributeFormatting,
  comparisonIncomplete,
} from "./formatting-findings.js";
import {
  SYNTAX_ERROR_REMEDIATION,
  syntaxErrorLine,
  syntaxErrorMessage,
} from "../contract/syntax-error.js";
import { sourceForFile } from "../data/formatting-source.js";
import { isSupportedPrettierPath } from "../../../core/checks/applicability/formatting-paths.js";
import { managedParserFor } from "../../../core/checks/applicability/managed-parser.js";
import type { ManagedFile } from "../data/target-files.js";

async function checkManagedFile(
  context: CheckRunContext,
  file: string,
  settings: ManagedFile["settings"],
  findings: Finding[],
): Promise<number | CheckResult> {
  try {
    const source = await sourceForFile(context.snapshots.targetDir, file);
    if (source === undefined) return 0;
    if (!isSupportedPrettierPath(file)) return 0;
    const format = (text: string) =>
      prettier.format(text, {
        ...prettierOptions(settings),
        filepath: file,
        parser: managedParserFor(file, text)!,
      });
    const formatted = await format(source);
    findings.push(
      ...(await attributeFormatting(context, {
        file,
        source,
        formatted,
        engine: "managed",
        format,
      })),
    );
    return 1;
  } catch (error) {
    if (context.signal.aborted) throw error;
    if (error instanceof CheckIncompleteError)
      return comparisonIncomplete(error);
    const line = syntaxErrorLine(error);
    return incompleteResult({
      checkId: "formatting",
      durationMs: 0,
      code: "PRETTIER_FAILED",
      message:
        line === undefined
          ? `Prettier could not analyze ${file}.`
          : syntaxErrorMessage(file, line),
      path: file,
      remediation:
        line === undefined
          ? "Fix the parser or file-reading error, then stage the result."
          : SYNTAX_ERROR_REMEDIATION,
    });
  }
}

export async function checkManagedFiles(
  context: CheckRunContext,
  managedFiles: readonly ManagedFile[],
  findings: Finding[],
  evidence?: Set<string>,
): Promise<number | CheckResult> {
  let managedChecked = 0;
  for (const { file, settings } of managedFiles) {
    if (context.signal.aborted) {
      throw new Error("Formatting check aborted");
    }
    const checked = await checkManagedFile(context, file, settings, findings);
    if (typeof checked !== "number") return checked;
    managedChecked += checked;
    if (checked > 0) evidence?.add(file);
  }
  return managedChecked;
}
