#!/usr/bin/env node
import { isGitObjectId } from "./git/base-ref.js";
import { Argument, Command, CommanderError, Option } from "commander";
import type { startTelemetry, CommandTelemetry } from "./telemetry/client.js";
import type { TelemetryCommand, TelemetryEvent } from "./telemetry/schema.js";
import { ZEDBEE_VERSION } from "./core/package-version.js";
import { terminalColorEnabled } from "./core/terminal-style.js";
import type { UpdateNotice } from "./updates/metadata.js";
import type { executeAgentCommand } from "./commands/agent.js";
import type { executeFixCommand } from "./commands/fix.js";
import { parseCheckSelection } from "./init/check-selection.js";
import type { executeInitCommand } from "./commands/init.js";
import type { CheckId, ProfileId } from "./config/schema.js";
import {
  FIXABLE_CHECK_IDS,
  type FixableCheckId,
} from "./checks/fix-candidate.js";
import type {
  InitFormattingChoice,
  InitFormattingScope,
  InitOsvUnavailable,
} from "./init/types.js";
import type { InitHookChoice } from "./hooks/types.js";
import type { RequestedOutputFormat } from "./scan/reporting-options.js";
import type { executeScanCommand } from "./commands/scan.js";
import {
  normalizeTerminalWidth,
  selectOutputFormat,
  signalExitCode,
} from "./reporting/scan-output.js";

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

interface CommanderChecksOptions {
  format: "auto" | "text" | "json";
  config?: string;
  color: boolean;
}

interface CommanderDoctorOptions {
  format: "auto" | "text" | "json";
  config?: string;
  color: boolean;
  trustProjectPrettier: boolean;
}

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

interface CommanderFixOptions {
  service: boolean;
  diagnostics?: boolean;
  format: "auto" | "text" | "json";
  config?: string;
  yes: boolean;
  color: boolean;
  animations: boolean;
  trustProjectPrettier: boolean;
}

import { scanTimeoutOverrides } from "./cli-options.js";

function commandOutputIO() {
  return {
    writeStdout: (value: string): void => void process.stdout.write(value),
    writeStderr: (value: string): void => void process.stderr.write(value),
  };
}

function commandTerminalIO() {
  return {
    stdinIsTTY: process.stdin.isTTY === true,
    stdoutIsTTY: process.stdout.isTTY === true,
    width: normalizeTerminalWidth(process.stdout.columns),
    env: process.env,
    ...commandOutputIO(),
  };
}

export interface CliDependencies {
  readonly startTelemetry?: typeof startTelemetry;
  readonly executeInitCommand?: typeof executeInitCommand;
  readonly executeScanCommand?: typeof executeScanCommand;
  readonly executeFixCommand?: typeof executeFixCommand;
  readonly executeAgentCommand?: typeof executeAgentCommand;
}

