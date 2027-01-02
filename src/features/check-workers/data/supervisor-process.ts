import {
  spawn,
  type ChildProcess,
  type Serializable,
} from "node:child_process";
import { Environment } from "#src/shared/settings/environment.js";
import { lastingProcessOptions } from "#src/core/platform/lasting-process.js";
import { fileURLToPath } from "node:url";
import { SOURCE_NODE_OPTIONS } from "#src/core/platform/source-node-options.js";

const source = import.meta.url.endsWith(".ts");
const extension = source ? "ts" : "js";

export const defaultWorkerEntry = fileURLToPath(
  new URL(`./worker.${extension}`, import.meta.url),
);

const supervisorEntry = fileURLToPath(
  new URL(`./supervisor.${extension}`, import.meta.url),
);

/** Starts the engine-free process that owns one analyzer worker's tree. */
export function spawnSupervisor(): ChildProcess {
  return spawn(process.execPath, [...SOURCE_NODE_OPTIONS, supervisorEntry], {
    // Retained local/API workers can outlive the caller's repository directory.
    // Analysis still uses only the explicit inspected roots in each request.
    ...lastingProcessOptions(Environment.current.variables),
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    windowsHide: true,
    serialization: "advanced",
  });
}

/** The supervisor's first message: which worker to start, and its first job. */
export function startMessage(
  workerEntry: string,
  request: unknown,
): Serializable {
  return {
    type: "start",
    workerEntry,
    execArgv: [...SOURCE_NODE_OPTIONS],
    request,
  } as Serializable;
}
