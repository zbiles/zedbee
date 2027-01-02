import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_FORMATTING_SETTINGS } from "../../../../src/core/configuration/checks/formatting.js";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-workers/data/executor.js";

vi.mock("node:child_process", { spy: true });

const workerEntry = fileURLToPath(
  new URL("./fixtures/failing-worker.mjs", import.meta.url),
);
const incomplete = {
  code: "SYNTAX",
  message: "src/a.ts has a syntax error.",
  remediation: "Fix it.",
};

beforeEach(() => {
  vi.mocked(spawn).mockClear();
});

/** How many processes two jobs in a row start when each fails like this. */
async function processesFor(failure: object): Promise<number> {
  const executor = createLocalAnalyzerExecutor({ concurrency: 1 });
  try {
    const session = await executor.openSession();
    for (let job = 0; job < 2; job++)
      await expect(
        session.run(
          {
            version: 1,
            checkId: "formatting",
            operation: "format-working-source",
            input: {
              file: "a.js",
              source: JSON.stringify(failure),
              settings: DEFAULT_FORMATTING_SETTINGS,
            },
          },
          { workerEntry },
        ),
      ).rejects.toThrow();
    return vi.mocked(spawn).mock.calls.length;
  } finally {
    await executor.close();
  }
}

it("keeps the worker of a check that explains why it could not finish", async () => {
  expect(await processesFor({ category: "execution", incomplete })).toBe(1);
});

it.each([
  { category: "execution" },
  { category: "startup" },
  { category: "abnormal-exit", incomplete },
])("replaces the worker after %j", async (failure) => {
  expect(await processesFor(failure)).toBe(2);
});
