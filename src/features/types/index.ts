/** Loads the analyzer only when a worker runs this check. */
export async function loadTypesAdapter() {
  return (await import("./domain/adapter.js")).typescriptAdapter;
}
