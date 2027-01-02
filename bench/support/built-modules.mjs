import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Where earlier releases, which the benchmarks compare against, kept a module. */
function earlierPaths(path) {
  const inScan = path.replace(/^features\/analysis\//u, "features/scan/");
  const flat = inScan
    .replace(/^core\/checks\//u, "checks/")
    .replace(/^features\/check-workers\/data\//u, "checks/runner/")
    .replace(/^features\/(\w+)\/(?:data|domain)\//u, "$1/");
  return [inScan, flat, flat.replace(/^checks\/cache\//u, "cache/")];
}

/** Import one built module from a chosen Swarm installation or checkout. */
export function importBuilt(root, path) {
  const location = [path, ...earlierPaths(path)].find((candidate) =>
    existsSync(join(root, "dist", candidate)),
  );
  return import(pathToFileURL(join(root, "dist", location ?? path)).href);
}

/** Saved analysis results, wherever this version keeps them. */
export function importObservationCache(root) {
  return importBuilt(root, "core/checks/cache/store.js");
}
