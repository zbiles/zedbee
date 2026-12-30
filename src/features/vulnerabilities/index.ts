/** Loads the analyzer only when a worker runs this check. */
export async function loadVulnerabilitiesAdapter() {
  return (await import("./domain/adapter.js")).vulnerabilitiesAdapter;
}
export type {
  DependencyInventory,
  DependencyRecord,
} from "./contract/inventory/types.js";
export type { OsvClient } from "./contract/osv/types.js";
export { LockfileInventoryError } from "./domain/inventory/errors.js";
export { parseLockfileInventory } from "./domain/inventory/parse-lockfile.js";
export { analyzableLockfiles } from "./domain/inventory/select-lockfiles.js";
export { createOsvClient } from "./domain/osv/client.js";
export { OsvAnalysisError, OsvUnavailableError } from "./domain/osv/errors.js";
