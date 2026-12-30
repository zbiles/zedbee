import type { CommandContext } from "../../../shared/command/command-context.js";
import type { startTelemetry } from "./client.js";
import type { CommandTelemetry } from "./command-run.js";

/** What an invocation gives a command that reports usage. */
export interface TelemetryCommandContext extends CommandContext {
  readonly telemetry: CommandTelemetry | undefined;
  startTelemetry(options: Parameters<typeof startTelemetry>[0]): Promise<void>;
}
