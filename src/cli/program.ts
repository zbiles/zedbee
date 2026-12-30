import { Command, CommanderError } from "commander";
import { agentCommands } from "../commands/agent/definition.js";
import { checksCommand } from "../commands/checks/definition.js";
import { doctorCommand } from "../commands/doctor/definition.js";
import { fixCommand } from "../commands/fix/definition.js";
import { hooksCommands } from "../commands/hooks/definition.js";
import { initCommand } from "../commands/init/definition.js";
import { pythonCommands } from "../commands/python/definition.js";
import { scanCommand } from "../commands/scan/definition.js";
import { serviceCommands } from "../commands/service/definition.js";
import type { CommandDependencies } from "../commands/shared/command-context.js";
import type {
  CommandDefinition,
  CommandGroup,
} from "../commands/shared/command-definition.js";
import { telemetryCommands } from "../commands/telemetry/definition.js";
import { ZEDBEE_VERSION } from "../shared/package-version.js";
import { Invocation } from "./invocation.js";
import { runCommand } from "./run-command.js";

/** Every command, in the order `--help` lists them. */
export const COMMANDS: readonly (CommandDefinition | CommandGroup)[] = [
  initCommand,
  scanCommand,
  fixCommand,
  checksCommand,
  doctorCommand,
  hooksCommands,
  pythonCommands,
  agentCommands,
  serviceCommands,
  telemetryCommands,
];

function register(
  parent: Command,
  definition: CommandDefinition | CommandGroup,
  invocation: Invocation,
  isTopLevel = true,
): void {
  const command = parent
    .command(definition.name)
    .description(definition.description);
  if ("commands" in definition) {
    for (const child of definition.commands)
      register(command, child, invocation, false);
    return;
  }
  if (definition.argument !== undefined)
    command.addArgument(definition.argument);
  for (const option of definition.options) command.addOption(option);
  command.action(async () => {
    await runCommand(
      definition,
      command.opts(),
      command.args[0],
      invocation,
      isTopLevel,
    );
  });
}

export async function runCli(
  argv: readonly string[] = process.argv,
  dependencies: CommandDependencies = {},
): Promise<number> {
  const program = new Command()
    .name("zedbee")
    .version(ZEDBEE_VERSION)
    .description("Diff-aware pre-commit scanning for JavaScript and TypeScript")
    .showHelpAfterError()
    .exitOverride();
  const invocation = new Invocation(dependencies);
  for (const definition of COMMANDS) register(program, definition, invocation);
  const stopListening = invocation.listenForInterrupts();
  let completed = false;
  try {
    await program.parseAsync([...argv]);
    completed = true;
  } finally {
    await invocation.finishTelemetry(completed);
    stopListening();
  }
  return invocation.finalExitCode;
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
