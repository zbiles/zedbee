/**
 * Group items so each Git command line stays within a byte budget. An item
 * larger than the whole budget still gets a batch of its own.
 */
export function* batchesWithinBytes<T>(
  items: Iterable<T>,
  costOf: (item: T) => number,
  byteBudget: number,
): Iterable<T[]> {
  let batch: T[] = [];
  let bytes = 0;
  for (const item of items) {
    const cost = costOf(item);
    if (batch.length > 0 && bytes + cost > byteBudget) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(item);
    bytes += cost;
  }
  if (batch.length > 0) yield batch;
}
