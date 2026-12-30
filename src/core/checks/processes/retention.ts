import { AsyncLocalStorage } from "node:async_hooks";

const retained = new AsyncLocalStorage<{ retire: boolean }>();

export function markUnresettableAnalyzerState(): void {
  const state = retained.getStore();
  if (state) state.retire = true;
}

export function withAnalyzerRetentionState<T>(
  state: { retire: boolean },
  run: () => Promise<T>,
): Promise<T> {
  return retained.run(state, run);
}
