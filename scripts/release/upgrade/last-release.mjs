import { lt, rcompare } from "semver";
import { NPM_REGISTRY, PACKAGE_NAME } from "../../shared/package-identity.mjs";
import { runCommand } from "../../shared/run-command.mjs";

/** Pick the newest of these versions that is older than the candidate. */
export function newestEarlierVersion(versions, candidate) {
  const [newest] = versions
    .filter((version) => lt(version, candidate))
    .sort(rcompare);
  if (newest === undefined)
    throw new Error(`No published release is older than ${candidate}.`);
  return newest;
}

/**
 * Ask npm which release consumers upgrade from, so publishing one needs no
 * change here. A tag alone does not count: its release may never be published.
 */
export function lastPublishedRelease(root, candidate) {
  const output = runCommand(
    "npm",
    [
      "view",
      PACKAGE_NAME,
      "versions",
      "--json",
      "--prefer-online",
      `--registry=${NPM_REGISTRY}`,
    ],
    { cwd: root, label: "Published release lookup" },
  );
  // npm prints a single version as a bare string.
  return newestEarlierVersion([JSON.parse(output)].flat(), candidate);
}
