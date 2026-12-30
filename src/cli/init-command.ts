import { Environment } from "../settings/environment.js";
import { Option, type Command } from "commander";
import type { startTelemetry } from "../telemetry/client.js";
import { parseCheckSelection } from "../setup/check-selection.js";
import type { executeInitCommand } from "../commands/init/command.js";
import type { CheckId, ProfileId } from "../configuration/schema.js";
import type {
  InitFormattingChoice,
  InitFormattingScope,
  InitOsvUnavailable,
} from "../setup/types.js";
import type { InitHookChoice } from "../hooks/types.js";
import { commandTerminalIO, type CliContext } from "./context.js";

interface CommanderInitOptions {
  diagnosticMessages?: "contextual" | "source-free";
  eslintEngine?: "managed" | "project";
  trustProjectEslint?: boolean;
  allowProjectEslintMessages?: boolean;
  profile?: ProfileId;
  hook: InitHookChoice;
  checks?: readonly CheckId[];
  osvUnavailable?: InitOsvUnavailable;
  formatting?: InitFormattingChoice;
  formattingScope?: InitFormattingScope;
  workflow?: "github" | "none";
  trustProjectPrettier: boolean;
  yes: boolean;
  format: "text" | "json";
  color: boolean;
  animations: boolean;
}

function addInitLintOptions(command: Command): void {
  command
    .addOption(
      new Option(
        "--diagnostic-messages <policy>",
        "managed local message detail; source-free also omits source excerpts",
      ).choices(["contextual", "source-free"]),
    )
    .addOption(
      new Option(
        "--eslint-engine <engine>",
        "use built-in lint rules or experimental project ESLint",
      ).choices(["managed", "project"]),
    )
    .option(
      "--trust-project-eslint",
      "explicitly trust the project ESLint configuration and plugins",
    )
    .option(
      "--allow-project-eslint-messages",
      "separately permit source-bearing project ESLint messages in local reports",
    );
}

function addInitPolicyOptions(command: Command): void {
  command
    .description(
      "preview and safely initialize Zedbee policy, hooks, and GitHub workflow",
    )
    .addOption(
      new Option(
        "--workflow <workflow>",
        "offer GitHub pull-request checks or leave workflows unchanged",
      ).choices(["github", "none"]),
    )
    .addOption(
      new Option("--profile <profile>", "initial check profile").choices([
        "fast",
        "recommended",
        "thorough",
      ]),
    )
    .addOption(
      new Option(
        "--checks <ids>",
        "comma-separated enabled check IDs (non-interactive check toggles)",
      ).argParser(parseCheckSelection),
    )
    .addOption(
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
    )
    .addOption(
      new Option(
        "--osv-unavailable <policy>",
        "commit policy when the online OSV service is unavailable",
      ).choices(["block", "warn"]),
    );
}

function addInitFormattingOptions(command: Command): void {
  command
    .addOption(
      new Option(
        "--formatting <choice>",
        "formatting engine: copy detected settings, use the project's Prettier, keep Zedbee defaults, or disable formatting",
      ).choices(["copy", "project", "managed", "off"]),
    )
    .addOption(
      new Option(
        "--formatting-scope <scope>",
        "format detected project folders or the whole repository",
      ).choices(["projects", "repository"]),
    )
    .option(
      "--trust-project-prettier",
      "allow this invocation to run the project's installed Prettier (never persisted by itself)",
      false,
    )
    .addOption(
      new Option("--format <format>", "output format")
        .choices(["text", "json"])
        .default("text"),
    )
    .option(
      "--yes",
      "apply the exact proposal without an interactive prompt",
      false,
    )
    .option("--no-color", "disable color")
    .option("--no-animations", "disable animations");
}

function initCommandOptions(
  options: CommanderInitOptions,
  context: CliContext,
  beginTelemetry: typeof startTelemetry,
): Parameters<typeof executeInitCommand>[0] {
  return {
    cwd: process.cwd(),
    telemetrySummary: (value) => {
      // Setup must save the user's choice before telemetry creates state
      // or queues any event. Cancelled/previewed setup collects nothing.
      if (value.outcome !== "completed") return;
      context.telemetry = beginTelemetry({
        command: "init",
        env: Environment.current.variables,
        ...(context.initStartedAt === undefined
          ? {}
          : { startedAt: context.initStartedAt }),
      });
      context.telemetry.summary(value);
    },
    ...(options.profile === undefined ? {} : { profile: options.profile }),
    ...(options.diagnosticMessages === undefined
      ? {}
      : { diagnosticMessages: options.diagnosticMessages }),
    ...(options.workflow === undefined ? {} : { workflow: options.workflow }),
    hook: options.hook,
    ...(options.checks === undefined ? {} : { checks: options.checks }),
    ...(options.osvUnavailable === undefined
      ? {}
      : { osvUnavailable: options.osvUnavailable }),
    ...(options.formatting === undefined
      ? {}
      : { formatting: options.formatting }),
    ...(options.formattingScope === undefined
      ? {}
      : { formattingScope: options.formattingScope }),
    ...(options.eslintEngine === undefined
      ? {}
      : { eslintEngine: options.eslintEngine }),
    ...(options.trustProjectEslint === undefined
      ? {}
      : { trustProjectEslint: options.trustProjectEslint }),
    ...(options.allowProjectEslintMessages === undefined
      ? {}
      : {
          allowProjectEslintMessages: options.allowProjectEslintMessages,
        }),
    trustProjectPrettier: options.trustProjectPrettier,
    yes: options.yes,
    format: options.format,
    color: options.color,
    animations: options.animations,
    signal: context.controller.signal,
  };
}

export function registerInitCommand(
  program: Command,
  context: CliContext,
): void {
  const command = program.command("init");
  addInitLintOptions(command);
  addInitPolicyOptions(command);
  addInitFormattingOptions(command);
  command.action(async (options: CommanderInitOptions) => {
    const beginTelemetry =
      context.dependencies.startTelemetry ??
      (await import("../telemetry/client.js")).startTelemetry;
    context.exitCode = await (
      context.dependencies.executeInitCommand ??
      (await import("../commands/init/command.js")).executeInitCommand
    )(
      initCommandOptions(options, context, beginTelemetry),
      commandTerminalIO(),
    );
  });
}
