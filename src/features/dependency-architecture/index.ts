/** Loads the analyzer only when a worker runs this check. */
export async function loadDependencyArchitectureAdapter() {
  return (await import("./domain/adapter.js")).dependencyArchitectureAdapter;
}
