import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { readJson } from "../../scripts/shared/json-file.mjs";
import {
  importBuilt,
  importObservationCache,
} from "../support/built-modules.mjs";

async function packageDigest(root) {
  const hash = createHash("sha256");
  const files = (await readdir(join(root, "dist"), { recursive: true })).sort();
  for (const file of files) {
    try {
      const data = await readFile(join(root, "dist", file));
      hash.update(file);
      hash.update(data);
    } catch (error) {
      if (error.code !== "EISDIR") throw error;
    }
  }
  hash.update(await readFile(join(root, "package.json")));
  return hash.digest("hex");
}

/** Load the parts of one installed or built package that the scans need. */
export async function loadImplementation(root) {
  const { runScan } = await importBuilt(
    root,
    "features/scan/domain/run-scan.js",
  );
  const { createLocalAnalyzerExecutor } = await importBuilt(
    root,
    "features/check-engine/data/runner/executor.js",
  );
  const { ObservationCacheStore } = await importObservationCache(root);
  return {
    runScan,
    createLocalAnalyzerExecutor,
    ObservationCacheStore,
    metadata: {
      version: readJson(join(root, "package.json")).version,
      hash: await packageDigest(root),
    },
  };
}
