import { expect, it } from "vitest";
import {
  markAnalyzerWorker,
  withCleanupBeforeExit,
} from "../../../../src/core/checks/processes/analyzer-worker.js";

const listeners = () => process.listenerCount("SIGTERM");

it("keeps a worker alive only while it has files to remove", async () => {
  const before = listeners();
  const during = () =>
    withCleanupBeforeExit(() => Promise.resolve(listeners()));

  expect(await during()).toBe(before);
  markAnalyzerWorker();
  expect(await during()).toBe(before + 1);
  await expect(
    withCleanupBeforeExit(() => Promise.reject(new Error("failed"))),
  ).rejects.toThrow("failed");
  expect(listeners()).toBe(before);
});
