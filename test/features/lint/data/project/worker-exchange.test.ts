import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { expect, it, onTestFinished, vi } from "vitest";
import type { ProjectProcessOwner } from "#src/core/checks/processes/process-owner.js";
import { WorkerExchange } from "#src/features/lint/data/project/worker-exchange.js";

/** When a worker that never answers is given up on, in seconds. */
async function secondsUntilTimeout(files: number): Promise<number> {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const child = Object.assign(new EventEmitter(), {
    stdio: [null, null, null, null, new EventEmitter()],
  }) as unknown as ChildProcess;
  const started = Date.now();
  const { result } = new WorkerExchange({
    child,
    owner: {} as ProjectProcessOwner,
    workerEntry: "worker.js",
    request: {
      type: "run",
      treeRoot: "/tree",
      projectRoot: ".",
      configFile: "/tree/eslint.config.js",
      installation: { entry: "/eslint.js", version: "9.39.5" },
      files: Array.from({ length: files }, (_, index) => `${index}.ts`),
      fullMessages: false,
    },
    signal: new AbortController().signal,
  });
  const stopped = result.then(
    () => Number.NaN,
    (error: unknown) => {
      expect(error).toMatchObject({ code: "PROJECT_ESLINT_TIMEOUT" });
      return (Date.now() - started) / 1000;
    },
  );
  await vi.runAllTimersAsync();
  return stopped;
}

it.each([
  [0, 30],
  [800, 230],
  [20_000, 600],
])("gives a worker with %i files %i seconds", async (files, seconds) => {
  expect(await secondsUntilTimeout(files)).toBe(seconds);
});
