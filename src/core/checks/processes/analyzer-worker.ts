let worker = false;

export function markAnalyzerWorker(): void {
  worker = true;
}

/** Nested CLI children stay inside the supervisor-owned process group. */
export function isAnalyzerWorker(): boolean {
  return worker;
}

/**
 * Cancelling a check ends its worker with SIGTERM. Work that has files to
 * remove runs in here, so that it is asked to stop and can clean up first.
 */
export async function withCleanupBeforeExit<T>(
  work: () => Promise<T>,
): Promise<T> {
  if (!worker) return work();
  const waitForCleanup = () => {};
  process.on("SIGTERM", waitForCleanup);
  try {
    return await work();
  } finally {
    process.off("SIGTERM", waitForCleanup);
  }
}
