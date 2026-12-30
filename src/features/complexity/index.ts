/** Loads the analyzer only when a worker runs this check. */
export async function loadCyclomaticComplexityAdapter() {
  return (await import("./domain/adapter.js")).cyclomaticComplexityAdapter;
}

/** Loads the analyzer only when a worker runs this check. */
export async function loadReadabilityComplexityAdapter() {
  return (await import("./domain/adapter.js")).readabilityComplexityAdapter;
}
