import { fork, type ChildProcess, type ForkOptions } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SOURCE_NODE_OPTIONS } from "#src/core/platform/source-node-options.js";

const RUNNING_FROM_SOURCE = import.meta.url.endsWith(".ts");

/** Resolves a module next to the caller with the extension this build runs from. */
export function siblingModulePath(callerUrl: string, stem: string): string {
  return fileURLToPath(
    new URL(`${stem}.${RUNNING_FROM_SOURCE ? "ts" : "js"}`, callerUrl),
  );
}

/** The inert module every worker process starts from. */
export function workerBootstrapPath(): string {
  return siblingModulePath(import.meta.url, "./bootstrap");
}

/**
 * Starts the inert worker bootstrap in its own process group. It loads no
 * project code until its owner sends `owned-start`.
 */
export function forkWorkerBootstrap(
  options: Required<
    Pick<ForkOptions, "cwd" | "env" | "stdio" | "serialization">
  >,
): ChildProcess {
  return fork(workerBootstrapPath(), [], {
    ...options,
    execArgv: [...SOURCE_NODE_OPTIONS],
    detached: process.platform !== "win32",
  });
}
