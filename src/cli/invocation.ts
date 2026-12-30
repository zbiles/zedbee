import type {
  CommandContext,
  CommandDependencies,
} from "../commands/shared/command-context.js";
import { processIO, type CommandIO } from "../commands/shared/command-io.js";
import { signalExitCode } from "../reports/output-format.js";
import type { startTelemetry } from "../telemetry/client.js";
import type { CommandTelemetry } from "../telemetry/command-run.js";

type InterruptSignal = "SIGINT" | "SIGTERM";

/** One CLI run: what commands read, and what happens around them. */
export class Invocation implements CommandContext {
  readonly cwd = process.cwd();
  readonly io: CommandIO = processIO();
  exitCode = 0;
  private readonly controller = new AbortController();
  private interruptedBy: InterruptSignal | undefined;
  private startedTelemetry: CommandTelemetry | undefined;

  constructor(readonly dependencies: CommandDependencies) {}

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  get interrupted(): boolean {
    return this.interruptedBy !== undefined;
  }

  get finalExitCode(): number {
    return this.interruptedBy === undefined
      ? this.exitCode
      : signalExitCode(this.interruptedBy);
  }

  get telemetry(): CommandTelemetry | undefined {
    return this.startedTelemetry;
  }

  async startTelemetry(
    options: Parameters<typeof startTelemetry>[0],
  ): Promise<void> {
    const start =
      this.dependencies.startTelemetry ??
      (await import("../telemetry/client.js")).startTelemetry;
    this.startedTelemetry = start(options);
  }

  /** Aborts the running command on a signal; returns the listener cleanup. */
  listenForInterrupts(): () => void {
    const interrupt = (signal: InterruptSignal) => () => {
      this.interruptedBy = signal;
      this.controller.abort();
    };
    const onSigint = interrupt("SIGINT");
    const onSigterm = interrupt("SIGTERM");
    process.once("SIGINT", onSigint);
    process.once("SIGTERM", onSigterm);
    return () => {
      process.off("SIGINT", onSigint);
      process.off("SIGTERM", onSigterm);
    };
  }

  async finishTelemetry(completed: boolean): Promise<void> {
    try {
      this.telemetry?.finish(
        completed || this.interrupted ? this.finalExitCode : 2,
      );
      await this.telemetry?.flush(this.interrupted, this.signal);
    } catch {
      /* Optional collection never replaces the command result. */
    }
  }
}
