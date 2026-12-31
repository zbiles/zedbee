import { Environment } from "../settings/environment.js";
import { positiveTerminalWidth } from "../text/terminal-width.js";

export type RequestedOutputFormat = "auto" | "ink" | "text" | "json" | "sarif";
export type ReportingSurface = Exclude<RequestedOutputFormat, "auto">;

/** Turns "auto" into the format this terminal can show. */
export function selectOutputFormat(
  requested: RequestedOutputFormat,
  {
    stdoutIsTTY,
    width,
    env = {},
  }: {
    readonly stdoutIsTTY: boolean;
    readonly width?: number;
    readonly env?: Readonly<Record<string, string | undefined>>;
  },
): ReportingSurface {
  if (requested !== "auto") {
    return requested;
  }
  return usesLinearAutomaticOutput(stdoutIsTTY, width, env) ? "text" : "ink";
}

function usesLinearAutomaticOutput(
  stdoutIsTTY: boolean,
  width: number | undefined,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  const knownWidth = positiveTerminalWidth(width);
  const { inCi, dumbTerminal, screenReader } = new Environment(env);
  return (
    !stdoutIsTTY ||
    (knownWidth !== undefined && knownWidth < 80) ||
    inCi ||
    dumbTerminal ||
    screenReader
  );
}

/** The signals that end a command early, with the exit code each one gives. */
export const INTERRUPT_EXIT_CODES = {
  /** The terminal window was closed. */
  SIGHUP: 129,
  SIGINT: 130,
  SIGTERM: 143,
} as const;

export type InterruptSignal = keyof typeof INTERRUPT_EXIT_CODES;
