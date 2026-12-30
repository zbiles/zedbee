import { defined } from "../../../shared/defined.js";
import { defineCommand } from "../../../shared/command/command-definition.js";
import {
  colorFlag,
  configFlag,
  formatFlag,
  type ColorOptions,
  type ConfigOptions,
  type FormatOptions,
} from "../../../shared/command/flags.js";

export const checksCommand = defineCommand<
  FormatOptions & ConfigOptions & ColorOptions
>({
  name: "checks",
  description: "describe configured checks and where they apply",
  options: [formatFlag(), configFlag(), colorFlag()],
  updateNotice: true,
  async run({ format, config, color }, { cwd, io }) {
    const { executeChecksCommand } = await import("./command.js");
    const { exitCode } = await executeChecksCommand(
      defined({ cwd, format, color, configPath: config }),
      io,
    );
    return exitCode;
  },
});
