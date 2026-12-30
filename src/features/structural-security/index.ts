/** Loads the analyzer only when a worker runs this check. */
export async function loadStructuralSecurityAdapter() {
  return (await import("./domain/adapter.js")).structuralSecurityAdapter;
}
