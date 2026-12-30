import {
  forkWorkerBootstrap,
  siblingModulePath,
} from "../project-tools/worker-bootstrap.js";
import { childEnvironment } from "../../settings/child-environment.js";
import { owningWorkspace } from "../../project/workspace-owner.js";
import { ProjectPrettierFailureError } from "./project-error.js";
import type { ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import {
  projectPrettierPermitAllows,
  type ProjectPrettierPermit,
} from "./project-trust.js";
import type { ProjectPrettierInstallation } from "./project-types.js";
import {
  createProjectWorkspace,
  type ProjectWorkspace,
} from "./project-workspace.js";
import { ProjectWorkspaceLayoutError } from "./workspace-layout-error.js";
import {
  createProjectProcessOwner,
  type ProjectProcessOwner,
} from "../project-tools/process-owner.js";
import { pendingFailure } from "./project-requests.js";
import type { ProjectFormatterSession } from "./project-session.js";
import { superviseWorker } from "./project-supervision.js";

export { ProjectPrettierFailureError } from "./project-error.js";
export { snapshotIdentity } from "./project-snapshot-identity.js";
export { resolveProjectPrettierInstallation } from "./project-installation.js";

export interface ProjectFormatterInput {
  readonly checkoutRoot: string;
  readonly snapshotRoot: string;
  readonly projectRoot: string;
  readonly installation: ProjectPrettierInstallation;
  readonly permit: ProjectPrettierPermit;
  readonly signal: AbortSignal;
  /** Borrowed captured import workspace; the caller owns its lifetime. */
  readonly importWorkspace?: ProjectWorkspace;
}

export function owningProjectRoot(
  workspaces: readonly { readonly relativeRoot: string }[],
  file: string,
): string {
  return owningWorkspace(workspaces, file)?.relativeRoot ?? ".";
}

function assertExecutionAllowed(input: ProjectFormatterInput): void {
  if (input.signal.aborted) {
    throw new ProjectPrettierFailureError(
      pendingFailure(input.projectRoot, "The project formatter was cancelled."),
    );
  }
  if (
    !projectPrettierPermitAllows(
      input.permit,
      input.checkoutRoot,
      input.projectRoot,
    )
  ) {
    throw new ProjectPrettierFailureError({
      code: "PROJECT_PRETTIER_TRUST_REQUIRED",
      message: "Project Prettier execution requires explicit trust.",
      projectRoot: input.projectRoot,
    });
  }
}

async function createOwnedWorkspace(
  input: ProjectFormatterInput,
): Promise<ProjectWorkspace> {
  try {
    return await createProjectWorkspace(
      {
        repositoryRoot: input.checkoutRoot,
        snapshotRoot: input.snapshotRoot,
        projectRoot: input.projectRoot,
      },
      input.signal,
    );
  } catch (error) {
    if (error instanceof ProjectWorkspaceLayoutError) {
      throw new ProjectPrettierFailureError({
        code: "PROJECT_PRETTIER_LAYOUT_UNSUPPORTED",
        message: error.message,
        projectRoot: input.projectRoot,
      });
    }
    throw error;
  }
}

function forkBootstrap(
  input: ProjectFormatterInput,
  workspace: ProjectWorkspace,
): ChildProcess {
  return forkWorkerBootstrap({
    cwd:
      input.importWorkspace === undefined
        ? workspace.workerCwd
        : resolve(workspace.treeRoot, input.projectRoot),
    env: childEnvironment({ home: workspace.root, inheritLocale: true }),
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    serialization: "advanced",
  });
}

/** Stops the worker's process tree, then releases its workspace, once. */
function createCleanup(
  projectRoot: string,
  owner: ProjectProcessOwner,
  disposeWorkspace: () => Promise<void>,
): () => Promise<void> {
  // Native ownership is established before sending owned-start. A failed
  // termination retains both the owner and mirror; it is never proof of exit.
  let cleanupPromise: Promise<void> | undefined;
  return (): Promise<void> =>
    (cleanupPromise ??= (async () => {
      try {
        await owner.stop();
      } catch {
        throw new ProjectPrettierFailureError(
          pendingFailure(
            projectRoot,
            "Project formatter cleanup could not be verified; its workspace was retained.",
          ),
        );
      }
      await disposeWorkspace();
    })());
}

async function openSession(
  input: ProjectFormatterInput,
): Promise<ProjectFormatterSession> {
  assertExecutionAllowed(input);
  const workspace =
    input.importWorkspace ?? (await createOwnedWorkspace(input));
  const releaseWorkspace = input.importWorkspace?.acquireUse();
  // A borrowed mirror is never deleted while another session may still need it.
  const disposeWorkspace = async (): Promise<void> => {
    if (input.importWorkspace === undefined) await workspace.dispose();
    else releaseWorkspace?.();
  };
  const workerEntry = siblingModulePath(import.meta.url, "./project-worker");
  const owner = await createProjectProcessOwner().catch(async () => {
    await disposeWorkspace();
    throw new ProjectPrettierFailureError(
      pendingFailure(
        input.projectRoot,
        "The project formatter process owner could not be created.",
      ),
    );
  });
  let child: ChildProcess;
  try {
    child = forkBootstrap(input, workspace);
  } catch {
    await owner.stop();
    await disposeWorkspace();
    throw new ProjectPrettierFailureError(
      pendingFailure(
        input.projectRoot,
        "The project formatter could not be started.",
      ),
    );
  }
  const cleanup = createCleanup(input.projectRoot, owner, disposeWorkspace);

  try {
    if (child.pid !== undefined) owner.assign(child.pid);
  } catch {
    child.kill(); // Assignment failed while only the inert bootstrap existed.
    await cleanup();
    throw new ProjectPrettierFailureError(
      pendingFailure(
        input.projectRoot,
        "The project formatter process could not be owned.",
      ),
    );
  }
  return superviseWorker({
    input,
    workspace,
    owner,
    child,
    workerEntry,
    cleanup,
  });
}

export async function openProjectFormatter(
  input: ProjectFormatterInput,
): Promise<ProjectFormatterSession> {
  return openSession(input);
}
