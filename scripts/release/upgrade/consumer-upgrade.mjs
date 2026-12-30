import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readJson, writeJson } from "../../shared/json-file.mjs";
import {
  INSTALLED_PACKAGE,
  PACKAGE_NAME,
} from "../../shared/package-identity.mjs";
import { commitThroughHook } from "./hook-commit.mjs";

/** Point the installed release at this checkout's build. */
function linkBuiltCandidate({ root, version, web, cli }) {
  writeFileSync(
    cli,
    // Like the real entry, export main and run only when started directly:
    // checkout/start.mjs imports this file.
    `import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { main } from ${JSON.stringify(pathToFileURL(join(root, "dist", "cli.js")).href)};
export { main };
if (realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)))
  process.exitCode = await main();
`,
  );
  // The build preflight runs before packing, against a representative
  // upgrade diff. The archive rehearsal uses npm-generated files.
  const manifestPath = join(web, "package.json");
  const lockPath = join(web, "package-lock.json");
  const manifest = readJson(manifestPath);
  const lock = readJson(lockPath);
  manifest.devDependencies[PACKAGE_NAME] = version;
  lock.packages[""].devDependencies[PACKAGE_NAME] = version;
  lock.packages[INSTALLED_PACKAGE].version = version;
  writeJson(manifestPath, manifest);
  writeJson(lockPath, lock);
}

/** Let npm upgrade to the packed candidate by its exact version. */
function installPackedCandidate(consumer) {
  const { root, version, archive, web, env, installed, run } = consumer;
  const integrity = run(
    process.execPath,
    [
      fileURLToPath(
        new URL("../install-candidate-from-registry.mjs", import.meta.url),
      ),
      root,
      archive,
    ],
    {
      cwd: web,
      env,
      label: "Install the exact version from the fixture registry",
    },
  ).trim();
  assert.equal(readJson(join(installed, "package.json")).version, version);
  assert.equal(
    readJson(join(web, "package.json")).devDependencies[PACKAGE_NAME],
    version,
  );
  const lock = readJson(join(web, "package-lock.json"));
  assert.equal(lock.packages[""].devDependencies[PACKAGE_NAME], version);
  assert.equal(lock.packages[INSTALLED_PACKAGE].integrity, integrity);
}

/** Move the project to the candidate and commit that upgrade. */
export function upgradeConsumer(consumer) {
  if (consumer.archive === undefined) linkBuiltCandidate(consumer);
  else installPackedCandidate(consumer);
  commitThroughHook(consumer, ["web/package.json", "web/package-lock.json"], {
    workspace: "web",
    healthySibling: "e2e",
  });
}
