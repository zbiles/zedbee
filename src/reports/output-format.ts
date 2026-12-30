import { Environment } from "../shared/settings/environment.js";
import type {
  RequestedOutputFormat,
  ReportingSurface as OutputFormat,
} from "../scan/reporting-options.js";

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
): OutputFormat {
  if (requested !== "auto") {
    return requested;
  }
  return usesLinearAutomaticOutput(stdoutIsTTY, width, env) ? "text" : "ink";
}

function positiveTerminalWidth(value: unknown): number | undefined {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value > 0
    ? value
    : undefined;
}

export function normalizeTerminalWidth(value: unknown): number {
  return positiveTerminalWidth(value) ?? 80;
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

export function signalExitCode(signal: "SIGINT" | "SIGTERM"): 130 | 143 {
  return signal === "SIGINT" ? 130 : 143;
}
