import { LIMITS } from "../../../shared/settings/limits.js";
import { sha256Hex } from "../../../shared/sha256.js";
import { hashIdentityFiles } from "./file-hashes.js";
import { hashFilesInWorkers } from "./identity-parallel.js";
import { InstalledFiles } from "./installed-files.js";

function hashHere(
  installation: InstalledFiles,
  paths: readonly string[],
): readonly string[] {
  const { hashes, observed } = hashIdentityFiles(
    paths,
    new BigInt64Array(new SharedArrayBuffer(8)),
  );
  installation.observe(observed);
  return hashes;
}

/** One digest over every installed file and where each dependency resolves. */
export async function installedContentIdentityInWorker(
  root: string,
  tree: string,
): Promise<string> {
  const installation = new InstalledFiles(root, tree);
  const { files, links } = installation;
  const paths = files.map(({ path }) => path);
  // Four thread startups are only worthwhile once there is enough file I/O.
  // Small installations stay on this metadata worker, never on the CLI thread.
  const hashes =
    paths.length < LIMITS.service.parallelHashingFiles
      ? hashHere(installation, paths)
      : await hashFilesInWorkers(paths, new SharedArrayBuffer(8));
  installation.assertUnchanged(hashes);
  const records = [
    ...links.map(({ packageRoot, name, resolved }) =>
      JSON.stringify([packageRoot, name, resolved ?? null]),
    ),
    ...files.map(({ label }, index) => JSON.stringify([label, hashes[index]])),
  ];
  return sha256Hex(JSON.stringify(records.sort()));
}
