import { LIMITS } from "../../../shared/settings/limits.js";
import type { ChildProcess } from "node:child_process";
import { ProjectPrettierFailureError } from "../contract/project-error.js";
import type { ProjectProcessOwner } from "../../../core/checks/processes/process-owner.js";
import { pendingFailure } from "./project-requests.js";
import type { ProjectPrettierInstallation } from "../../../core/checks/contract/project-prettier.js";
import type { ProjectWorkspace } from "./project-workspace.js";

export interface ProjectWorkerStartup {
  readonly input: {
    readonly projectRoot: string;
    readonly installation: ProjectPrettierInstallation;
    readonly signal: AbortSignal;
  };
  readonly workspace: ProjectWorkspace;
  readonly owner: ProjectProcessOwner;
  readonly child: ChildProcess;
  readonly workerEntry: string;
}

/** Takes ownership of the inert bootstrap, then lets it load the worker. */
function startOwnedWorker(
  { input, workspace, owner, child, workerEntry }: ProjectWorkerStartup,
  rejectReady: (error: unknown) => void,
): void {
  try {
    if (child.pid === undefined) throw new Error("Missing worker PID");
    owner.assign(child.pid);
    if (input.signal.aborted) throw new Error("Cancelled");
    child.send(
      {
        type: "owned-start",
        workerEntry,
        request: {
          type: "init",
          installation: { entryUrl: input.installation.entryUrl },
          treeRoot: workspace.treeRoot,
          projectRoot: input.projectRoot,
          capturedImportSources: workspace.importProvenance !== undefined,
        },
      },
      (error) => {
        if (error) rejectReady(error);
      },
    );
  } catch (error) {
    child.kill(); // Only the inert bootstrap has started if assignment failed.
    rejectReady(error);
  }
}

/**
 * Listens for the worker's `ready` handshake. The caller clears the timer once
 * startup settles for any reason.
 */
export function awaitWorkerReady(startup: ProjectWorkerStartup): {
  readonly ready: Promise<void>;
  readonly timer: ReturnType<typeof setTimeout> | undefined;
} {
  const { input, child } = startup;
  let readyTimer: ReturnType<typeof setTimeout> | undefined;
  const ready = new Promise<void>((resolveReady, rejectReady) => {
    const timer = (readyTimer = setTimeout(() => {
      rejectReady(
        new ProjectPrettierFailureError(
          pendingFailure(
            input.projectRoot,
            "The project formatter did not start in time.",
          ),
        ),
      );
    }, LIMITS.projectPrettier.readyTimeoutMs));
    const onMessage = (message: unknown): void => {
      const type = (message as { type?: string } | null)?.type;
      if (type === "ready-for-ownership") {
        startOwnedWorker(startup, rejectReady);
        return;
      }
      if (type !== "ready") return;
      clearTimeout(timer);
      child.off("message", onMessage);
      resolveReady();
    };
    child.on("message", onMessage);
    child.once("error", () => {
      clearTimeout(timer);
      rejectReady(
        new ProjectPrettierFailureError(
          pendingFailure(
            input.projectRoot,
            "The project formatter could not be started.",
          ),
        ),
      );
    });
  });
  return { ready, timer: readyTimer };
}
