import { realpath } from "node:fs/promises";
import type { ChildProcess } from "node:child_process";
import { childEnvironment } from "#src/shared/settings/child-environment.js";
import { LIMITS } from "#src/shared/settings/limits.js";
import type { ProjectWorkspace } from "#src/features/formatting/index.js";
import {
  createProjectProcessOwner,
  type ProjectProcessOwner,
} from "#src/core/checks/processes/process-owner.js";
import { withCleanupBeforeExit } from "#src/core/checks/processes/analyzer-worker.js";
import {
  forkWorkerBootstrap,
  siblingModulePath,
} from "#src/core/checks/processes/worker-bootstrap.js";
import { resolveProjectEslintInstallation } from "./installation.js";
import { validProjectEslintPath } from "#src/features/lint/contract/project/protocol.js";
import { normalizeProjectRoot, projectEslintPermitAllows } from "./trust.js";
import {
  ProjectEslintFailureError,
  type ProjectEslintInput,
  type ProjectEslintInstallation,
  type ProjectEslintRequest,
  type ProjectEslintResult,
} from "#src/features/lint/contract/project/types.js";
import { WorkerExchange } from "./worker-exchange.js";
import { createProjectEslintWorkspace } from "./workspace.js";

function assertNotCancelled(signal: AbortSignal): void {
  if (signal.aborted)
    throw new ProjectEslintFailureError("PROJECT_ESLINT_CANCELLED");
}

/** The caller holds consent for this project and for the messages it asks for. */
function assertPermitted(
  input: ProjectEslintInput,
  checkoutRoot: string,
  projectRoot: string,
): void {
  if (!projectEslintPermitAllows(input.permit, checkoutRoot, projectRoot))
    throw new ProjectEslintFailureError("PROJECT_ESLINT_TRUST_REQUIRED");
  if (
    input.messages === "full" &&
    (!input.allowSourceMessages ||
      !projectEslintPermitAllows(input.permit, checkoutRoot, projectRoot, true))
  )
    throw new ProjectEslintFailureError(
      "PROJECT_ESLINT_MESSAGES_TRUST_REQUIRED",
    );
}

function assertRequestedFiles(
  files: readonly string[],
  projectRoot: string,
): void {
  if (
    files.length > LIMITS.projectEslint.files ||
    new Set(files).size !== files.length ||
    files.some(
      (file) =>
        !validProjectEslintPath(file) ||
        (projectRoot !== "." && !file.startsWith(`${projectRoot}/`)),
    )
  )
    throw new ProjectEslintFailureError("PROJECT_ESLINT_PROTOCOL_INVALID");
}

function resolveInstallation(
  input: ProjectEslintInput,
  checkoutRoot: string,
  projectRoot: string,
): Promise<ProjectEslintInstallation> {
  return input.resolveInstallation === undefined
    ? resolveProjectEslintInstallation(
        checkoutRoot,
        projectRoot,
        input.installationSnapshotRoot ?? input.snapshotRoot,
      )
    : input.resolveInstallation(projectRoot);
}

function startOwnedBootstrap(
  workspace: ProjectWorkspace,
  owner: ProjectProcessOwner,
): ChildProcess {
  const child = forkWorkerBootstrap({
    cwd: workspace.workerCwd,
    env: childEnvironment({ home: workspace.root }),
    stdio: ["ignore", "ignore", "ignore", "ipc", "pipe"],
    serialization: "json",
  });
  child.on("error", () => {});
  if (child.pid === undefined)
    throw new ProjectEslintFailureError("PROJECT_ESLINT_WORKER_FAILED");
  try {
    owner.assign(child.pid);
  } catch {
    child.kill();
    throw new ProjectEslintFailureError("PROJECT_ESLINT_WORKER_FAILED");
  }
  return child;
}

/** Stops the process tree first: a mirror still in use is never deleted. */
async function releaseWorker(
  owner: ProjectProcessOwner,
  workspace: ProjectWorkspace,
): Promise<void> {
  try {
    await owner.stop();
    await workspace.dispose();
  } catch {
    throw new ProjectEslintFailureError("PROJECT_ESLINT_WORKER_FAILED");
  }
}

async function runOwnedWorker(
  workspace: ProjectWorkspace,
  request: ProjectEslintRequest,
  signal: AbortSignal,
): Promise<ProjectEslintResult> {
  const owner = await createProjectProcessOwner().catch(async () => {
    await workspace.dispose();
    throw new ProjectEslintFailureError("PROJECT_ESLINT_WORKER_FAILED");
  });
  try {
    const child = startOwnedBootstrap(workspace, owner);
    if (
      Buffer.byteLength(JSON.stringify(request)) >
      LIMITS.projectEslint.messageBytes
    )
      throw new ProjectEslintFailureError("PROJECT_ESLINT_OUTPUT_LIMIT");
    return await new WorkerExchange({
      child,
      owner,
      workerEntry: siblingModulePath(import.meta.url, "./worker"),
      request,
      signal,
    }).result;
  } catch (error) {
    if (error instanceof ProjectEslintFailureError) throw error;
    throw new ProjectEslintFailureError("PROJECT_ESLINT_WORKER_FAILED");
  } finally {
    await releaseWorker(owner, workspace);
  }
}

export async function runProjectEslint(
  input: ProjectEslintInput,
): Promise<ProjectEslintResult> {
  assertNotCancelled(input.signal);
  const checkoutRoot = await realpath(input.checkoutRoot).catch(() => {
    throw new ProjectEslintFailureError("PROJECT_ESLINT_LAYOUT_UNSUPPORTED");
  });
  const projectRoot = normalizeProjectRoot(input.projectRoot);
  assertPermitted(input, checkoutRoot, projectRoot);
  assertRequestedFiles(input.files, projectRoot);
  const installation = await resolveInstallation(
    input,
    checkoutRoot,
    projectRoot,
  );
  assertNotCancelled(input.signal);
  // The copy of the repository is deleted even when the scan is stopped.
  return withCleanupBeforeExit(async () => {
    const { workspace, configFile } = await createProjectEslintWorkspace({
      ...input,
      checkoutRoot,
      projectRoot,
    });
    return runOwnedWorker(
      workspace,
      {
        type: "run",
        treeRoot: workspace.treeRoot,
        projectRoot,
        configFile,
        installation,
        files: input.files,
        fullMessages: input.messages === "full",
      },
      input.signal,
    );
  });
}
