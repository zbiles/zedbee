import { join } from "node:path";
import type { ESLint } from "eslint";

/** Model a completed, clean lint result for every requested path. */
export function cleanEslintResults(
  root: string,
  patterns: string | string[],
): ESLint.LintResult[] {
  return (typeof patterns === "string" ? [patterns] : patterns).map((path) => ({
    filePath: join(root, path),
    messages: [],
    suppressedMessages: [],
    errorCount: 0,
    fatalErrorCount: 0,
    warningCount: 0,
    fixableErrorCount: 0,
    fixableWarningCount: 0,
    usedDeprecatedRules: [],
  }));
}

/** Model a completed lint result with one problem in every requested path. */
export function failingEslintResults(
  root: string,
  patterns: string | string[],
): ESLint.LintResult[] {
  return cleanEslintResults(root, patterns).map((result) => ({
    ...result,
    messages: [
      {
        ruleId: "no-debugger",
        severity: 2,
        line: 1,
        column: 1,
        message: "Unexpected 'debugger' statement.",
      },
    ],
    errorCount: 1,
  }));
}
