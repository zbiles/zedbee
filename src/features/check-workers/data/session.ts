import { AsyncLocalStorage } from "node:async_hooks";
import type { AnalyzerExecutionSession } from "./executor-types.js";

const active = new AsyncLocalStorage<AnalyzerExecutionSession>();
export function activeAnalyzerExecutionSession():
  AnalyzerExecutionSession | undefined {
  return active.getStore();
}

export async function withAnalyzerExecutionSession<T>(
  session: AnalyzerExecutionSession,
  run: () => Promise<T>,
): Promise<T> {
  return active.run(session, run);
}
