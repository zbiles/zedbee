import { Environment } from "../settings/environment.js";
import type { Command } from "commander";
import { isGitObjectId } from "../git/comparison/base-ref.js";
import type { TelemetryCommand, TelemetryEvent } from "../telemetry/schema.js";
import { ZEDBEE_VERSION } from "../shared/package-version.js";
import { terminalColorEnabled } from "../terminal/text/style.js";
import type { RequestedOutputFormat } from "../scan/reporting-options.js";
import {
  normalizeTerminalWidth,
  selectOutputFormat,
  signalExitCode,
} from "../reports/output-format.js";
import type { CliContext } from "./context.js";

type ActionOptions = ReturnType<Command["opts"]>;

function isAutomaticPullMerge(
  action: Command,
  options: ActionOptions,
): boolean {
  // Git provides GITHEAD_<oid> inside the automatic merge hook. A later
  // commit of a user's conflict resolution uses MERGE_HEAD instead.
  return (
    action.name() === "scan" &&
    options.hookInvocation === true &&
    options.base === undefined &&
    options.format !== "json" &&
    options.format !== "sarif" &&
    /^pull(?: |$)/u.test(Environment.current.gitReflogAction) &&
    Environment.current.gitMergeHeads.some(isGitObjectId)
  );
}

async function startCommandTelemetry(
  program: Command,
  action: Command,
  options: ActionOptions,
  context: CliContext,
): Promise<void> {
  if (
    action.parent === program &&
    action.name() !== "init" &&
    // The telemetry contract has no working-tree mode; collect nothing
    // rather than record these scans as staged.
    options.workingTree !== true &&
    (await import("../telemetry/schema.js")).TELEMETRY_COMMANDS.includes(
      action.name() as TelemetryCommand,
    )
  ) {
    context.telemetry = (
      context.dependencies.startTelemetry ??
      (await import("../telemetry/client.js")).startTelemetry
    )({
      command: action.name() as TelemetryCommand,
      env: Environment.current.variables,
      scanMode: options.base === undefined ? "staged" : "base",
      outputFormat: options.format as TelemetryEvent["output_format"],
      hookInvocation: options.hookInvocation === true,
    });
  }
}

async function prepareUpdateNotice(
  action: Command,
  options: ActionOptions,
  context: CliContext,
): Promise<void> {
  context.updateIndented =
    action.name() === "scan" &&
    selectOutputFormat(
      options.format as RequestedOutputFormat,
      process.stdin.isTTY === true,
      process.stdout.isTTY === true,
      normalizeTerminalWidth(process.stdout.columns),
      Environment.current.variables,
    ) === "ink";
  const { getUpdateNotice } = await import("../updates/notification.js");
  context.updateNotice = getUpdateNotice({
    env: Environment.current.variables,
    isTTY: process.stdout.isTTY === true,
    format: String(options.format ?? "auto"),
    currentVersion: ZEDBEE_VERSION,
    nodeVersion: process.versions.node,
  });
  context.updateColor = terminalColorEnabled(
    options.color !== false,
    process.stdout.isTTY === true,
    Environment.current.variables,
  );
}

export function registerPreActionHook(
  program: Command,
  context: CliContext,
): void {
  program.hook("preAction", async (_program, action) => {
    const options = action.opts();
    if (isAutomaticPullMerge(action, options)) {
      context.skipAutomaticPull = true;
      return;
    }
    if (action.parent === program && action.name() === "init")
      context.initStartedAt = performance.now();
    await startCommandTelemetry(program, action, options, context);
    if (action.parent?.name() === "telemetry" || action.name() === "agent")
      return;
    await prepareUpdateNotice(action, options, context);
  });
}

/** Aborts the running command on a signal; returns the listener cleanup. */
export function listenForInterrupts(context: CliContext): () => void {
  const interrupt = (signal: "SIGINT" | "SIGTERM"): void => {
    context.interrupted = signal;
    context.controller.abort();
  };
  const onSigint = (): void => interrupt("SIGINT");
  const onSigterm = (): void => interrupt("SIGTERM");
  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);
  return () => {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
  };
}

export async function writeUpdateNotice(context: CliContext): Promise<void> {
  if (context.interrupted !== undefined || context.updateNotice === undefined)
    return;
  try {
    process.stdout.write(
      await (
        await import("../updates/notification.js")
      ).renderUpdateNotice(context.updateNotice, {
        cwd: process.cwd(),
        color: context.updateColor,
        indent: context.updateIndented,
      }),
    );
  } catch {
    /* A notice cannot change a command's result. */
  }
}

export async function finishTelemetry(
  context: CliContext,
  executionCompleted: boolean,
): Promise<void> {
  try {
    context.telemetry?.finish(
      context.interrupted === undefined
        ? executionCompleted
          ? context.exitCode
          : 2
        : signalExitCode(context.interrupted),
    );
    await context.telemetry?.flush(
      context.interrupted !== undefined,
      context.controller.signal,
    );
  } catch {
    /* Optional collection never replaces the command result. */
  }
}
