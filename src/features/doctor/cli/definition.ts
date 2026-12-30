import { defined } from "../../../shared/defined.js";
import { defineCommand } from "../../../shared/command/command-definition.js";
import {
  colorFlag,
  configFlag,
  formatFlag,
  trustFlag,
  type ColorOptions,
  type ConfigOptions,
  type FormatOptions,
  type TrustOptions,
} from "../../../shared/command/flags.js";

export const doctorCommand = defineCommand<
  FormatOptions & ConfigOptions & ColorOptions & TrustOptions<"prettier">
>({
  name: "doctor",
  description: "diagnose Zedbee setup without running a scan",
  options: [
    formatFlag(),
    configFlag(),
    trustFlag(
      ["prettier"],
      "for this run, allow a probe of the project's own formatter: prettier",
    ),
    colorFlag(),
  ],
  updateNotice: true,
  async run({ format, config, color, trust }, { cwd, io, signal }) {
    const { executeDoctorCommand } = await import("./command.js");
    const { exitCode } = await executeDoctorCommand(
      defined({
        cwd,
        format,
        color,
        environment: io.env,
        configPath: config,
        projectPrettierTrust: trust?.includes("prettier"),
        signal,
      }),
      io,
    );
    return exitCode;
  },
});
