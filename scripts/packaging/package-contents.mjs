import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { generateManagedHooks } from "../build/managed-react-hooks.mjs";
import { readJson } from "../shared/json-file.mjs";
import { PACKAGE_LICENSE } from "../shared/package-identity.mjs";
import { withTemporaryDirectory } from "../shared/temporary-directory.mjs";
import {
  assertBundledDependencyLock,
  assertBundledPackagesInstalled,
} from "./bundled-inventory.mjs";
import { npmPack } from "./npm-pack.mjs";
import { refreshPackManifests } from "./pack-manifests.mjs";
import { assertPackMetadata, packageFilePaths } from "./pack-output.mjs";
import {
  assertAllowedPackageFiles,
  assertRequiredPackageFiles,
  isSourceModule,
  REVIEWED_OVERRIDE_TEXTS,
} from "./package-allowlist.mjs";
import { assertVendoredDependencyLock } from "./vendored-inventory.mjs";

function sourceModulePaths(root) {
  const paths = [];
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(path);
      } else if (entry.isFile() && isSourceModule(entry.name)) {
        paths.push(relative(root, path).replaceAll("\\", "/"));
      } else if (entry.isSymbolicLink()) {
        throw new Error("Source modules must not contain symbolic links.");
      }
    }
  };
  visit(join(root, "src"));
  return paths.sort();
}

/** Apply the same strict allowlist to the checked pack and the release archive. */
export function assertCanonicalPackedContents(root, packOutput) {
  const paths = packageFilePaths(packOutput);
  assertRequiredPackageFiles(paths);
  assertAllowedPackageFiles(paths, {
    sourcePaths: sourceModulePaths(root),
    reviewedOverridePaths: REVIEWED_OVERRIDE_TEXTS,
  });
}

function assertCurrentTelemetryCatalog(root) {
  const catalog = spawnSync(
    process.execPath,
    [resolve(root, "scripts/generate-telemetry-catalog.mjs"), "--check"],
    { cwd: root, stdio: "inherit" },
  );
  if (catalog.error || catalog.status !== 0)
    throw new Error(
      "Telemetry finding catalog must match the bundled analyzers before packaging.",
    );
}

function packForInspection(root, scratch) {
  const destination = join(scratch, "artifacts");
  mkdirSync(destination);
  refreshPackManifests(root);
  const output = npmPack({
    cwd: root,
    directory: root,
    cache: join(scratch, "npm-cache"),
    destination,
    label: `npm pack for ${root}`,
  });
  const filename = JSON.parse(output)[0]?.filename;
  if (
    typeof filename !== "string" ||
    basename(filename) !== filename ||
    !statSync(resolve(destination, filename)).isFile()
  ) {
    throw new Error(`npm pack did not create a safe artifact for ${root}`);
  }
  return output;
}

/** Pack the built checkout and verify every file, pin, and declared license. */
export function checkPackageContents(root) {
  withTemporaryDirectory("zedbee-package-check-", (scratch) => {
    generateManagedHooks(root, false);
    assertCurrentTelemetryCatalog(root);
    const output = packForInspection(root, scratch);
    assertCanonicalPackedContents(root, output);
    const manifest = readJson(resolve(root, "package.json"));
    const lockfile = readJson(resolve(root, "package-lock.json"));
    assertBundledDependencyLock(manifest, lockfile);
    assertVendoredDependencyLock(manifest, lockfile);
    assertBundledPackagesInstalled(root);
    assertPackMetadata(output, manifest.version);
    if (manifest.license !== PACKAGE_LICENSE)
      throw new Error(`Core package must declare ${PACKAGE_LICENSE}.`);
  });
}
