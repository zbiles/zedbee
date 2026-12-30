import type { TelemetryCommandContext } from "../../telemetry/command-context.js";
import type { ProfileId } from "../../core/configuration/profile-ids.js";
import type { TelemetrySummary } from "../../telemetry/command-run.js";
import { Option } from "commander";
import type { CheckId } from "../../core/catalog/check-ids.js";
import type { InitHookChoice } from "../../hooks/types.js";
import { parseCheckSelection } from "../../setup/check-selection.js";
import type {
  InitFormattingChoice,
  InitFormattingScope,
  InitOsvUnavailable,
  InitWorkflowChoice,
} from "../../setup/types.js";
import { defined } from "../../shared/defined.js";
import { defineCommand } from "../../shared/command/command-definition.js";
import {
  animationsFlag,
  colorFlag,
  formatFlag,
  trustFlag,
  yesFlag,
  type AnimationOptions,
  type ColorOptions,
  type FormatOptions,
  type TrustOptions,
} from "../../shared/command/flags.js";

interface InitOptions
  extends
    FormatOptions,
    ColorOptions,
    AnimationOptions,
    TrustOptions<"prettier" | "eslint" | "eslint-messages"> {
  readonly profile?: ProfileId;
  readonly checks?: readonly CheckId[];
  readonly hook: InitHookChoice;
  readonly workflow?: InitWorkflowChoice;
  readonly formatting?: InitFormattingChoice;
  readonly formattingScope?: InitFormattingScope;
  readonly lint?: "managed" | "project";
  readonly messages?: "contextual" | "source-free";
  readonly osvUnavailable?: InitOsvUnavailable;
  readonly yes: boolean;
}

const POLICY_OPTIONS = [
  new Option("--profile <profile>", "initial check profile").choices([
    "fast",
    "recommended",
    "thorough",
  ]),
  new Option("--checks <ids>", "comma-separated check IDs to enable").argParser(
    parseCheckSelection,
  ),
  new Option(
    "--osv-unavailable <policy>",
    "commit policy when the online OSV service is unavailable",
  ).choices(["block", "warn"]),
  new Option(
    "--messages <policy>",
    "managed messages with local names, or source-free, which also omits source excerpts",
  ).choices(["contextual", "source-free"]),
];

const INTEGRATION_OPTIONS = [
  new Option("--hook <hook>", "pre-commit integration")
    .choices([
      "auto",
      "tracked",
      "husky",
      "lefthook",
      "simple-git-hooks",
      "raw",
      "none",
    ])
    .default("auto"),
  new Option(
    "--workflow <workflow>",
    "offer GitHub pull-request checks or leave workflows unchanged",
  ).choices(["github", "none"]),
  new Option(
    "--formatting <choice>",
    "copy detected settings, use the project's Prettier, keep Zedbee defaults, or disable formatting",
  ).choices(["copy", "project", "managed", "off"]),
  new Option(
    "--formatting-scope <scope>",
    "format detected project folders or the whole repository",
  ).choices(["projects", "repository"]),
  new Option(
    "--lint <engine>",
    "use built-in lint rules or experimental project ESLint",
  ).choices(["managed", "project"]),
];

export const initCommand = (
  executeInitCommand?: typeof import("./command.js").executeInitCommand,
) =>
  defineCommand<InitOptions, TelemetryCommandContext>({
    name: "init",
    description:
      "preview and safely initialize Zedbee policy, hooks, and GitHub workflow",
    options: [
      ...POLICY_OPTIONS,
      ...INTEGRATION_OPTIONS,
      trustFlag(
        ["prettier", "eslint", "eslint-messages"],
        "allow running the project's own tools: prettier (this run only), eslint, eslint-messages",
      ),
      yesFlag("apply the exact proposal without an interactive prompt"),
      formatFlag(),
      colorFlag(),
      animationsFlag(),
    ],
    updateNotice: true,
    async run({ trust, format, lint, messages, ...options }, context) {
      const startedAt = performance.now();
      const execute =
        executeInitCommand ?? (await import("./command.js")).executeInitCommand;
      let telemetryStarted: Promise<void> | undefined;
      const exitCode = await execute(
        defined({
          ...options,
          cwd: context.cwd,
          format: format === "json" ? ("json" as const) : ("text" as const),
          eslintEngine: lint,
          diagnosticMessages: messages,
          trustProjectPrettier: trust?.includes("prettier") === true,
          trustProjectEslint: trust?.includes("eslint"),
          allowProjectEslintMessages: trust?.includes("eslint-messages"),
          signal: context.signal,
          telemetrySummary: (value: TelemetrySummary) => {
            // Setup must save the user's choice before telemetry creates state
            // or queues any event. Cancelled/previewed setup collects nothing.
            if (value.outcome !== "completed") return;
            telemetryStarted = context
              .startTelemetry({
                command: "init",
                env: context.io.env,
                startedAt,
              })
              .then(() => context.telemetry?.summary(value));
          },
        }),
        context.io,
      );
      await telemetryStarted;
      return exitCode;
    },
  });
