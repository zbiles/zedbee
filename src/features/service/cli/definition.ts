import {
  defineCommand,
  type CommandGroup,
} from "../../../shared/command/command-definition.js";
import {
  formatFlag,
  type FormatOptions,
} from "../../../shared/command/flags.js";

function serviceCommand(name: "status" | "stop", description: string) {
  return defineCommand<FormatOptions>({
    name,
    description,
    options: [formatFlag()],
    updateNotice: true,
    run: async ({ format }, { io }) =>
      (await import("./command.js")).executeServiceCommand(name, format, io),
  });
}

export const serviceCommands: CommandGroup = {
  name: "service",
  description: "inspect or stop this installation's analyzer service",
  commands: [
    serviceCommand("status", "show service state without starting it"),
    serviceCommand(
      "stop",
      "stop this installation's service, including any scan using it",
    ),
  ],
};
