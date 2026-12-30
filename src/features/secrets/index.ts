/** Loads the analyzer only when a worker runs this check. */
export async function loadSecretsAdapter() {
  return (await import("./domain/adapter.js")).secretsAdapter;
}
