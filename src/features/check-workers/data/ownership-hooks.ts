import type { AnalyzerExecutionSession } from "./executor-types.js";

export type AnalyzerTreeWitness =
  | { readonly id: string; readonly kind: "posix"; readonly pgid: number }
  | { readonly id: string; readonly kind: "windows"; readonly jobName: string };

export interface WorkerOwnershipHooks {
  acquire(witness: AnalyzerTreeWitness): Promise<void>;
  release(witness: AnalyzerTreeWitness): Promise<void>;
}

/** Internal owner handoff only; never a worker/config/service request field. */
export interface AnalyzerOwnershipHooks {
  acquire(
    session: AnalyzerExecutionSession,
    witness: AnalyzerTreeWitness,
  ): Promise<void>;
  release(
    session: AnalyzerExecutionSession,
    witness: AnalyzerTreeWitness,
  ): Promise<void>;
}
