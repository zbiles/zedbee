import { type ChildProcessByStdio, spawn } from "node:child_process";
import { Readable, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { LIMITS } from "../../shared/settings/limits.js";
import type { GitDeadline } from "./deadline.js";
import { GitCommandError, assertSuccessfulExit } from "./errors.js";
import {
  type GitBlobVisitor,
  consumeGitBatchBlobOutput,
} from "./snapshot/batch-object-stream.js";

async function* batchObjectInput(
  objectIds: readonly string[],
): AsyncIterable<Buffer> {
  for (const objectId of objectIds) {
    yield Buffer.from(`${objectId}\n`, "ascii");
  }
}

async function drainDiagnosticStream(
  stream: AsyncIterable<Uint8Array>,
  limit: number,
  exceeded: () => void,
): Promise<void> {
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.byteLength;
    if (total > limit) {
      exceeded();
      throw new Error("Git diagnostic output exceeded its configured limit.");
    }
  }
}

interface BlobBatchRequest {
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly objectIds: readonly string[];
  readonly visit: GitBlobVisitor;
  readonly diagnosticLimit: number;
}

/** Owns one `git cat-file --batch` child until all of its streams have settled. */
export class BlobBatchProcess {
  private readonly child: ChildProcessByStdio<Writable, Readable, Readable>;
  private diagnosticLimitExceeded = false;
  private visitorFailure: { readonly error: unknown } | undefined;
  private forceKillTimer: NodeJS.Timeout | undefined;

  constructor(private readonly request: BlobBatchRequest) {
    this.child = spawn(request.executable, request.args, {
      cwd: request.cwd,
      env: request.env,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });
  }

  /** Call once, in the same turn as construction so no child event is missed. */
  async settle(deadline: GitDeadline): Promise<void> {
    const { signal } = deadline;
    const abort = () => this.terminate();
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) this.terminate();
    const exit = this.exited();
    const work = [this.writeObjectIds(), this.visitBlobs(), this.drain()];
    try {
      const [exitCode] = await Promise.all([exit, ...work]);
      deadline.check(this.diagnosticLimitExceeded);
      assertSuccessfulExit(exitCode);
    } catch (error) {
      this.terminate();
      await Promise.allSettled([exit, ...work]);
      deadline.check(this.diagnosticLimitExceeded);
      if (this.visitorFailure !== undefined) throw this.visitorFailure.error;
      if (error instanceof GitCommandError) throw error;
      throw new GitCommandError(
        "GIT_COMMAND_FAILED",
        "Git command could not be completed.",
      );
    } finally {
      signal.removeEventListener("abort", abort);
      deadline.close();
      if (this.forceKillTimer !== undefined) clearTimeout(this.forceKillTimer);
    }
  }

  private terminate(): void {
    const { child } = this;
    // Do not wait for process shutdown to close the pipes. A failed blob
    // visitor can stop reading stdout while Git is still writing, and under
    // load that can otherwise leave one of the stream promises pending.
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill();
    this.forceKillTimer ??= setTimeout(
      () => child.kill("SIGKILL"),
      LIMITS.processes.terminationGraceMs,
    );
  }

  private exited(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.child.once("error", reject);
      this.child.once("close", (code) => resolve(code ?? -1));
    });
  }

  private writeObjectIds(): Promise<void> {
    return pipeline(
      Readable.from(batchObjectInput(this.request.objectIds), {
        objectMode: false,
      }),
      this.child.stdin,
    );
  }

  private visitBlobs(): Promise<void> {
    const { objectIds, visit } = this.request;
    return consumeGitBatchBlobOutput(
      this.child.stdout,
      objectIds,
      async (blob) => {
        try {
          await visit(blob);
        } catch (error) {
          this.visitorFailure = { error };
          throw error;
        }
      },
    );
  }

  private drain(): Promise<void> {
    return drainDiagnosticStream(
      this.child.stderr,
      this.request.diagnosticLimit,
      () => {
        this.diagnosticLimitExceeded = true;
        this.terminate();
      },
    );
  }
}
