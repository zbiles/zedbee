import {
  INTERRUPT_EXIT_CODES,
  type InterruptSignal,
} from "../shared/command/output-format.js";
import type {
  TelemetryCommandContext,
  startTelemetry,
  CommandTelemetry,
} from "../features/telemetry/index.js";
import { processIO, type CommandIO } from "../shared/command/command-io.js";

/** One CLI run: what commands read, and what happens around them. */
export class Invocation implements TelemetryCommandContext {
  readonly cwd = process.cwd();
  readonly io: CommandIO = processIO();
  exitCode = 0;
  private readonly controller = new AbortController();
  private interruptedBy: InterruptSignal | undefined;
  private startedTelemetry: CommandTelemetry | undefined;

  constructor(private readonly replacedTelemetry?: typeof startTelemetry) {}

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  get interrupted(): boolean {
    return this.interruptedBy !== undefined;
  }

  get finalExitCode(): number {
    return this.interruptedBy === undefined
      ? this.exitCode
      : INTERRUPT_EXIT_CODES[this.interruptedBy];
  }

  get telemetry(): CommandTelemetry | undefined {
    return this.startedTelemetry;
  }

  async startTelemetry(
    options: Parameters<typeof startTelemetry>[0],
  ): Promise<void> {
    const start =
      this.replacedTelemetry ??
      (await import("../features/telemetry/index.js")).startTelemetry;
    this.startedTelemetry = start(options);
  }

  /** Aborts the running command on a signal; returns the listener cleanup. */
  listenForInterrupts(): () => void {
    const interrupt = (signal: InterruptSignal) => {
      this.interruptedBy = signal;
      this.controller.abort();
    };
    const signals = Object.keys(INTERRUPT_EXIT_CODES) as InterruptSignal[];
    for (const signal of signals) {
      // A closing terminal signals more than once. A second Ctrl+C is a person
      // who does not want to wait, so it ends the process.
      if (signal === "SIGHUP") process.on(signal, interrupt);
      else process.once(signal, interrupt);
    }
    return () => {
      for (const signal of signals) {
        // The terminal's next signal can still arrive before the process exits.
        if (signal === "SIGHUP" && this.interruptedBy === signal) continue;
        process.off(signal, interrupt);
      }
    };
  }

  async finishTelemetry(completed: boolean): Promise<void> {
    // A closed terminal has never been reported, so it stays unreported.
    if (this.interruptedBy === "SIGHUP") return;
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
