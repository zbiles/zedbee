import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { commandInvocation } from "../shared/command-invocation.mjs";
import { readJson, writeJson } from "../shared/json-file.mjs";
import { withTemporaryDirectory } from "../shared/temporary-directory.mjs";
import { findProductionDependencies } from "./production-dependencies.mjs";

export function productionAuditInputs(manifest, lockfile) {
  const auditManifest = structuredClone(manifest);
  const auditLockfile = structuredClone(lockfile);
  const vendors = manifest.vendoredDependencies ?? {};
  for (const root of [auditManifest, auditLockfile.packages[""]]) {
    root.dependencies = { ...root.dependencies, ...vendors };
    for (const name of Object.keys(vendors))
      delete root.devDependencies?.[name];
  }
  // npm audits lockfile classification, not the published file inventory.
  // Mark shipped build-time tools and their runtime closure as production in
  // an isolated audit copy; test-only dependencies remain excluded.
  for (const { packagePath } of findProductionDependencies(auditLockfile)) {
    delete auditLockfile.packages[packagePath].dev;
    delete auditLockfile.packages[packagePath].devOptional;
  }
  return { manifest: auditManifest, lockfile: auditLockfile };
}

/** Run npm audit on an isolated copy of the manifests; return its status. */
export function auditProductionDependencies(root, npmArguments) {
  const inputs = productionAuditInputs(
    readJson(join(root, "package.json")),
    readJson(join(root, "package-lock.json")),
  );
  return withTemporaryDirectory("zedbee-production-audit-", (scratch) => {
    writeJson(join(scratch, "package.json"), inputs.manifest);
    writeJson(join(scratch, "package-lock.json"), inputs.lockfile);
    const invocation = commandInvocation("npm", [
      "audit",
      "--omit=dev",
      "--ignore-scripts",
      "--audit-level=high",
      ...npmArguments,
    ]);
    const result = spawnSync(invocation.executable, invocation.args, {
      cwd: scratch,
      stdio: "inherit",
      env: { ...process.env, npm_config_cache: join(scratch, "npm-cache") },
    });
    if (result.error) throw result.error;
    return result.status ?? 1;
  });
}
