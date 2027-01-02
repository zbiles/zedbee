import type { ChildProcess } from "node:child_process";
import { LIMITS } from "#src/shared/settings/limits.js";
import type { ProjectProcessOwner } from "#src/core/checks/processes/process-owner.js";
import {
  parseProjectEslintResult,
  projectEslintMessageText,
} from "#src/features/lint/contract/project/protocol.js";
import {
  ProjectEslintFailureError,
  type ProjectEslintFailureCode,
  type ProjectEslintRequest,
  type ProjectEslintResult,
} from "#src/features/lint/contract/project/types.js";

const WORKER_FAILURE_CODES: ReadonlySet<unknown> =
  new Set<ProjectEslintFailureCode>([
    "PROJECT_ESLINT_CONFIG_INVALID",
    "PROJECT_ESLINT_CONFIG_UNSUPPORTED",
    "PROJECT_ESLINT_OUTPUT_LIMIT",
    "PROJECT_ESLINT_VERSION_UNSUPPORTED",
  ]);

/** Linting takes longer with more files, so only a stuck run reaches this. */
function timeLimit(files: number): number {
  const { baseRunMs, fileRunMs, maxRunMs } = LIMITS.projectEslint;
  return Math.min(baseRunMs + files * fileRunMs, maxRunMs);
}

/** Turns the worker's one framed reply into a result, or throws its failure. */
function parseReply(
  text: string,
  { files, fullMessages }: ProjectEslintRequest,
): ProjectEslintResult {
  if (!text.endsWith("\n") || text.indexOf("\n") !== text.length - 1)
    throw new Error("Invalid frame");
  const reply = JSON.parse(text) as {
    ok?: unknown;
    code?: unknown;
    result?: unknown;
  };
  if (reply.ok === false && WORKER_FAILURE_CODES.has(reply.code))
    throw new ProjectEslintFailureError(reply.code as ProjectEslintFailureCode);
  if (reply.ok !== true) throw new Error("Invalid reply");
  const parsed = parseProjectEslintResult(reply.result, files);
  // A syntax error has a line. Without one, the parser itself failed.
  if (parsed.diagnostics.some((d) => d.fatal && d.line === undefined))
    throw new ProjectEslintFailureError("PROJECT_ESLINT_CONFIG_INVALID");
  // Defend privacy again after parsing, including against worker/plugin protocol tampering.
  return {
    ...parsed,
    messages: fullMessages ? "full" : "redacted",
    diagnostics: parsed.diagnostics.map((d) => ({
      ...d,
      message: projectEslintMessageText(d.message, fullMessages),
    })),
  };
}

interface WorkerExchangeInput {
  readonly child: ChildProcess;
  readonly owner: ProjectProcessOwner;
  readonly workerEntry: string;
  readonly request: ProjectEslintRequest;
  readonly signal: AbortSignal;
}

/** Sends one request to an owned worker and settles once, on the first outcome. */
export class WorkerExchange {
  readonly result: Promise<ProjectEslintResult>;
  private resolve!: (result: ProjectEslintResult) => void;
  private reject!: (error: ProjectEslintFailureError) => void;
  private readonly timer: ReturnType<typeof setTimeout>;
  private readonly chunks: Buffer[] = [];
  private received = 0;
  private started = false;
  private settled = false;

  constructor(private readonly input: WorkerExchangeInput) {
    this.result = new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
    const { child, signal } = input;
    this.timer = setTimeout(
      () => this.fail("PROJECT_ESLINT_TIMEOUT"),
      timeLimit(input.request.files.length),
    );
    signal.addEventListener("abort", this.abort, { once: true });
    child.on("error", () => this.fail("PROJECT_ESLINT_WORKER_FAILED"));
    child.on("exit", () => this.fail("PROJECT_ESLINT_WORKER_FAILED"));
    child.on("message", (message: unknown) => this.receiveMessage(message));
    const output = child.stdio[4];
    if (!output || !("on" in output)) {
      this.fail("PROJECT_ESLINT_WORKER_FAILED");
      return;
    }
    output.on("data", (chunk: Buffer) => this.receiveOutput(chunk));
    if (signal.aborted) this.abort();
  }

  private readonly abort = (): void => this.fail("PROJECT_ESLINT_CANCELLED");

  private fail(code: ProjectEslintFailureCode): void {
    if (this.settle()) this.reject(new ProjectEslintFailureError(code));
  }

  /** Claims the only outcome. False when another one came first. */
  private settle(): boolean {
    if (this.settled) return false;
    this.settled = true;
    clearTimeout(this.timer);
    this.input.signal.removeEventListener("abort", this.abort);
    return true;
  }

  /** The bootstrap speaks once, to ask for ownership before loading a worker. */
  private receiveMessage(message: unknown): void {
    const type =
      typeof message === "object" && message !== null
        ? (message as { type?: unknown }).type
        : undefined;
    if (type !== "ready-for-ownership" || this.started) {
      this.fail("PROJECT_ESLINT_PROTOCOL_INVALID");
      return;
    }
    this.started = true;
    const { child, owner, workerEntry, request, signal } = this.input;
    if (signal.aborted) {
      this.abort();
      return;
    }
    owner.assign(child.pid!);
    child.send({ type: "owned-start", workerEntry, request }, (error) => {
      if (error) this.fail("PROJECT_ESLINT_WORKER_FAILED");
    });
  }

  private receiveOutput(chunk: Buffer): void {
    if (this.settled) return;
    this.received += chunk.length;
    if (this.received > LIMITS.projectEslint.messageBytes + 1) {
      this.fail("PROJECT_ESLINT_OUTPUT_LIMIT");
      return;
    }
    this.chunks.push(chunk);
    if (!chunk.includes(10)) return;
    try {
      const result = parseReply(
        Buffer.concat(this.chunks).toString("utf8"),
        this.input.request,
      );
      if (this.settle()) this.resolve(result);
    } catch (error) {
      this.fail(
        error instanceof ProjectEslintFailureError
          ? error.code
          : "PROJECT_ESLINT_PROTOCOL_INVALID",
      );
    }
  }
}
