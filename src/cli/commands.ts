import { Environment } from "../settings/environment.js";
import { Argument, Option, type Command } from "commander";
import {
  FIXABLE_CHECK_IDS,
  type FixableCheckId,
} from "../checks/results/fix-candidate.js";
import {
  commandOutputIO,
  commandTerminalIO,
  type CliContext,
} from "./context.js";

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

export function registerTelemetryCommand(
  program: Command,
  context: CliContext,
): void {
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
        context.exitCode = (
          await import("../commands/telemetry/command.js")
        ).executeTelemetryCommand(
          operation,
          Environment.current.variables,
          commandOutputIO(),
          options.format,
        );
      });
  }
}

export function registerAgentCommand(
  program: Command,
  context: CliContext,
): void {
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
      context.exitCode = await (
        context.dependencies.executeAgentCommand ??
        (await import("../commands/agent/command.js")).executeAgentCommand
      )({ cwd: process.cwd(), ...options }, commandOutputIO());
    });
}

export function registerServiceCommand(
  program: Command,
  context: CliContext,
): void {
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
        context.exitCode = await (
          await import("../commands/service/command.js")
        ).executeServiceCommand(operation, options.format, commandOutputIO());
      });
  }
}

export function registerHooksCommand(
  program: Command,
  context: CliContext,
): void {
  program
    .command("hooks")
    .description("manage tracked hook activation")
    .command("install")
    .description("activate the reviewed tracked hooks using bundled tooling")
    .action(async () => {
      try {
        context.exitCode = await (
          await import("../setup/tracked-hooks.js")
        ).activateTrackedHooks(process.cwd(), (value) => {
          process.stderr.write(value);
        });
      } catch {
        process.stderr.write(
          "Zedbee could not activate tracked hooks safely.\n",
        );
        context.exitCode = 2;
      }
    });
}

export function registerFixCommand(
  program: Command,
  context: CliContext,
): void {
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
        context.exitCode = await (
          context.dependencies.executeFixCommand ??
          (await import("../commands/fix/command.js")).executeFixCommand
        )(
          {
            cwd: process.cwd(),
            telemetrySummary: (value) => context.telemetry?.summary(value),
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
            signal: context.controller.signal,
          },
          commandTerminalIO(),
        );
      },
    );
}

export function registerPythonCommand(
  program: Command,
  context: CliContext,
): void {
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
          await import("../checks/python/installation.js")
        ).installPythonRuntime(process.cwd());
        process.stdout.write(
          "Python checks are enabled for this project. Later scans work offline.\n",
        );
      } catch (error) {
        process.stderr.write(
          `Could not install Python checks: ${error instanceof Error ? error.message : String(error)}\n`,
        );
        context.exitCode = 1;
      }
    });
}

export function registerChecksCommand(
  program: Command,
  context: CliContext,
): void {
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
        await import("../commands/checks/command.js")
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
      context.exitCode = result.exitCode;
    });
}

export function registerDoctorCommand(
  program: Command,
  context: CliContext,
): void {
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
        await import("../commands/doctor/command.js")
      ).executeDoctorCommand(
        {
          cwd: process.cwd(),
          format: options.format,
          color: options.color,
          environment: Environment.current.variables,
          ...(options.config === undefined
            ? {}
            : { configPath: options.config }),
          ...(options.trustProjectPrettier === true
            ? { projectPrettierTrust: true }
            : {}),
          signal: context.controller.signal,
        },
        commandTerminalIO(),
      );
      context.exitCode = result.exitCode;
    });
}
