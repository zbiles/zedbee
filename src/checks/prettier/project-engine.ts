import { owningWorkspace } from "../../inspection/workspace-owner.js";
import { ProjectPrettierFailureError } from "./project-error.js";
export { ProjectPrettierFailureError } from "./project-error.js";
export { snapshotIdentity } from "./project-snapshot-identity.js";
export { resolveProjectPrettierInstallation } from "./project-installation.js";
import { fork, type ChildProcess, type Serializable } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  projectPrettierPermitAllows,
  type ProjectPrettierPermit,
} from "./project-trust.js";
import type {
  ImportableNativeConfig,
  ProjectFormatSupport,
  ProjectFormatResult,
  ProjectPrettierFailure,
  ProjectPrettierInstallation,
} from "./project-types.js";
import {
  createProjectWorkspace,
  ProjectWorkspaceLayoutError,
  type ProjectWorkspace,
} from "./project-workspace.js";
import {
  createProjectProcessOwner,
  type ProjectProcessOwner,
} from "./project-process.js";
import { pendingFailure, ProjectRequests } from "./project-requests.js";
import {
  awaitWorkerReady,
  type ProjectWorkerStartup,
} from "./project-startup.js";

const CLOSE_GRACE_MS = 2_000;

const RUNNING_FROM_SOURCE = import.meta.url.endsWith(".ts");

/** Resolves a sibling module path with the extension this build runs from. */
function siblingModulePath(stem: string): string {
  return fileURLToPath(
    new URL(`${stem}.${RUNNING_FROM_SOURCE ? "ts" : "js"}`, import.meta.url),
  );
}

export interface ProjectFormatterSession {
  classify(file: string): Promise<ProjectFormatSupport>;
  format(file: string, source: string): Promise<ProjectFormatResult>;
  readConfigForImport(configPath: string): Promise<ImportableNativeConfig>;
  /** Consent-required evaluation of a package-exported shared configuration. */
  readSharedConfigForImport(
    configPackage: string,
    originConfig?: string,
  ): Promise<ImportableNativeConfig>;
  close(): Promise<void>;
}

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

function sourceExecArgv(): readonly string[] {
  return RUNNING_FROM_SOURCE ? ["--import", import.meta.resolve("tsx")] : [];
}

function minimalEnvironment(workspaceRoot: string): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "",
    LANG: process.env.LANG ?? "C",
    LC_ALL: process.env.LC_ALL ?? "C",
    HOME: workspaceRoot,
    TMPDIR: workspaceRoot,
  };
  if (process.platform === "win32") {
    environment.SystemRoot = process.env.SystemRoot;
    environment.WINDIR = process.env.WINDIR;
  }
  return environment;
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
  const bootstrap = siblingModulePath("../runner/bootstrap");
  return fork(bootstrap, [], {
    cwd:
      input.importWorkspace === undefined
        ? workspace.workerCwd
        : resolve(workspace.treeRoot, input.projectRoot),
    env: minimalEnvironment(workspace.root),
    execArgv: [...sourceExecArgv()],
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    detached: process.platform !== "win32",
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

function formatterSession(
  requests: ProjectRequests,
  close: () => Promise<void>,
): ProjectFormatterSession {
  return Object.freeze({
    async classify(file: string): Promise<ProjectFormatSupport> {
      const reply = await requests.send("classify", { file });
      if (reply.operation !== "classify") throw new Error("Unexpected reply");
      return reply.result;
    },
    async format(file: string, source: string): Promise<ProjectFormatResult> {
      const reply = await requests.send("format", { file, source });
      if (reply.operation !== "format") throw new Error("Unexpected reply");
      return reply.result;
    },
    async readConfigForImport(
      configPath: string,
    ): Promise<ImportableNativeConfig> {
      const reply = await requests.send("importConfig", {
        configFile: configPath,
      });
      if (reply.operation !== "importConfig")
        throw new Error("Unexpected reply");
      return reply.result;
    },
    async readSharedConfigForImport(
      configPackage: string,
      originConfig?: string,
    ): Promise<ImportableNativeConfig> {
      const reply = await requests.send("importConfig", {
        configPackage,
        ...(originConfig === undefined ? {} : { originConfig }),
      });
      if (reply.operation !== "importConfig")
        throw new Error("Unexpected reply");
      return reply.result;
    },
    close,
  });
}

interface OwnedWorker extends ProjectWorkerStartup {
  readonly input: ProjectFormatterInput;
  readonly cleanup: () => Promise<void>;
}

/**
 * Runs the worker from its first listener to its close. Must be called in the
 * same turn as the fork: a failed fork reports its error on the next tick.
 */
async function superviseWorker(
  worker: OwnedWorker,
): Promise<ProjectFormatterSession> {
  const { input, child, cleanup } = worker;
  const requests = new ProjectRequests(child, input.projectRoot, cleanup);

  // Startup cancellation and early worker death must reject the pending
  // `ready` handshake immediately; nothing waits out the startup timer.
  let settleReady: ((error: ProjectPrettierFailure) => void) | undefined;
  const readyAborted = new Promise<void>((_, rejectReady) => {
    settleReady = (failure) =>
      rejectReady(new ProjectPrettierFailureError(failure));
  });
  const exited = new Promise<void>((resolveExit) => {
    child.once("exit", () => {
      requests.workerExited = true;
      resolveExit();
    });
  });
  // A dead worker must fail its pending work immediately; the caller's
  // cancellation signal governs every deadline from here on.
  child.once("exit", () => {
    const failure = pendingFailure(
      input.projectRoot,
      "The project formatter exited before completing its work.",
    );
    requests.failAll(failure);
    settleReady?.(failure);
  });

  child.on("message", (message: unknown) => requests.receive(message));

  const { ready, timer } = awaitWorkerReady(worker);

  const abort = (): void => {
    // Cancellation ends the process tree and the owned workspace promptly,
    // including while startup is still waiting for the worker; the ready
    // handshake rejects immediately instead of waiting out its timer.
    const failure = pendingFailure(
      input.projectRoot,
      "The project formatter was cancelled.",
    );
    requests.failAll(failure);
    settleReady?.(failure);
    void cleanup().catch(() => undefined);
  };
  input.signal.addEventListener("abort", abort, { once: true });
  if (input.signal.aborted) abort();

  try {
    await Promise.race([ready, readyAborted]);
  } catch (error) {
    input.signal.removeEventListener("abort", abort);
    await cleanup();
    throw error;
  } finally {
    clearTimeout(timer);
  }

  return formatterSession(requests, async () => {
    if (requests.closed) return;
    requests.closed = true;
    input.signal.removeEventListener("abort", abort);
    requests.failAll(
      pendingFailure(
        input.projectRoot,
        "The project formatter session was closed.",
      ),
    );
    try {
      child.send({ type: "close" } as Serializable, () => {});
    } catch {
      /* Already gone. */
    }
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      exited,
      new Promise<void>((resolveRace) => {
        graceTimer = setTimeout(resolveRace, CLOSE_GRACE_MS);
      }),
    ]);
    clearTimeout(graceTimer);
    await cleanup();
  });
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
  const workerEntry = siblingModulePath("./project-worker");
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
