import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { DEFAULT_FORMATTING_SETTINGS } from "../../../../src/core/configuration/checks/formatting.js";
import { runAnalyzerJob } from "../../../../src/features/check-workers/data/run-job.js";
import { removedAfterEach } from "../../../helpers/removed-after-each.js";

const scratch = removedAfterEach();
const workerEntry = fileURLToPath(
  new URL("./fixtures/busy-worker.mjs", import.meta.url),
);

// Windows has no signal that a process can answer.
it.skipIf(process.platform === "win32")(
  "ends a busy worker on cancellation and asks its children to stop",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "zedbee-busy-worker-"));
    scratch.push(root);
    const path = join(root, "pid");
    const tidied = join(root, "tidied");
    const controller = new AbortController();
    const result = runAnalyzerJob(
      {
        version: 1,
        checkId: "formatting",
        operation: "format-working-source",
        input: {
          file: "a.js",
          source: JSON.stringify({ path, tidied }),
          settings: DEFAULT_FORMATTING_SETTINGS,
        },
      },
      { workerEntry, signal: controller.signal },
    ).catch((error: unknown) => error);
    try {
      await expect.poll(() => existsSync(path), { timeout: 10000 }).toBe(true);
    } finally {
      controller.abort();
    }

    expect(await result).toMatchObject({
      diagnostic: { category: "cancellation" },
    });
    // Waiting out the grace period would kill the child before it could write.
    expect(existsSync(tidied)).toBe(true);
  },
);
