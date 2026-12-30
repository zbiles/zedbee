export { startTelemetry } from "./domain/client.js";
export type { TelemetryCommandContext } from "./domain/command-context.js";
export type {
  CommandTelemetry,
  TelemetrySummary,
} from "./domain/command-run.js";
export {
  TELEMETRY_CHECK_IDS,
  TELEMETRY_COMMANDS,
  type TelemetryCommand,
  type TelemetryEvent,
} from "./contract/schema.js";
export { TelemetryStore } from "./data/state.js";
