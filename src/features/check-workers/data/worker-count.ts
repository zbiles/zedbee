import { availableParallelism, totalmem } from "node:os";

const GIB = 1024 ** 3;

/** Lint and type checks each hold two compiler programs, so a third and fourth
 * worker only pay off on machines with the cores and memory to run them. */
export function analyzerWorkerCount(
  cores: number = availableParallelism(),
  memoryBytes: number = totalmem(),
): 2 | 4 {
  return cores >= 8 && memoryBytes >= 24 * GIB ? 4 : 2;
}
