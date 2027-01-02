import type { CommandIO } from "./command-io.js";

/** What one invocation gives every command it runs. */
export interface CommandContext {
  readonly cwd: string;
  readonly io: CommandIO;
  readonly signal: AbortSignal;
}
