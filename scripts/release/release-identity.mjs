import { join } from "node:path";
import { sha256File } from "../shared/hash.mjs";
import { readJson } from "../shared/json-file.mjs";
import { gitOutput } from "../shared/run-command.mjs";

export const RELEASE_DIRECTORY = "release-artifacts";
export const RELEASE_EVIDENCE = "upgrade-verification.json";

export function releaseHead(root) {
  return gitOutput(root, ["rev-parse", "HEAD"], "Release commit identity");
}

/** The three facts that tie an archive to the commit it was built from. */
export function releaseArtifactIdentity(root, archivePath) {
  return {
    commit: releaseHead(root),
    version: readJson(join(root, "package.json")).version,
    sha256: sha256File(archivePath),
  };
}

export function assertCleanReleaseCheckout(root) {
  if (gitOutput(root, ["status", "--porcelain"], "Release checkout status"))
    throw new Error(
      "Commit the candidate before preparing or tagging the release.",
    );
}
