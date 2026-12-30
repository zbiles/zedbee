import { spawnSync } from "node:child_process";
import { commandInvocation } from "./command-invocation.mjs";

/** npm lists every packed file, so its output outgrows Node's default buffer. */
export const MAX_COMMAND_OUTPUT = 16 * 1024 * 1024;

/**
 * Run a command and return its standard output. An unexpected exit status
 * throws an error that names the step by its label. Pass stderr: "inherit" to
 * show progress while a long command runs.
 */
export function runCommand(command, args, options) {
  const invocation = commandInvocation(command, args);
  const result = spawnSync(invocation.executable, invocation.args, {
    cwd: options.cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", options.stderr ?? "pipe"],
    env: options.env ?? process.env,
    maxBuffer: MAX_COMMAND_OUTPUT,
  });
  if (result.error !== undefined) throw result.error;
  const expectedStatuses = options.expectedStatuses ?? [0];
  if (!expectedStatuses.includes(result.status)) {
    const detail = (result.stderr || result.stdout || "No output").trim();
    throw new Error(`${options.label} failed.\n${detail}`);
  }
  return options.combinedOutput ? result.stderr + result.stdout : result.stdout;
}

/** Run Git and return its trimmed output. */
export function gitOutput(cwd, args, label = `git ${args[0]}`) {
  return runCommand("git", args, { cwd, label }).trim();
}
