import { checkDefinition } from "../../../../core/catalog/check-definitions.js";
import type { AnalyzerRequest } from "./protocol.js";
import { TYPESCRIPT_PARSER_CHECK_IDS } from "./protocol.js";
import type { LocalJob } from "./local-session.js";
import type { SupervisedWorkerSlot } from "./worker-slot.js";

function affinity(request: AnalyzerRequest): string {
  return TYPESCRIPT_PARSER_CHECK_IDS.has(request.checkId) ||
    checkDefinition(request.checkId)?.engine === "typescript"
    ? "syntax"
    : request.checkId;
}

/** Prefer the job's own session, then the same affinity, then any free slot. */
export function idleSlotFor(
  idle: readonly SupervisedWorkerSlot[],
  job: LocalJob,
  entry: string,
): SupervisedWorkerSlot | undefined {
  const wanted = affinity(job.request);
  const free = idle.filter((slot) => slot.entry === entry);
  return (
    free.find(
      (slot) => slot.session === job.session && slot.affinity === wanted,
    ) ??
    free.find((slot) => slot.session === job.session) ??
    free.find(
      (slot) => slot.session === undefined && slot.affinity === wanted,
    ) ??
    free.find((slot) => slot.session === undefined)
  );
}

export async function evictIdleSlot(
  victim: SupervisedWorkerSlot,
  entry: string,
): Promise<void> {
  if (victim.entry !== entry) {
    victim.stop();
    await victim.closed;
    return;
  }
  try {
    await victim.release();
  } catch {
    /* The released session records reset failure; this queued job has not started. */
  }
}

export async function dispatchToSlot(
  slot: SupervisedWorkerSlot,
  job: LocalJob,
): Promise<void> {
  slot.job = job;
  slot.affinity = affinity(job.request);
  const binding = slot.session === undefined;
  slot.session = job.session;
  await slot.dispatch({
    version: 1,
    type: "job",
    sessionId: job.sessionId,
    jobId: job.jobId,
    request: job.request,
    ...(binding && job.session.transport
      ? { capture: job.session.transport }
      : {}),
  });
}
