import { Environment } from "../../../shared/settings/environment.js";
import { positiveTerminalWidth } from "../../../shared/ui/terminal-width.js";
import type {
  RequestedOutputFormat,
  ReportingSurface as OutputFormat,
} from "./reporting-options.js";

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
