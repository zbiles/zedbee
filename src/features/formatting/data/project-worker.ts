import { boundedImport } from "./native-config-settings.js";
import { parseProjectRequest } from "../contract/project-protocol.js";
import type {
  ProjectPrettierFailure,
  ProjectPrettierReply,
  ProjectPrettierRequest,
} from "../../../core/checks/contract/project-prettier.js";
import {
  syntaxErrorLine,
  syntaxErrorMessage,
} from "../contract/syntax-error.js";
import { importConfig } from "./worker-config-import.js";
import { WorkerFiles } from "./worker-files.js";
import {
  WorkerConfigError,
  type PrettierModule,
  type WorkerProject,
} from "./worker-project.js";

type ErrorReply = Extract<ProjectPrettierReply, { operation: "error" }>;

function send(reply: ProjectPrettierReply): void {
  const bounded =
    reply.operation === "importConfig"
      ? { ...reply, result: boundedImport(reply.result) }
      : reply;
  process.send?.({ type: "reply", reply: bounded });
}

/** Answers one project's requests in the order they arrive. */
class ProjectWorker {
  private readonly files: WorkerFiles;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly project: WorkerProject) {
    this.files = new WorkerFiles(project);
  }

  async enqueue(message: unknown): Promise<void> {
    const run = this.queue.then(() => this.answer(message));
    this.queue = run.catch(() => undefined);
    await run;
  }

  private async answer(message: unknown): Promise<void> {
    try {
      const request = parseProjectRequest(
        (message as { request: unknown }).request,
      );
      send(await this.handle(request));
    } catch {
      const raw = (message as { request?: { id?: unknown } }).request;
      const id = typeof raw?.id === "number" ? raw.id : -1;
      send(
        this.failure(id, {
          code: "PROJECT_PRETTIER_PROTOCOL_INVALID",
          message: "The project formatter received an invalid request.",
        }),
      );
    }
  }

  private async handle(
    request: ProjectPrettierRequest,
  ): Promise<ProjectPrettierReply> {
    const { id } = request;
    try {
      switch (request.operation) {
        case "classify":
          return {
            id,
            operation: "classify",
            result: await this.files.classify(request.file),
          };
        case "format":
          return {
            id,
            operation: "format",
            result: await this.files.format(request.file, request.source),
          };
        case "importConfig":
          return {
            id,
            operation: "importConfig",
            result: await importConfig(this.project, request),
          };
      }
    } catch (error) {
      return this.requestFailure(request, error);
    }
  }

  private requestFailure(
    request: ProjectPrettierRequest,
    error: unknown,
  ): ErrorReply {
    if (error instanceof WorkerConfigError)
      return this.failure(request.id, {
        code: error.code,
        message: error.message,
      });
    if (request.operation === "importConfig")
      return this.failure(request.id, {
        code: "PROJECT_PRETTIER_CONFIG_INVALID",
        message:
          "The project configuration could not be evaluated from captured inputs; one-time import is unavailable.",
      });
    const line = syntaxErrorLine(error);
    if (line !== undefined)
      return this.failure(request.id, {
        code: "PROJECT_PRETTIER_WORKER_FAILED",
        message: syntaxErrorMessage(request.file, line),
        file: request.file,
        syntaxErrorLine: line,
      });
    const message = error instanceof Error ? error.message : "Formatter failed";
    const pluginMissing =
      /plugin|Cannot find module|Cannot find package/iu.test(message);
    return this.failure(request.id, {
      ...(pluginMissing
        ? {
            code: "PROJECT_PRETTIER_PLUGIN_MISSING",
            message: "A configured Prettier plugin could not be loaded.",
          }
        : {
            code: "PROJECT_PRETTIER_WORKER_FAILED",
            message:
              "The project's Prettier could not format the requested file.",
          }),
      file: request.file,
    });
  }

  private failure(
    id: number,
    failure: Omit<ProjectPrettierFailure, "projectRoot">,
  ): ErrorReply {
    return {
      id,
      operation: "error",
      failure: { ...failure, projectRoot: this.project.projectRoot },
    };
  }
}

interface InitMessage {
  readonly installation: { readonly entryUrl: string };
  readonly treeRoot: string;
  readonly projectRoot: string;
  readonly capturedImportSources?: boolean;
}

async function loadProject(init: InitMessage): Promise<WorkerProject> {
  const imported = (await import(init.installation.entryUrl)) as {
    default?: PrettierModule;
  } & PrettierModule;
  return {
    treeRoot: init.treeRoot,
    projectRoot: init.projectRoot,
    prettier:
      typeof imported.format === "function"
        ? imported
        : (imported.default as PrettierModule),
    capturedImportSources: init.capturedImportSources === true,
  };
}

let worker: ProjectWorker | undefined;

process.on("disconnect", () => process.exit(0));

process.on("message", (message: unknown) => {
  void (async () => {
    const input = message as { type?: string } | null;
    if (input?.type === "close") {
      process.exit(0);
      return;
    }
    if (input?.type === "init") {
      worker = new ProjectWorker(await loadProject(message as InitMessage));
      process.send?.({ type: "ready" });
      return;
    }
    if (input?.type === "request") await worker?.enqueue(message);
  })();
});
