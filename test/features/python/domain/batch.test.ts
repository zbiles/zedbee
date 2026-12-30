import { expect, it, vi } from "vitest";
import { createPythonBatch } from "../../../../src/features/python/domain/batch.js";

it("shares one analysis for each snapshot among concurrent checks", async () => {
  const analyze = vi.fn(async (side: "baseline" | "target") => ({ side }));
  const batch = createPythonBatch(analyze);
  const [first, second] = await Promise.all([batch(), batch()]);
  expect(analyze).toHaveBeenCalledTimes(2);
  expect(first).toEqual(second);
  expect(first).toEqual({
    baseline: { side: "baseline" },
    target: { side: "target" },
  });
});

it("waits for both snapshots to settle before returning a failure", async () => {
  let finish!: () => void;
  let settled = false;
  const batch = createPythonBatch(async (side) => {
    if (side === "baseline") throw new Error("failed");
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    settled = true;
  });
  const result = batch();
  await Promise.resolve();
  finish();
  await expect(result).rejects.toThrow("failed");
  expect(settled).toBe(true);
});
