import { workerBootstrapPath } from "../../../core/checks/processes/worker-bootstrap.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import {
  spawn,
  type ChildProcess,
  type Serializable,
} from "node:child_process";
import {
  workerExitedAbnormally,
  type ProcessExitStatus,
} from "../../../core/checks/processes/exit-status.js";
import type { AnalyzerFailureCategory } from "../../../core/findings/analyzer-diagnostic.js";
import type { WindowsJob } from "../../../core/checks/processes/windows-job.js";
import {
  processGroupAlive,
  processGroupHasDescendants,
  signalProcessGroup,
} from "../../../core/checks/processes/process-group.js";

// This process must remain engine-free and responsive even when its worker is
// synchronously blocked. The parent owns it until its complete process tree stops.
let worker: ChildProcess | undefined;
let pid: number | undefined;
let finished = false;
let stopping = false;
let reply: unknown;
let timer: NodeJS.Timeout | undefined;
let poll: NodeJS.Timeout | undefined;
let workerClosed = false;
let windowsJob: WindowsJob | undefined;
let workerExit: ProcessExitStatus | undefined;
let windowsTerminationRequested = false;
let posixTerminationRequested = false;
let releaseWorker: (() => void) | undefined;

function failureReply(category: AnalyzerFailureCategory) {
  return { version: 1, ok: false, category };
}

function exitReply(category: AnalyzerFailureCategory, exit: ProcessExitStatus) {
  return {
    ...failureReply(category),
    ...(exit.code === null ? {} : { exitCode: exit.code }),
    ...(exit.signal === null ? {} : { signal: exit.signal }),
  };
}

/** Replies with a failure and discards the worker without a grace period. */
function fail(category: AnalyzerFailureCategory): void {
  reply = failureReply(category);
  stop(false);
}

function groupAlive(): boolean {
  return pid !== undefined && processGroupAlive(pid);
}

function signalGroup(signal: NodeJS.Signals): void {
  if (pid === undefined) return;
  if (!workerClosed) posixTerminationRequested = true;
  signalProcessGroup(pid, signal);
}

function terminateWorker(): void {
  if (workerClosed) return;
  posixTerminationRequested = true;
  worker?.kill("SIGTERM");
}

/** A cancelled worker may leave children that it had no time to stop. */
function terminateChildren(): void {
  try {
    signalGroup("SIGTERM");
  } catch {
    // macOS refuses to signal a group that has already exited. The timer in
    // stop() still ends one that has not.
  }
}

function complete(): void {
  if (finished) return;
  finished = true;
  if (
    workerExit !== undefined &&
    workerExitedAbnormally(workerExit, {
      platform: process.platform,
      requested:
        process.platform === "win32"
          ? windowsTerminationRequested
          : posixTerminationRequested,
    })
  ) {
    reply = exitReply("abnormal-exit", workerExit);
  }
  if (timer) clearTimeout(timer);
  if (poll) clearInterval(poll);
  try {
    windowsJob?.close();
  } catch {
    reply = failureReply("cleanup");
  }
  if (process.connected)
    process.send?.(
      {
        type: "result",
        response: reply ?? failureReply("invalid-response"),
      } as Serializable,
      () => process.disconnect?.(),
    );
}

function forceWindows(): void {
  try {
    windowsJob?.terminate();
    windowsTerminationRequested = true;
    checkWindowsStopped();
  } catch {
    reply = failureReply("cleanup");
    // The parent owns an outer Job Object and confirms its empty state even
    // when this supervisor fails; closing our last handle also kills the tree.
    complete();
  }
}

function checkWindowsStopped(): void {
  try {
    if (workerClosed && (windowsJob?.activeProcesses() ?? 0) === 0) complete();
  } catch {
    reply = failureReply("cleanup");
    complete();
  }
}

function stop(cancelled: boolean): void {
  if (stopping) return;
  stopping = true;
  if (!worker || pid === undefined) {
    complete();
    return;
  }
  if (cancelled && worker.connected) worker.send({ type: "cancel" }, () => {});
  if (process.platform === "win32") {
    poll = setInterval(checkWindowsStopped, LIMITS.processes.pollMs);
    if (cancelled)
      timer = setTimeout(forceWindows, LIMITS.processes.terminationGraceMs);
    else forceWindows();
    return;
  }
  // Completion discards the worker and any surviving descendants. Cancellation
  // signals only the worker, even while it is too busy to read a message. One
  // with files to remove ignores that and stops its own children first.
  if (cancelled) terminateWorker();
  else signalGroup("SIGTERM");
  timer = setTimeout(
    () => signalGroup("SIGKILL"),
    LIMITS.processes.terminationGraceMs,
  );
  poll = setInterval(() => {
    if (workerClosed && !groupAlive()) complete();
  }, 20);
}

