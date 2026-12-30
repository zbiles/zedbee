import { randomBytes } from "node:crypto";
import type { WorkerSession } from "./worker-job.js";

export type AnalyzerTreeWitness =
  | { readonly id: string; readonly kind: "posix"; readonly pgid: number }
  | { readonly id: string; readonly kind: "windows"; readonly jobName: string };

export interface WorkerOwnershipHooks {
  acquire(witness: AnalyzerTreeWitness): Promise<void>;
  release(witness: AnalyzerTreeWitness): Promise<void>;
}

/** Tells a session's owner which process tree to clean up if this one dies. */
export class WorkerTreeOwnership {
  private readonly id = randomBytes(32).toString("hex");
  private jobName?: string;
  private witness?: AnalyzerTreeWitness;
  private holder?: WorkerSession | undefined;

  /** Names the Windows Job Object, so that the owner can open it later. */
  nameWindowsJob(): string {
    return (this.jobName = `Local\\zedbee-${this.id}`);
  }

  async acquire(
    session: WorkerSession | undefined,
    workerGroup: number | undefined,
    isStopping: () => boolean,
  ): Promise<void> {
    if (!session?.ownership || this.holder === session) return;
    if (workerGroup === undefined) throw new Error("Missing owned worker.");
    this.witness ??= this.jobName
      ? { id: this.id, kind: "windows", jobName: this.jobName }
      : { id: this.id, kind: "posix", pgid: workerGroup };
    // Record before awaiting: a lost ACK still requires retirement/release.
    this.holder = session;
    await session.ownership.acquire(this.witness);
    if (isStopping() || session.closed)
      throw new Error("Analyzer ownership ended.");
  }

  async release(): Promise<void> {
    if (this.holder?.ownership && this.witness)
      await this.holder.ownership.release(this.witness);
    this.holder = undefined;
  }

  /** Stops tracking a holder that vanished before acknowledging release. */
  abandon(): void {
    this.holder = undefined;
  }
}