export async function runCli(
  argv: readonly string[] = process.argv,
  dependencies: CliDependencies = {},
): Promise<number> {
  const program = new Command()
    .name("zedbee")
    .version(ZEDBEE_VERSION)
    .description("Diff-aware pre-commit scanning for JavaScript and TypeScript")
    .showHelpAfterError()
    .exitOverride();
  let exitCode = 0;
  let telemetry: CommandTelemetry | undefined;
  let initStartedAt: number | undefined;
  let executionCompleted = false;
  let skipAutomaticPull = false;
  let updateNotice: UpdateNotice | undefined;
  let updateColor = false;
  let updateIndented = false;
  program.hook("preAction", async (_program, action) => {
    const options = action.opts();
    // Git provides GITHEAD_<oid> inside the automatic merge hook. A later
    // commit of a user's conflict resolution uses MERGE_HEAD instead.
    if (
      action.name() === "scan" &&
      options.hookInvocation === true &&
      options.base === undefined &&
      options.format !== "json" &&
      options.format !== "sarif" &&
      /^pull(?: |$)/u.test(process.env.GIT_REFLOG_ACTION ?? "") &&
      Object.keys(process.env).some(
        (key) =>
          key.startsWith("GITHEAD_") &&
          isGitObjectId(key.slice("GITHEAD_".length)),
      )
    ) {
      skipAutomaticPull = true;
      return;
    }
    if (action.parent === program && action.name() === "init")
      initStartedAt = performance.now();
    if (
      action.parent === program &&
      action.name() !== "init" &&
      // The telemetry contract has no working-tree mode; collect nothing
      // rather than record these scans as staged.
      options.workingTree !== true &&
      (await import("./telemetry/schema.js")).TELEMETRY_COMMANDS.includes(
        action.name() as TelemetryCommand,
      )
    ) {
      telemetry = (
        dependencies.startTelemetry ??
        (await import("./telemetry/client.js")).startTelemetry
      )({
        command: action.name() as TelemetryCommand,
        env: process.env,
        scanMode: options.base === undefined ? "staged" : "base",
        outputFormat: options.format as TelemetryEvent["output_format"],
        hookInvocation: options.hookInvocation === true,
      });
    }
    if (action.parent?.name() === "telemetry" || action.name() === "agent")
      return;
    updateIndented =
      action.name() === "scan" &&
      selectOutputFormat(
        options.format as RequestedOutputFormat,
        process.stdin.isTTY === true,
        process.stdout.isTTY === true,
        normalizeTerminalWidth(process.stdout.columns),
        process.env,
      ) === "ink";
    const { getUpdateNotice } = await import("./updates/notification.js");
    updateNotice = getUpdateNotice({
      env: process.env,
      isTTY: process.stdout.isTTY === true,
      format: String(options.format ?? "auto"),
      currentVersion: ZEDBEE_VERSION,
      nodeVersion: process.versions.node,
    });
    updateColor = terminalColorEnabled(
      options.color !== false,
      process.stdout.isTTY === true,
      process.env,
    );
  });
  let interrupted: "SIGINT" | "SIGTERM" | undefined;
  const controller = new AbortController();
  const interrupt = (signal: "SIGINT" | "SIGTERM"): void => {
    interrupted = signal;
    controller.abort();
  };
  const onSigint = (): void => interrupt("SIGINT");
  const onSigterm = (): void => interrupt("SIGTERM");
  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);

  const telemetryCommand = program
    .command("telemetry")
    .description("inspect or change optional usage telemetry");
  for (const operation of ["status", "enable", "disable"] as const) {
    telemetryCommand
      .command(operation)
      .addOption(
        new Option("--format <format>", "output format")
          .choices(["text", "json"])
          .default("text"),
      )
      .action(async (options: { format: "text" | "json" }) => {
        exitCode = (
          await import("./commands/telemetry.js")
        ).executeTelemetryCommand(
          operation,
          process.env,
          commandOutputIO(),
          options.format,
        );
      });
  }

  program
    .command("agent")
    .description(
      "print or install the agent scan, repair, and verification workflow",
    )
    .addOption(
      new Option(
        "--install <agent>",
        "preview a repository skill installation",
      ).choices(["codex", "claude"]),
    )
    .option(
      "--yes",
      "install the skill without overwriting an existing file",
      false,
    )
    .action(async (options: { install?: "codex" | "claude"; yes: boolean }) => {
      exitCode = await (
        dependencies.executeAgentCommand ??
        (await import("./commands/agent.js")).executeAgentCommand
      )({ cwd: process.cwd(), ...options }, commandOutputIO());
    });

  const service = program
    .command("service")
    .description("inspect or stop the local analyzer service");
  for (const operation of ["status", "stop"] as const) {
    service
      .command(operation)
      .description(
        operation === "status"
          ? "show service state without starting it"
          : "stop the service after active sessions release",
      )
      .addOption(
        new Option("--format <format>", "output format")
          .choices(["text", "json"])
          .default("text"),
      )
      .action(async (options: { format: "text" | "json" }) => {
        exitCode = await (
          await import("./commands/service.js")
        ).executeServiceCommand(operation, options.format, commandOutputIO());
      });
  }

  program
    .command("init")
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
    )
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
    )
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
    .option("--no-animations", "disable animations")
    .action(async (options: CommanderInitOptions) => {
      const beginTelemetry =
        dependencies.startTelemetry ??
        (await import("./telemetry/client.js")).startTelemetry;
      exitCode = await (
        dependencies.executeInitCommand ??
        (await import("./commands/init.js")).executeInitCommand
      )(
        {
          cwd: process.cwd(),
          telemetrySummary: (value) => {
            // Setup must save the user's choice before telemetry creates state
            // or queues any event. Cancelled/previewed setup collects nothing.
            if (value.outcome !== "completed") return;
            telemetry = beginTelemetry({
              command: "init",
              env: process.env,
              ...(initStartedAt === undefined
                ? {}
                : { startedAt: initStartedAt }),
            });
            telemetry.summary(value);
          },
          ...(options.profile === undefined
            ? {}
            : { profile: options.profile }),
          ...(options.diagnosticMessages === undefined
            ? {}
            : { diagnosticMessages: options.diagnosticMessages }),
          ...(options.workflow === undefined
            ? {}
            : { workflow: options.workflow }),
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
          signal: controller.signal,
        },
        commandTerminalIO(),
      );
    });

  program
    .command("hooks")
    .description("manage tracked hook activation")
    .command("install")
    .description("activate the reviewed tracked hooks using bundled tooling")
    .action(async () => {
      try {
        exitCode = await (
          await import("./init/tracked-hooks.js")
        ).activateTrackedHooks(process.cwd(), (value) => {
          process.stderr.write(value);
        });
      } catch {
        process.stderr.write(
          "Zedbee could not activate tracked hooks safely.\n",
        );
        exitCode = 2;
      }
    });

  program
    .command("scan")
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
    )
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
    )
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
    .option("--no-animations", "disable animations")
    .action(async (options: CommanderScanOptions) => {
      if (skipAutomaticPull) {
        process.stderr.write("Swarm skipped the automatic pull merge.\n");
        return;
      }
      exitCode = await (
        dependencies.executeScanCommand ??
        (await import("./commands/scan.js")).executeScanCommand
      )(
        {
          cwd: process.cwd(),
          ...(options.hookInvocation === true ? { hookInvocation: true } : {}),
          telemetrySummary: (value) => telemetry?.summary(value),
          ...(telemetry?.scanReport === undefined
            ? {}
            : { telemetryObserver: telemetry }),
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
          ...(options.config === undefined
            ? {}
            : { configPath: options.config }),
          ...(options.includeSource === true
            ? { sourceExcerpts: "include" as const }
            : options.source === false
              ? { sourceExcerpts: "exclude" as const }
              : {}),
          ...scanTimeoutOverrides(argv, options.timeout),
          ...(options.diagnostics === true ? { diagnostics: true } : {}),
          ...(options.trustProjectPrettier === true
            ? { projectPrettierTrust: true }
            : {}),
          signal: controller.signal,
        },
        commandTerminalIO(),
      );
    });

  program
    .command("fix")
    .description("preview and apply managed fixes to working files")
    .addArgument(
      new Argument("[check]", "managed fix check selector").choices([
        ...FIXABLE_CHECK_IDS,
      ]),
    )
    .addOption(
      new Option("--format <format>", "output format")
        .choices(["auto", "text", "json"])
        .default("auto"),
    )
    .option("--config <path>", "path to a JSONC Zedbee configuration")
    .option("--yes", "apply the exact plan without confirmation", false)
    .option("--no-service", "use a command-owned local analyzer executor")
    .option(
      "--diagnostics",
      "write safe analyzer and runtime diagnostics to stderr",
    )
    .option(
      "--trust-project-prettier",
      "allow project Prettier execution for this fix invocation only",
      false,
    )
    .option("--no-color", "disable color")
    .option("--no-animations", "disable animations")
    .action(
      async (
        check: FixableCheckId | undefined,
        options: CommanderFixOptions,
      ) => {
        exitCode = await (
          dependencies.executeFixCommand ??
          (await import("./commands/fix.js")).executeFixCommand
        )(
          {
            cwd: process.cwd(),
            telemetrySummary: (value) => telemetry?.summary(value),
            service: options.service,
            ...(check === undefined ? {} : { check }),
            yes: options.yes,
            ...(options.diagnostics === true ? { diagnostics: true } : {}),
            ...(options.trustProjectPrettier === true
              ? { projectPrettierTrust: true }
              : {}),
            format: options.format,
            color: options.color,
            animations: options.animations,
            ...(options.config === undefined
              ? {}
              : { configPath: options.config }),
            signal: controller.signal,
          },
          commandTerminalIO(),
        );
      },
    );

  program
    .command("python")
    .description("manage optional Python checks for this project")
    .command("install")
    .description(
      "enable Python checks for the current project; later scans work offline",
    )
    .action(async () => {
      try {
        await (
          await import("./checks/python/installation.js")
        ).installPythonRuntime(process.cwd());
        process.stdout.write(
          "Python checks are enabled for this project. Later scans work offline.\n",
        );
      } catch (error) {
        process.stderr.write(
          `Could not install Python checks: ${error instanceof Error ? error.message : String(error)}\n`,
        );
        exitCode = 1;
      }
    });

  program
    .command("checks")
    .description("describe configured checks and their applicability")
    .addOption(
      new Option("--format <format>", "output format")
        .choices(["auto", "text", "json"])
        .default("auto"),
    )
    .option("--config <path>", "path to a JSONC Zedbee configuration")
    .option("--no-color", "disable color")
    .action(async (options: CommanderChecksOptions) => {
      const result = await (
        await import("./commands/checks.js")
      ).executeChecksCommand(
        {
          cwd: process.cwd(),
          format: options.format,
          color: options.color,
          ...(options.config === undefined
            ? {}
            : { configPath: options.config }),
        },
        commandTerminalIO(),
      );
      exitCode = result.exitCode;
    });

  program
    .command("doctor")
    .description("diagnose Zedbee setup without running a scan")
    .addOption(
      new Option("--format <format>", "output format")
        .choices(["auto", "text", "json"])
        .default("auto"),
    )
    .option("--config <path>", "path to a JSONC Zedbee configuration")
    .option(
      "--trust-project-prettier",
      "allow the project Prettier probe to run the project's formatter for this invocation",
      false,
    )
    .option("--no-color", "disable color")
    .action(async (options: CommanderDoctorOptions) => {
      const result = await (
        await import("./commands/doctor.js")
      ).executeDoctorCommand(
        {
          cwd: process.cwd(),
          format: options.format,
          color: options.color,
          environment: process.env,
          ...(options.config === undefined
            ? {}
            : { configPath: options.config }),
          ...(options.trustProjectPrettier === true
            ? { projectPrettierTrust: true }
            : {}),
          signal: controller.signal,
        },
        commandTerminalIO(),
      );
      exitCode = result.exitCode;
    });

  try {
    await program.parseAsync([...argv]);
    executionCompleted = true;
    if (interrupted === undefined && updateNotice !== undefined) {
      try {
        process.stdout.write(
          await (
            await import("./updates/notification.js")
          ).renderUpdateNotice(updateNotice, {
            cwd: process.cwd(),
            color: updateColor,
            indent: updateIndented,
          }),
        );
      } catch {
        /* A notice cannot change a command's result. */
      }
    }
  } finally {
    try {
      telemetry?.finish(
        interrupted === undefined
          ? executionCompleted
            ? exitCode
            : 2
          : signalExitCode(interrupted),
      );
      await telemetry?.flush(interrupted !== undefined, controller.signal);
    } catch {
      /* Optional collection never replaces the command result. */
    }
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
  }
  return interrupted === undefined ? exitCode : signalExitCode(interrupted);
}

export async function main(
  argv: readonly string[] = process.argv,
): Promise<number> {
  try {
    return await runCli(argv);
  } catch (error) {
    if (error instanceof CommanderError) return error.exitCode;
    throw error;
  }
}
