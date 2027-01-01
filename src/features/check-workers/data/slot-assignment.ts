import { checkDefinition } from "../../../core/catalog/check-definitions.js";
import { TYPESCRIPT_PARSER_CHECK_IDS } from "./protocol.js";
import type { LocalJob } from "./local-session.js";
import type { SupervisedWorkerSlot } from "./worker-slot.js";

/** Both complexity checks read the results of one ESLint run per file. */
const COMPLEXITY_CHECKS: ReadonlySet<string> = new Set([
  "cyclomaticComplexity",
  "readabilityComplexity",
]);

function sharesResults(one: string, other: string): boolean {
  return (
    one !== other && COMPLEXITY_CHECKS.has(one) && COMPLEXITY_CHECKS.has(other)
  );
}

/**
 * Whether a running job's results will save this one most of its work. Only
 * the worker that has those results can reuse them, so the job waits for it.
 */
export function waitsForSharedResults(
  job: Pick<LocalJob, "request" | "session">,
  slots: Iterable<Pick<SupervisedWorkerSlot, "job" | "session">>,
): boolean {
  for (const slot of slots)
    if (
      slot.job !== undefined &&
      slot.session === job.session &&
      sharesResults(slot.job.request.checkId, job.request.checkId)
    )
      return true;
  return false;
}

/** Checks that load the same engine leave it warm for each other. */
function engineGroup(checkId: string): string {
  return TYPESCRIPT_PARSER_CHECK_IDS.has(checkId) ||
    checkDefinition(checkId)?.engine === "typescript"
    ? "syntax"
    : checkId;
}

/** Prefer reusable results, then the job's own session, then a warm engine. */
export function idleSlotFor(
  idle: readonly SupervisedWorkerSlot[],
  job: LocalJob,
  entry: string,
): SupervisedWorkerSlot | undefined {
  const { checkId } = job.request;
  const free = idle.filter((slot) => slot.entry === entry);
  const mine = free.filter((slot) => slot.session === job.session);
  const unused = free.filter((slot) => slot.session === undefined);
  const isWarm = ({ lastCheck }: SupervisedWorkerSlot) =>
    lastCheck !== undefined && engineGroup(lastCheck) === engineGroup(checkId);
  return (
    mine.find(
      ({ lastCheck }) =>
        lastCheck !== undefined && sharesResults(lastCheck, checkId),
    ) ??
    mine.find(isWarm) ??
    mine[0] ??
    unused.find(isWarm) ??
    unused[0]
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
  slot.lastCheck = job.request.checkId;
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
