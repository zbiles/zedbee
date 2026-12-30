/** Loads the analyzer only when a worker runs this check. */
export async function loadDuplicationAdapter() {
  return (await import("./domain/adapter.js")).duplicationAdapter;
}
