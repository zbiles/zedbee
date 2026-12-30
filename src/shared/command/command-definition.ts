import type { Argument, Option } from "commander";
import type { CommandContext } from "./command-context.js";

/**
 * One command: its flags, what happens around it, and how to run it. `run`
 * imports the implementation, so listing the commands stays fast.
 */
export interface CommandDefinition<
  Options = object,
  Context extends CommandContext = CommandContext,
> {
  readonly name: string;
  readonly description: string;
  readonly argument?: Argument;
  readonly options: readonly Option[];
  /** Whether this command may mention a newer release after its result. */
  readonly updateNotice: boolean;
  /** Whether it analyzes with the project's own packages, so a new worktree needs them. */
  readonly needsPackages?: boolean;
  /** Why this invocation has nothing to do, if it does not. */
  skip?(options: Options): string | undefined;
  /** Resolves to the process exit code. */
  run(
    options: Options,
    context: Context,
    argument: string | undefined,
  ): Promise<number>;
}

/** Commands that share a first word, such as `service status`. */
export interface CommandGroup<Context extends CommandContext = CommandContext> {
  readonly name: string;
  readonly description: string;
  readonly commands: readonly CommandDefinition<object, Context>[];
}

/** Checks a definition against its own options, then lists it with the rest. */
export function defineCommand<
  Options extends object,
  Context extends CommandContext = CommandContext,
>(
  definition: CommandDefinition<Options, Context>,
): CommandDefinition<object, Context> {
  return definition as CommandDefinition<object, Context>;
}
