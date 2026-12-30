import type { TelemetryCommandContext } from "../../telemetry/command-context.js";
import type { TelemetrySummary } from "../../telemetry/command-run.js";
import { Argument } from "commander";
import {
  FIXABLE_CHECK_IDS,
  type FixableCheckId,
} from "../../checks/results/fix-candidate.js";
import { defined } from "../../shared/defined.js";
import { defineCommand } from "../../shared/command/command-definition.js";
import {
  animationsFlag,
  colorFlag,
  configFlag,
  debugFlag,
  formatFlag,
  serviceFlag,
  trustFlag,
  yesFlag,
  type AnimationOptions,
  type ColorOptions,
  type ConfigOptions,
  type FormatOptions,
  type TrustOptions,
} from "../../shared/command/flags.js";

interface FixOptions
  extends
    FormatOptions,
    ConfigOptions,
    ColorOptions,
    AnimationOptions,
    TrustOptions<"prettier"> {
  readonly service: boolean;
  readonly debug?: boolean;
  readonly yes: boolean;
}

export const fixCommand = (
  executeFixCommand?: typeof import("./command.js").executeFixCommand,
) =>
  defineCommand<FixOptions, TelemetryCommandContext>({
    name: "fix",
    description: "preview and apply managed fixes to working files",
    argument: new Argument("[check]", "fix only this check").choices([
      ...FIXABLE_CHECK_IDS,
    ]),
    options: [
      formatFlag(),
      configFlag(),
      yesFlag("apply the exact plan without confirmation"),
      trustFlag(
        ["prettier"],
        "for this run, allow the project's own formatter: prettier",
      ),
      serviceFlag(),
      debugFlag(),
      colorFlag(),
      animationsFlag(),
    ],
    updateNotice: true,
    needsPackages: true,
    async run({ config, trust, debug, ...options }, context, check) {
      const execute =
        executeFixCommand ?? (await import("./command.js")).executeFixCommand;
      return execute(
        defined({
          ...options,
          cwd: context.cwd,
          check: check as FixableCheckId | undefined,
          configPath: config,
          projectPrettierTrust: trust?.includes("prettier"),
          debug,
          signal: context.signal,
          telemetrySummary: (value: TelemetrySummary) =>
            context.telemetry?.summary(value),
        }),
        context.io,
      );
    },
  });
