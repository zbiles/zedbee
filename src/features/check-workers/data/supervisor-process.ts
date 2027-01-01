import {
  spawn,
  type ChildProcess,
  type Serializable,
} from "node:child_process";
import { LASTING_DIRECTORY } from "../../../core/platform/lasting-directory.js";
import { fileURLToPath } from "node:url";

const source = import.meta.url.endsWith(".ts");
const extension = source ? "ts" : "js";

export const defaultWorkerEntry = fileURLToPath(
  new URL(`./worker.${extension}`, import.meta.url),
);

const supervisorEntry = fileURLToPath(
  new URL(`./supervisor.${extension}`, import.meta.url),
);

const execArgv = source ? ["--import", import.meta.resolve("tsx")] : [];

/** Starts the engine-free process that owns one analyzer worker's tree. */
export function spawnSupervisor(): ChildProcess {
  return spawn(process.execPath, [...execArgv, supervisorEntry], {
    // Retained local/API workers can outlive the caller's repository directory.
    // Analysis still uses only the explicit inspected roots in each request.
    cwd: LASTING_DIRECTORY,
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
  return { type: "start", workerEntry, execArgv, request } as Serializable;
}
