/** Loads the analyzer only when a worker runs this check. */
export async function loadDeadCodeAdapter() {
  return (await import("./domain/adapter.js")).deadCodeAdapter;
}
