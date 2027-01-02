import { isRecord } from "../../../shared/is-record.js";

/** The line of a syntax error that Prettier reports, if it is one. */
export function syntaxErrorLine(error: unknown): number | undefined {
  if (!(error instanceof Error) || !("loc" in error) || !isRecord(error.loc))
    return undefined;
  const { start } = error.loc;
  const line = isRecord(start) ? start.line : error.loc.line;
  return Number.isSafeInteger(line) && (line as number) > 0
    ? (line as number)
    : undefined;
}

export const SYNTAX_ERROR_REMEDIATION =
  "Fix the syntax error and stage the result, or exclude the file if it is not meant to be formatted.";

export function syntaxErrorMessage(file: string, line: number): string {
  return `${file} has a syntax error on line ${line}, so Prettier could not format it.`;
}
