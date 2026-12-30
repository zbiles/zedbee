import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Import one built module from a chosen Swarm installation or checkout. */
export function importBuilt(root, path) {
  return import(pathToFileURL(join(root, "dist", path)).href);
}

/** Earlier releases, which the benchmarks compare against, used dist/cache. */
export function importObservationCache(root) {
  const current = "checks/cache/store.js";
  return importBuilt(
    root,
    existsSync(join(root, "dist", current)) ? current : "cache/store.js",
  );
}
