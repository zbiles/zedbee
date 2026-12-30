import { sanitizeSourceLine } from "../../../shared/source-line.js";

/**
 * Error text from package managers and evaluated project configuration can
 * carry terminal control sequences; neutralize them before display.
 */
export function terminalErrorText(cause: unknown, fallback: string): string {
  if (!(cause instanceof Error)) return fallback;
  return cause.message.split(/\r?\n/u).map(sanitizeSourceLine).join("\n");
}
