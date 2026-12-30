import type { CommandIO } from "../../src/commands/shared/command-io.js";

export interface CapturedCommandIO extends CommandIO {
  readonly stdout: string[];
  readonly stderr: string[];
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
  width: number;
  env: Record<string, string | undefined>;
}

/** Command I/O that records output. It is 80 columns wide and not a terminal. */
export function captureCommandIO(
  options: {
    readonly stdinIsTTY?: boolean;
    readonly stdoutIsTTY?: boolean;
    readonly width?: number;
    readonly env?: Record<string, string | undefined>;
  } = {},
): CapturedCommandIO {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    stdinIsTTY: options.stdinIsTTY ?? false,
    stdoutIsTTY: options.stdoutIsTTY ?? false,
    width: options.width ?? 80,
    env: options.env ?? {},
    writeStdout: (value) => stdout.push(value),
    writeStderr: (value) => stderr.push(value),
  };
}
