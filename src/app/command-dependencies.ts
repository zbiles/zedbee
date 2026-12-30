import type { executeAgentCommand } from "../commands/agent/command.js";
import type { executeFixCommand } from "../commands/fix/command.js";
import type { executeInitCommand } from "../commands/init/command.js";
import type { executeScanCommand } from "../commands/scan/command.js";
import type { startTelemetry } from "../features/telemetry/index.js";

/** Implementations a caller may replace; each default loads on first use. */
export interface CommandDependencies {
  readonly startTelemetry?: typeof startTelemetry;
  readonly executeInitCommand?: typeof executeInitCommand;
  readonly executeScanCommand?: typeof executeScanCommand;
  readonly executeFixCommand?: typeof executeFixCommand;
  readonly executeAgentCommand?: typeof executeAgentCommand;
}
