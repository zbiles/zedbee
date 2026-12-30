import { LIMITS } from "../../../shared/settings/limits.js";
import type { ChildProcess, Serializable } from "node:child_process";
import { ProjectPrettierFailureError } from "../contract/project-error.js";
import { parseProjectReply } from "../contract/project-protocol.js";
import type {
  ProjectPrettierFailure,
  ProjectPrettierReply,
} from "../../../core/checks/contract/project-prettier.js";

interface PendingRequest {
  readonly expectedOperation: "classify" | "format" | "importConfig";
  readonly resolve: (reply: ProjectPrettierReply) => void;
  readonly reject: (error: unknown) => void;
}

export function pendingFailure(
  projectRoot: string,
  message: string,
): ProjectPrettierFailure {
  return {
    code: "PROJECT_PRETTIER_WORKER_FAILED",
    message,
    projectRoot,
  };
}

/** The requests one formatter worker still owes an answer. */
export class ProjectRequests {
  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private protocolFailure: ProjectPrettierFailure | undefined;
  closed = false;
  workerExited = false;

  constructor(
    private readonly child: ChildProcess,
    private readonly projectRoot: string,
    private readonly cleanup: () => Promise<void>,
  ) {}

  failAll(failure: ProjectPrettierFailure): void {
    for (const request of this.pending.values()) {
      request.reject(new ProjectPrettierFailureError(failure));
    }
    this.pending.clear();
  }

  private invalidateProtocol(): void {
    if (this.protocolFailure !== undefined) return;
    this.protocolFailure = {
      code: "PROJECT_PRETTIER_PROTOCOL_INVALID",
      message: "The project formatter returned an invalid response.",
      projectRoot: this.projectRoot,
    };
    this.failAll(this.protocolFailure);
    void this.cleanup().catch(() => undefined);
  }

  receive(message: unknown): void {
    const value = message as { type?: string; reply?: unknown } | null;
    if (value?.type !== "reply") return;
    const reply = value.reply as { id?: unknown } | undefined;
    const id = typeof reply?.id === "number" ? reply.id : undefined;
    if (id === undefined) {
      this.invalidateProtocol();
      return;
    }
    const request = this.pending.get(id);
    if (request === undefined) {
      this.invalidateProtocol();
      return;
    }
    try {
      const parsed = parseProjectReply(value.reply, id);
      if (parsed.operation === "error") {
        this.pending.delete(id);
        request.reject(new ProjectPrettierFailureError(parsed.failure));
      } else if (parsed.operation !== request.expectedOperation) {
        throw new TypeError("Reply operation mismatch");
      } else {
        this.pending.delete(id);
        request.resolve(parsed);
      }
    } catch {
      this.invalidateProtocol();
    }
  }

  send(
    operation: "classify" | "format" | "importConfig",
    payload: Record<string, unknown>,
  ): Promise<ProjectPrettierReply> {
    if (this.protocolFailure !== undefined) {
      return Promise.reject(
        new ProjectPrettierFailureError(this.protocolFailure),
      );
    }
    if (this.closed || this.workerExited) {
      return Promise.reject(
        new ProjectPrettierFailureError(
          pendingFailure(
            this.projectRoot,
            "The project formatter is not available.",
          ),
        ),
      );
    }
    const id = this.nextId++;
    return new Promise((resolveRequest, rejectRequest) => {
      this.pending.set(id, {
        expectedOperation: operation,
        resolve: resolveRequest,
        reject: rejectRequest,
      });
      const message = {
        type: "request",
        request: { id, operation, ...payload },
      };
      const serialized = JSON.stringify(message);
      if (
        Buffer.byteLength(serialized, "utf8") >
        LIMITS.projectPrettier.messageBytes * 4
      ) {
        this.pending.delete(id);
        rejectRequest(
          new ProjectPrettierFailureError({
            code: "PROJECT_PRETTIER_OUTPUT_LIMIT",
            message: "The project formatter request exceeded its size limit.",
            projectRoot: this.projectRoot,
          }),
        );
        return;
      }
      this.child.send(message as Serializable, (error) => {
        if (error) {
          this.pending.delete(id);
          rejectRequest(
            new ProjectPrettierFailureError(
              pendingFailure(
                this.projectRoot,
                "The project formatter could not receive the request.",
              ),
            ),
          );
        }
      });
    });
  }
}
