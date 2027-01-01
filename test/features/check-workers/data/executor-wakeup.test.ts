import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { expect, it, onTestFinished } from "vitest";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-workers/data/executor.js";
import { request, workerEntry } from "./executor-request-fixture.js";

// Scheduling ends a few promise steps after it last looks at the queue, so a
// job that arrives in between must not wait for the running job to finish.
it("gives a free worker every job, however soon it follows the last one", async () => {
  const root = await mkdtemp(join(tmpdir(), "zedbee-executor-wakeup-"));
  const executor = createLocalAnalyzerExecutor({ concurrency: 2 });
  onTestFinished(async () => {
    await executor.close();
    await rm(root, { recursive: true, force: true });
  });
  const waited: number[] = [];
  for (let steps = 0; steps < 12; steps++) {
    const session = await executor.openSession();
    const release = join(root, `${steps}.release`);
    let started = 0;
    const run = (name: string) => {
      const path = join(root, `${steps}.${name}`);
      const input = request("pid");
      input.input.source = JSON.stringify({ mode: "gate", path, release });
      const onTiming = (kind: string) => {
        if (kind === "queue") started++;
      };
      return session.run(input, { workerEntry, onTiming });
    };
    const first = run("first");
    for (let step = 0; step < steps; step++) await Promise.resolve();
    const second = run("second");
    await setImmediate();
    if (started !== 2) waited.push(steps);
    await writeFile(release, "release");
    await Promise.all([first, second]);
    await session.close();
  }
  expect(waited).toEqual([]);
});
