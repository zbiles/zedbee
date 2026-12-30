import { join } from "node:path";
import { satisfies } from "semver";
import { compareText } from "../shared/compare-text.mjs";
import { sha256File } from "../shared/hash.mjs";
import { readJson } from "../shared/json-file.mjs";
import { withTemporaryDirectory } from "../shared/temporary-directory.mjs";
import { npmPack } from "./npm-pack.mjs";
import { packageFilePaths } from "./pack-output.mjs";
import { assertVendoredDependencyLock } from "./vendored-inventory.mjs";

/** Record one installed package with the hash of every file npm would pack. */
function captureVendoredPackage({ root, lockfile, cache, request }) {
  const { name, version, source, destination, owner } = request;
  const installed = readJson(join(root, source, "package.json"));
  const locked = lockfile.packages[source];
  if (
    installed.name !== name ||
    installed.version !== version ||
    locked.version !== version ||
    !locked.integrity
  )
    throw new Error(`Vendored ${name} must match its locked installation.`);
  const files = packageFilePaths(
    npmPack({ cwd: root, directory: `./${source}`, cache }),
  )
    .map((path) => ({ path, sha256: sha256File(join(root, source, path)) }))
    .sort((left, right) => compareText(left.path, right.path));
  return {
    name,
    version,
    integrity: locked.integrity,
    source,
    destination,
    ...(owner === undefined ? {} : { owner }),
    files,
  };
}

/** Dependencies of a vendored tool that Swarm's own pins do not satisfy. */
function privateHelperRequests(manifest, lockfile, entry) {
  const ranges = lockfile.packages[entry.source].dependencies ?? {};
  return Object.entries(ranges)
    .filter(
      ([dependency, range]) =>
        !satisfies(manifest.dependencies?.[dependency] ?? "", range),
    )
    .map(([dependency, range]) => {
      const source = `${entry.source}/node_modules/${dependency}`;
      const nested = lockfile.packages[source];
      if (nested === undefined || !satisfies(nested.version, range))
        throw new Error(
          `Vendored ${entry.name} cannot resolve its pinned helper: ${dependency}`,
        );
      return {
        name: dependency,
        version: nested.version,
        source,
        destination: `${entry.destination}/node_modules/${dependency}`,
        owner: entry.name,
      };
    });
}

export function buildVendoredInventory(root) {
  const manifest = readJson(join(root, "package.json"));
  const lockfile = readJson(join(root, "package-lock.json"));
  const packages = withTemporaryDirectory("zedbee-vendor-cache-", (cache) => {
    const capture = (request) =>
      captureVendoredPackage({ root, lockfile, cache, request });
    return Object.entries(manifest.vendoredDependencies).flatMap(
      ([name, version]) => {
        const entry = capture({
          name,
          version,
          source: `node_modules/${name}`,
          destination: `dist/vendor/${name}`,
        });
        return [
          entry,
          ...privateHelperRequests(manifest, lockfile, entry).map(capture),
        ];
      },
    );
  });
  const inventory = { schemaVersion: 1, packages };
  assertVendoredDependencyLock(manifest, lockfile, inventory);
  return inventory;
}
