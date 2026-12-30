import { Environment } from "../../shared/settings/environment.js";
import { normalizeTerminalWidth } from "../../reports/output-format.js";

/** Where a command that only prints writes its output. */
export interface CommandOutput {
  writeStdout(value: string): void;
  writeStderr(value: string): void;
}

/** The terminal a command talks to. */
export interface CommandIO extends CommandOutput {
  readonly stdinIsTTY: boolean;
  readonly stdoutIsTTY: boolean;
  readonly width: number;
  readonly env: Record<string, string | undefined>;
}

/** This process's own terminal. */
export function processIO(): CommandIO {
  return {
    stdinIsTTY: process.stdin.isTTY === true,
    stdoutIsTTY: process.stdout.isTTY === true,
    width: normalizeTerminalWidth(process.stdout.columns),
    env: Environment.current.variables,
    writeStdout: (value) => void process.stdout.write(value),
    writeStderr: (value) => void process.stderr.write(value),
  };
}
