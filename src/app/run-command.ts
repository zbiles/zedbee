import type { CommandDefinition } from "../shared/command/command-definition.js";
import type {
  TelemetryCommand,
  TelemetryEvent,
} from "../features/telemetry/index.js";
import type { Invocation } from "./invocation.js";
import { prepareUpdateNotice } from "./update-notice.js";

interface CommonOptions {
  readonly format?: Exclude<TelemetryEvent["output_format"], undefined>;
  readonly base?: string;
  readonly workingTree?: boolean;
  readonly hookInvocation?: boolean;
}

/** `init` starts telemetry itself, once the user has chosen to allow it. */
async function startTelemetry(
  command: string,
  options: CommonOptions,
  invocation: Invocation,
): Promise<void> {
  // The telemetry contract has no working-tree mode; collect nothing
  // rather than record these scans as staged.
  if (command === "init" || options.workingTree === true) return;
  const { TELEMETRY_COMMANDS } = await import("../features/telemetry/index.js");
  if (!TELEMETRY_COMMANDS.includes(command as TelemetryCommand)) return;
  await invocation.startTelemetry({
    command: command as TelemetryCommand,
    env: invocation.io.env,
    scanMode: options.base === undefined ? "staged" : "base",
    outputFormat: options.format,
    hookInvocation: options.hookInvocation === true,
  });
}

/** Resolves to false, after explaining why, when a new worktree has no packages. */
async function packagesReady(invocation: Invocation): Promise<boolean> {
  const { installWorktreePackages } =
    await import("../checkout/worktree-packages.mjs");
  const report = (message: string) => invocation.io.writeStderr(`${message}\n`);
  try {
    await installWorktreePackages(invocation.cwd, {
      env: invocation.io.env,
      report,
    });
    return true;
  } catch (error) {
    report(error instanceof Error ? error.message : String(error));
    return false;
  }
}

/** Runs one command with telemetry before it and an update notice after it. */
export async function runCommand(
  definition: CommandDefinition<object, Invocation>,
  options: CommonOptions,
  {
    argument,
    invocation,
    isTopLevel,
  }: {
    readonly argument: string | undefined;
    readonly invocation: Invocation;
    readonly isTopLevel: boolean;
  },
): Promise<void> {
  const skipped = definition.skip?.(options);
  if (skipped !== undefined) {
    invocation.io.writeStderr(`${skipped}\n`);
    return;
  }
  if (definition.needsPackages && !(await packagesReady(invocation))) {
    invocation.exitCode = 2;
    return;
  }
  if (isTopLevel) await startTelemetry(definition.name, options, invocation);
  const writeNotice = definition.updateNotice
    ? await prepareUpdateNotice(definition.name, options, invocation)
    : undefined;
  invocation.exitCode = await definition.run(options, invocation, argument);
  if (!invocation.interrupted) await writeNotice?.();
}
