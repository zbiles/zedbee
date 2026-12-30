function ascending(values) {
  if (!values.length) throw new Error("Cannot summarize an empty sample.");
  return [...values].sort((a, b) => a - b);
}

export function median(values) {
  const sorted = ascending(values);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Nearest-rank percentile; the fraction is between 0 and 1. */
export function percentile(values, fraction) {
  return ascending(values)[Math.ceil(values.length * fraction) - 1];
}
