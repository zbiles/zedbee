import {
  type AnalyzerExecutor,
  analyzerWorkerCount,
  createLocalAnalyzerExecutor,
} from "#src/features/check-workers/index.js";
import { AnalysisSessionCleanupError } from "#src/core/git/snapshot/cleanup-failure.js";
import { ServicePathTooLongError } from "../contract/path-too-long.js";
import { acquireServiceExecutor } from "./client.js";

const localExecutor = () =>
  createLocalAnalyzerExecutor({ concurrency: analyzerWorkerCount() });

/** The service, or a local run where the system leaves no room for one. */
async function serviceExecutor(): Promise<AnalyzerExecutor> {
  try {
    return await acquireServiceExecutor();
  } catch (error) {
    if (error instanceof ServicePathTooLongError) return localExecutor();
    throw error;
  }
}

/** Command-owned lazy connection: help/empty-index paths never start a service. */
export function createCommandExecutor(service = true): AnalyzerExecutor {
  let executor: Promise<AnalyzerExecutor> | undefined;
  let closing: Promise<void> | undefined;
  const prepare = () => {
    if (closing) throw new Error("Analyzer executor is closed.");
    executor ??= service ? serviceExecutor() : Promise.resolve(localExecutor());
    // Acquisition may finish before snapshot preparation reaches openSession.
    // Observe failure now while preserving the same rejection for that caller.
    void executor.catch(() => {});
  };
  const ready = () => {
    prepare();
    return executor!;
  };
  return {
    prepare,
    ready,
    async openSession(options) {
      return (await ready()).openSession(options);
    },
    close() {
      closing ??= (async () => {
        if (!executor) return;
        // Failed acquisition has no returned owner; its original error is
        // reported by the scan. A returned owner's close must never be hidden.
        const acquired = await executor.catch(() => undefined);
        try {
          await acquired?.close();
        } catch {
          throw new AnalysisSessionCleanupError();
        }
      })();
      return closing;
    },
  };
}
