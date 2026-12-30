import { expect, it } from "vitest";
import { analyzerWorkerCount } from "../../../../../src/features/check-engine/data/runner/worker-count.js";

const GIB = 1024 ** 3;

it.each([
  [18, 128, 4],
  [8, 24, 4],
  [7, 128, 2],
  [18, 16, 2],
  [2, 4, 2],
])("runs %i cores with %i GiB on %i workers", (cores, memory, workers) => {
  expect(analyzerWorkerCount(cores, memory * GIB)).toBe(workers);
});
