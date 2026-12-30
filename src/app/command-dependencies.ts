import type { executeAgentCommand } from "../commands/agent/command.js";
import type { executeFixCommand } from "../features/fix/index.js";
import type { executeInitCommand } from "../features/init/index.js";
import type { executeScanCommand } from "../features/scan/index.js";
import type { startTelemetry } from "../features/telemetry/index.js";

/** Implementations a caller may replace; each default loads on first use. */
export interface CommandDependencies {
  readonly startTelemetry?: typeof startTelemetry;
  readonly executeInitCommand?: typeof executeInitCommand;
  readonly executeScanCommand?: typeof executeScanCommand;
  readonly executeFixCommand?: typeof executeFixCommand;
  readonly executeAgentCommand?: typeof executeAgentCommand;
}