function cancel(): void {
  reply = failureReply("cancellation");
  stop(true);
}

process.on("disconnect", cancel);
process.on("SIGTERM", cancel);
process.on("SIGINT", cancel);
process.on("SIGHUP", cancel);
if (process.platform === "win32") process.on("SIGBREAK", cancel);
// Caller may have died while Node or its source loader was starting.
if (!process.connected) process.exit(0);
let starting = false;
process.on("message", (message: unknown) => receive(message));

interface OwnerMessage {
  type?: string;
  workerEntry?: string;
  execArgv?: string[];
  request?: unknown;
}

interface StartMessage extends OwnerMessage {
  workerEntry: string;
  execArgv: string[];
}

async function receive(message: unknown): Promise<void> {
  const input = message as OwnerMessage;
  switch (input.type) {
    case "job":
    case "release":
      forwardToWorker(message as Serializable);
      return;
    case "stop":
      stop(false);
      return;
    case "ownership-ack":
      if (!stopping) releaseWorker?.();
      releaseWorker = undefined;
      return;
    case "cancel":
      cancel();
      return;
    case "start":
      if (
        !worker &&
        !starting &&
        !stopping &&
        typeof input.workerEntry === "string" &&
        Array.isArray(input.execArgv)
      )
        await start(input as StartMessage);
  }
}

function forwardToWorker(message: Serializable): void {
  if (!worker || !worker.connected || stopping) fail("invalid-response");
  else worker.send(message, () => {});
}

async function start(input: StartMessage): Promise<void> {
  starting = true;
  if (process.platform === "win32") {
    try {
      const { createWindowsJob } =
        await import("../../../core/checks/processes/windows-job.js");
      if (stopping) return;
      windowsJob = createWindowsJob();
    } catch {
      reply = failureReply("startup");
      complete();
      return;
    }
  }
  const started = spawnBootstrap(input.execArgv);
  worker = started;
  pid = started.pid;
  started.on("error", () => fail("startup"));
  let owned = false;
  started.on("message", async (response) => {
    const type = (response as { type?: unknown } | null)?.type;
    if (!owned && type === "ready-for-ownership") {
      owned = offerOwnership(started, input);
      return;
    }
    // Results are provisional; the executor validates matching result/ready
    // messages. Only cleanup completion below can settle a retired tree.
    process.send?.({
      type: "worker-message",
      message:
        type === "released" && (await mustRetire())
          ? { ...(response as object), retire: true }
          : response,
    } as Serializable);
  });
  started.on("close", workerStopped);
}

function spawnBootstrap(execArgv: readonly string[]): ChildProcess {
  return spawn(process.execPath, [...execArgv, workerBootstrapPath()], {
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    detached: process.platform !== "win32",
    windowsHide: true,
    serialization: "advanced",
  });
}

/** Reports the worker's identity; true once it belongs to this supervisor. */
function offerOwnership(started: ChildProcess, input: StartMessage): boolean {
  if (stopping) return false;
  let owned = false;
  try {
    if (pid === undefined) throw new Error("Missing worker PID");
    windowsJob?.assign(pid);
    owned = true;
    releaseWorker = () => startOwnedWorker(started, input);
    // Do not release engine code until the caller has retained this group
    // identity. The envelope cannot be forged by a worker response.
    process.send?.({ type: "worker-owned", pid });
  } catch {
    reply = failureReply("startup");
    // Assignment failed before any engine code could execute.
    started.kill("SIGKILL");
    stop(false);
  }
  return owned;
}

function startOwnedWorker(started: ChildProcess, input: StartMessage): void {
  const request = input.request;
  input.request = undefined;
  started.send(
    {
      type: "owned-start",
      workerEntry: input.workerEntry,
      request,
    } as Serializable,
    (error) => {
      if (error && reply === undefined) fail("startup");
    },
  );
}

/**
 * A reset acknowledgement cannot release snapshots while an inherited native
 * CLI descendant is still alive. Retire the complete owned tree.
 */
async function mustRetire(): Promise<boolean> {
  try {
    return process.platform === "win32"
      ? (windowsJob?.activeProcesses() ?? 2) > 1
      : await processGroupHasDescendants(pid!);
  } catch {
    /* Missing inventory evidence permits retirement, never reuse. */
    return true;
  }
}

function workerStopped(
  exitCode: number | null,
  signal: NodeJS.Signals | null,
): void {
  workerClosed = true;
  workerExit = { code: exitCode, signal };
  reply ??= exitReply(
    exitCode === 0 ? "invalid-response" : "abnormal-exit",
    workerExit,
  );
  const wasStopping = stopping;
  if (!stopping) stop(false);
  if (process.platform === "win32") checkWindowsStopped();
  else if (!groupAlive()) complete();
  else if (wasStopping) terminateChildren();
}
