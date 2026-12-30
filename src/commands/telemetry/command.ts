import { jsonDocument } from "../../shared/json-document.js";
import type { OutputFormat } from "../../shared/command/flags.js";
import { TelemetryStore } from "../../telemetry/state.js";
import { TelemetryDetailsStore } from "../../telemetry/details-store.js";
import { telemetryContext } from "../../telemetry/policy.js";
import { UserDirectories } from "../../shared/settings/directories.js";
import {
  Environment,
  type EnvironmentVariables,
} from "../../shared/settings/environment.js";
import type { CommandOutput } from "../../shared/command/command-io.js";

export function executeTelemetryCommand(
  operation: "status" | "enable" | "disable",
  env: EnvironmentVariables,
  io: CommandOutput,
  format: OutputFormat = "text",
): 0 | 2 {
  const environment = new Environment(env);
  try {
    const store = new TelemetryStore(
      new UserDirectories(environment).telemetry,
    );
    if (operation !== "status") store.setEnabled(operation === "enable");
    if (operation === "disable")
      new TelemetryDetailsStore(store.directory).clear();
    const state = store.read();
    const reason = environment.telemetryDisabled
      ? "environment_override"
      : state?.enabled === false
        ? "saved_opt_out"
        : "enabled_by_default_or_preference";
    const result = {
      enabled: !environment.telemetryDisabled && state?.enabled !== false,
      reason,
      ...telemetryContext(environment),
      installationId: state?.installation_id ?? null,
    };
    io.writeStdout(
      format === "json"
        ? jsonDocument("telemetry", 0, result)
        : `Usage telemetry: ${result.enabled ? "enabled" : "disabled"} (${reason}).\n${result.installationId ? `Local telemetry ID: ${result.installationId}\n` : ""}Disable in any environment: ZEDBEE_TELEMETRY_DISABLED=1\nDisabling clears queued local events; it does not delete data already received.\n`,
    );
    return 0;
  } catch {
    io.writeStderr(
      "Zedbee could not safely read or update telemetry preferences. Collection is skipped for unreadable preferences. Set ZEDBEE_TELEMETRY_DISABLED=1 to disable it; retry if another command is updating settings.\n",
    );
    return 2;
  }
}
