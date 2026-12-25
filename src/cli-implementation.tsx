#!/usr/bin/env node
import { Command, CommanderError } from "commander";
import { ZEDBEE_VERSION } from "./core/package-version.js";
import { signalExitCode } from "./reporting/scan-output.js";
import {
  registerAgentCommand,
  registerChecksCommand,
  registerDoctorCommand,
  registerFixCommand,
  registerHooksCommand,
  registerPythonCommand,
  registerServiceCommand,
  registerTelemetryCommand,
} from "./cli-commands.js";
import {
  createCliContext,
  type CliContext,
  type CliDependencies,
} from "./cli-context.js";
import { registerInitCommand } from "./cli-init-command.js";
import {
  finishTelemetry,
  listenForInterrupts,
  registerPreActionHook,
  writeUpdateNotice,
} from "./cli-lifecycle.js";
import { registerScanCommand } from "./cli-scan-command.js";

export type { CliDependencies } from "./cli-context.js";

/** Registration order is the order `--help` lists the commands. */
function registerCommands(program: Command, context: CliContext): void {
  registerTelemetryCommand(program, context);
  registerAgentCommand(program, context);
  registerServiceCommand(program, context);
  registerInitCommand(program, context);
  registerHooksCommand(program, context);
  registerScanCommand(program, context);
  registerFixCommand(program, context);
  registerPythonCommand(program, context);
  registerChecksCommand(program, context);
  registerDoctorCommand(program, context);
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
  const context = createCliContext(argv, dependencies);
  let executionCompleted = false;
  registerPreActionHook(program, context);
  const stopListening = listenForInterrupts(context);
  registerCommands(program, context);

  try {
    await program.parseAsync([...argv]);
    executionCompleted = true;
    await writeUpdateNotice(context);
  } finally {
    await finishTelemetry(context, executionCompleted);
    stopListening();
  }
  return context.interrupted === undefined
    ? context.exitCode
    : signalExitCode(context.interrupted);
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
