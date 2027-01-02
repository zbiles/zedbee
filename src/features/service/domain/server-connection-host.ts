import type {
  AnalyzerExecutionSession,
  AnalyzerExecutor,
} from "#src/features/check-workers/index.js";
import type { ByteBudget } from "../contract/protocol.js";
import type { ServiceState } from "../data/state.js";
import type { ServiceStatus } from "./status-reply.js";
import type { ServiceConnection } from "../data/transport.js";

export interface SessionOwner {
  readonly sessionId: string;
  exchange(type: string, fields: object): Promise<void>;
}

export interface ServiceStopRequest {
  readonly peer: ServiceConnection;
  readonly id: number;
  readonly drain: boolean;
  exchange(type: string, fields: object): Promise<void>;
  /** Exclude only the stop that owns shutdown from its connection's cleanup. */
  accepted(): void;
}

/** Whole-service authority stays with the host; all session/job maps stay local. */
export interface ServiceConnectionHost {
  readonly state: Pick<ServiceState, "lease" | "removeLease">;
  readonly identity: string;
  readonly secret: string;
  readonly executor: Pick<AnalyzerExecutor, "openSession">;
  readonly input: ByteBudget;
  readonly output: ByteBudget;
  readonly decoded: ByteBudget;
  readonly resultOutput: ByteBudget;
  readonly stopping: boolean;
  readonly draining: boolean;
  readonly activeSessions: number;
  status(): ServiceStatus;
  operationsFull(): boolean;
  admitOperation(): void;
  releaseOperation(): void;
  reserveSession(): void;
  releaseSession(): void;
  failCleanup(): void;
  ownSession(session: AnalyzerExecutionSession, owner: SessionOwner): void;
  cleaning(peer: ServiceConnection, cleanup: Promise<void>): void;
  stop(request: ServiceStopRequest): Promise<void>;
}
