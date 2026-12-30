import {
  defineCommand,
  type CommandGroup,
} from "../../../shared/command/command-definition.js";
import {
  formatFlag,
  type FormatOptions,
} from "../../../shared/command/flags.js";

function telemetryCommand(
  name: "status" | "enable" | "disable",
  description: string,
) {
  return defineCommand<FormatOptions>({
    name,
    description,
    options: [formatFlag()],
    updateNotice: false,
    run: async ({ format }, { io }) =>
      (await import("./command.js")).executeTelemetryCommand(
        name,
        io.env,
        io,
        format,
      ),
  });
}

export const telemetryCommands: CommandGroup = {
  name: "telemetry",
  description: "inspect or change optional usage telemetry",
  commands: [
    telemetryCommand("status", "show whether telemetry is on, and why"),
    telemetryCommand("enable", "save a preference to send usage telemetry"),
    telemetryCommand("disable", "turn telemetry off and clear queued events"),
  ],
};
