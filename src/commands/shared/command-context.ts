import type { startTelemetry } from "../../telemetry/client.js";
import type { CommandTelemetry } from "../../telemetry/command-run.js";
import type { executeAgentCommand } from "../agent/command.js";
import type { executeFixCommand } from "../fix/command.js";
import type { executeInitCommand } from "../init/command.js";
import type { executeScanCommand } from "../scan/command.js";
import type { CommandIO } from "./command-io.js";

/** Implementations a caller may replace; each default loads on first use. */
export interface CommandDependencies {
  readonly startTelemetry?: typeof startTelemetry;
  readonly executeInitCommand?: typeof executeInitCommand;
  readonly executeScanCommand?: typeof executeScanCommand;
  readonly executeFixCommand?: typeof executeFixCommand;
  readonly executeAgentCommand?: typeof executeAgentCommand;
}

/** What one invocation gives the command it runs. */
export interface CommandContext {
  readonly cwd: string;
  readonly io: CommandIO;
  readonly signal: AbortSignal;
  readonly dependencies: CommandDependencies;
  readonly telemetry: CommandTelemetry | undefined;
  startTelemetry(options: Parameters<typeof startTelemetry>[0]): Promise<void>;
}
