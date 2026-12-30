import { Environment } from "../settings/environment.js";
import type { startTelemetry } from "../telemetry/client.js";
import type { CommandTelemetry } from "../telemetry/command-run.js";
import type { UpdateNotice } from "../updates/metadata.js";
import type { executeAgentCommand } from "../commands/agent/command.js";
import type { executeFixCommand } from "../commands/fix/command.js";
import type { executeInitCommand } from "../commands/init/command.js";
import type { executeScanCommand } from "../commands/scan/command.js";
import { normalizeTerminalWidth } from "../reports/output-format.js";

export interface CliDependencies {
  readonly startTelemetry?: typeof startTelemetry;
  readonly executeInitCommand?: typeof executeInitCommand;
  readonly executeScanCommand?: typeof executeScanCommand;
  readonly executeFixCommand?: typeof executeFixCommand;
  readonly executeAgentCommand?: typeof executeAgentCommand;
}

/** State shared by one CLI invocation's hooks, commands, and finalization. */
export interface CliContext {
  readonly argv: readonly string[];
  readonly dependencies: CliDependencies;
  readonly controller: AbortController;
  exitCode: number;
  interrupted: "SIGINT" | "SIGTERM" | undefined;
  telemetry: CommandTelemetry | undefined;
  initStartedAt: number | undefined;
  skipAutomaticPull: boolean;
  updateNotice: UpdateNotice | undefined;
  updateColor: boolean;
  updateIndented: boolean;
}

export function createCliContext(
  argv: readonly string[],
  dependencies: CliDependencies,
): CliContext {
  return {
    argv,
    dependencies,
    controller: new AbortController(),
    exitCode: 0,
    interrupted: undefined,
    telemetry: undefined,
    initStartedAt: undefined,
    skipAutomaticPull: false,
    updateNotice: undefined,
    updateColor: false,
    updateIndented: false,
  };
}

export function commandOutputIO() {
  return {
    writeStdout: (value: string): void => void process.stdout.write(value),
    writeStderr: (value: string): void => void process.stderr.write(value),
  };
}

export function commandTerminalIO() {
  return {
    stdinIsTTY: process.stdin.isTTY === true,
    stdoutIsTTY: process.stdout.isTTY === true,
    width: normalizeTerminalWidth(process.stdout.columns),
    env: Environment.current.variables,
    ...commandOutputIO(),
  };
}
