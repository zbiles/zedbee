import { Option, type Command } from "commander";
import type { RequestedOutputFormat } from "../scan/reporting-options.js";
import type { executeScanCommand } from "../commands/scan/command.js";
import { scanTimeoutOverrides } from "./options.js";
import { commandTerminalIO, type CliContext } from "./context.js";

interface CommanderScanOptions {
  cache: boolean;
  diagnosticMessages?: "contextual" | "source-free";
  merge?: boolean;
  workingTree?: boolean;
  hookInvocation?: boolean;
  service: boolean;
  diagnostics?: boolean;
  format: RequestedOutputFormat;
  base?: string;
  config?: string;
  includeSource?: boolean;
  source: boolean;
  color: boolean;
  animations: boolean;
  timeout?: string | false;
  trustProjectPrettier: boolean;
}

function addScanTargetOptions(command: Command): void {
  command
    .description("scan staged changes, the working tree, or a committed target")
    .addOption(
      new Option(
        "--hook-invocation",
        "mark a generated Git hook invocation",
      ).hideHelp(),
    )
    .addOption(
      new Option(
        "--merge",
        "compare the staged merge against every parent",
      ).conflicts("base"),
    )
    .addOption(
      new Option(
        "--working-tree",
        "scan all current edits, including unstaged and untracked files, without staging them",
      ).conflicts(["base", "merge", "hookInvocation"]),
    )
    .option(
      "--base <ref>",
      "scan committed HEAD changes since the unique merge base with this ref",
    );
}

function addScanReportOptions(command: Command): void {
  command
    .addOption(
      new Option("--format <format>", "output format")
        .choices(["auto", "ink", "text", "json", "sarif"])
        .default("auto"),
    )
    .addOption(
      new Option(
        "--include-source",
        "include exact selected-target source excerpts",
      ).conflicts("source"),
    )
    .addOption(
      new Option(
        "--no-source",
        "omit exact selected-target source excerpts",
      ).conflicts("includeSource"),
    )
    .addOption(
      new Option(
        "--diagnostic-messages <policy>",
        "managed diagnostic detail: local contextual names or source-free explanations",
      ).choices(["contextual", "source-free"]),
    );
}

function addScanExecutionOptions(command: Command): void {
  command
    .option("--config <path>", "path to a JSONC Zedbee configuration")
    .option("--timeout <duration>", "set the Git hard timeout for this scan")
    .option(
      "--no-cache",
      "run analysis without observation-cache reads or writes",
    )
    .option("--no-service", "use a command-owned local analyzer executor")
    .option(
      "--diagnostics",
      "write safe analyzer and runtime diagnostics to stderr",
    )
    .addOption(
      new Option("--no-timeout", "disable configured Git hard timeouts"),
    )
    .option(
      "--trust-project-prettier",
      "allow this scan to run the project's installed Prettier (invocation-only)",
      false,
    )
    .option("--no-color", "disable color")
    .option("--no-animations", "disable animations");
}

function scanCommandOptions(
  options: CommanderScanOptions,
  context: CliContext,
): Parameters<typeof executeScanCommand>[0] {
  return {
    cwd: process.cwd(),
    ...(options.hookInvocation === true ? { hookInvocation: true } : {}),
    telemetrySummary: (value) => context.telemetry?.summary(value),
    ...(context.telemetry?.scanReport === undefined
      ? {}
      : { telemetryObserver: context.telemetry }),
    format: options.format,
    ...(options.diagnosticMessages === undefined
      ? {}
      : { diagnosticMessages: options.diagnosticMessages }),
    service: options.service,
    ...(options.cache === false ? { cache: false as const } : {}),
    color: options.color,
    animations: options.animations,
    ...(options.merge === true ? { merge: true } : {}),
    ...(options.workingTree === true ? { workingTree: true } : {}),
    ...(options.base === undefined ? {} : { baseRef: options.base }),
    ...(options.config === undefined ? {} : { configPath: options.config }),
    ...(options.includeSource === true
      ? { sourceExcerpts: "include" as const }
      : options.source === false
        ? { sourceExcerpts: "exclude" as const }
        : {}),
    ...scanTimeoutOverrides(context.argv, options.timeout),
    ...(options.diagnostics === true ? { diagnostics: true } : {}),
    ...(options.trustProjectPrettier === true
      ? { projectPrettierTrust: true }
      : {}),
    signal: context.controller.signal,
  };
}

export function registerScanCommand(
  program: Command,
  context: CliContext,
): void {
  const command = program.command("scan");
  addScanTargetOptions(command);
  addScanReportOptions(command);
  addScanExecutionOptions(command);
  command.action(async (options: CommanderScanOptions) => {
    if (context.skipAutomaticPull) {
      process.stderr.write("Swarm skipped the automatic pull merge.\n");
      return;
    }
    context.exitCode = await (
      context.dependencies.executeScanCommand ??
      (await import("../commands/scan/command.js")).executeScanCommand
    )(scanCommandOptions(options, context), commandTerminalIO());
  });
}
