/** Loads the analyzer only when a worker runs this check. */
export async function loadVulnerabilitiesAdapter() {
  return (await import("./domain/adapter.js")).vulnerabilitiesAdapter;
}
export type { OsvClient } from "./contract/osv/types.js";
export { createOsvClient } from "./domain/osv/client.js";
export { OsvAnalysisError, OsvUnavailableError } from "./domain/osv/errors.js";
