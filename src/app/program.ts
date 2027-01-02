import { Command, CommanderError } from "commander";
import { agentCommands } from "../features/agent/cli/definition.js";
import { checksCommand } from "../features/check-catalog/cli/definition.js";
import { doctorCommand } from "../features/doctor/cli/definition.js";
import { fixCommand } from "../features/fix/cli/definition.js";
import { hooksCommands } from "../features/init/cli/hooks-definition.js";
import { initCommand } from "../features/init/cli/definition.js";
import { pythonCommands } from "../features/python/cli/definition.js";
import { scanCommand } from "../features/scan/cli/definition.js";
import { serviceCommands } from "../features/service/cli/definition.js";
import type { CommandDependencies } from "./command-dependencies.js";
import type {
  CommandDefinition,
  CommandGroup,
} from "../shared/command/command-definition.js";
import { telemetryCommands } from "../features/telemetry/cli/definition.js";
import { ZEDBEE_VERSION } from "../shared/package-version.js";
import { Invocation } from "./invocation.js";
import { runCommand } from "./run-command.js";

type AppCommand = CommandDefinition<object, Invocation>;
type AppCommandGroup = CommandGroup<Invocation>;

/** Every command, in the order `--help` lists them. */
const commands = (
  dependencies: CommandDependencies,
): readonly (AppCommand | AppCommandGroup)[] => [
  initCommand(dependencies.executeInitCommand),
  scanCommand(dependencies.executeScanCommand),
  fixCommand(dependencies.executeFixCommand),
  checksCommand,
  doctorCommand,
  hooksCommands,
  pythonCommands,
  agentCommands(dependencies.executeAgentCommand),
  serviceCommands,
  telemetryCommands,
];

/** After a mistake, the whole help text would push the error off the screen. */
function pointToHelp(command: Command): void {
  const names: string[] = [];
  for (let at: Command | null = command; at !== null; at = at.parent)
    names.unshift(at.name());
  command.showHelpAfterError(
    `Run ${names.join(" ")} --help to see what it accepts.`,
  );
}

function register(
  parent: Command,
  definition: AppCommand | AppCommandGroup,
  invocation: Invocation,
  isTopLevel = true,
): void {
  const command = parent
    .command(definition.name)
    .description(definition.description);
  pointToHelp(command);
  if ("commands" in definition) {
    for (const child of definition.commands)
      register(command, child, invocation, false);
    return;
  }
  if (definition.argument !== undefined)
    command.addArgument(definition.argument);
  for (const option of definition.options) command.addOption(option);
  command.action(async () => {
    await runCommand(definition, command.opts(), {
      argument: command.args[0],
      invocation,
      isTopLevel,
    });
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
    .exitOverride();
  pointToHelp(program);
  const invocation = new Invocation(dependencies.startTelemetry);
  for (const definition of commands(dependencies))
    register(program, definition, invocation);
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
