import { decodeWorkerResponse, jobFailure } from "./envelope.js";
import { stopProcessGroup } from "../../../../core/checks/processes/process-group.js";
import type { WindowsJob } from "../../../../core/checks/processes/windows-job.js";
import type { WorkerJob } from "./worker-job.js";

/** Stops every process the worker started, or throws when that is unproven. */
export async function stopWorkerTree(
  workerGroup: number | undefined,
  windowsJob: WindowsJob | undefined,
): Promise<void> {
  try {
    if (process.platform !== "win32" && workerGroup !== undefined)
      await stopProcessGroup(workerGroup);
    if (windowsJob)
      await (
        await import("../../../../core/checks/processes/windows-job.js")
      ).stopWindowsJob(windowsJob);
  } catch (error) {
    try {
      windowsJob?.close();
    } catch {
      /* Preserve cleanup failure and best-effort kill-on-close. */
    }
    throw error;
  }
}

/** Explains why a job's process ended before the job completed. */
export function stoppedJobFailure(
  job: WorkerJob,
  response: unknown,
  code: number | null,
  signal: string | null,
): Error {
  if (response !== undefined) {
    try {
      const outcome = decodeWorkerResponse(job.request, response);
      if ("error" in outcome) return outcome.error;
    } catch {
      /* Invalid response remains a failure below. */
    }
  }
  return jobFailure(
    job.request,
    code !== 0 || signal !== null ? "abnormal-exit" : "invalid-response",
    code,
    signal,
  );
}
