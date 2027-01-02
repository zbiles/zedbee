import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { exactVersion } from "../../plugins/swarm/scripts/download-cli.mjs";
import { readJson } from "../shared/json-file.mjs";
import { packageArchiveName } from "../shared/package-identity.mjs";
import { gitOutput } from "../shared/run-command.mjs";
import { verifyUpgradeEvidence } from "./release-evidence.mjs";
import {
  assertCleanReleaseCheckout,
  RELEASE_EVIDENCE,
  releaseArtifactIdentity,
} from "./release-identity.mjs";
import { lastPublishedRelease } from "./upgrade/last-release.mjs";

/** Check the tested archive and describe the tag that belongs to it. */
export function describeReleaseTag(root, directory) {
  assertCleanReleaseCheckout(root);
  const { version } = readJson(join(root, "package.json"));
  assert.ok(exactVersion(version), "Invalid release version.");
  const archive = resolve(directory, packageArchiveName(version));
  const verification = resolve(directory, RELEASE_EVIDENCE);
  for (const file of [archive, verification]) {
    assert.ok(lstatSync(file).isFile(), "Expected a regular release file.");
  }
  const identity = releaseArtifactIdentity(root, archive);
  const evidence = readJson(verification);
  verifyUpgradeEvidence(
    evidence,
    identity,
    lastPublishedRelease(root, version),
  );
  return {
    tag: `v${identity.version}`,
    commit: identity.commit,
    message:
      `Zedbee ${identity.version} archive SHA-256 ${identity.sha256}` +
      (evidence.runId === undefined ? "" : ` (run ${evidence.runId})`),
  };
}

export function verifyReleaseTag(root, { tag, commit, message }) {
  assert.equal(process.env.GITHUB_REF_NAME, tag);
  assert.equal(gitOutput(root, ["rev-list", "-n", "1", tag]), commit);
  assert.equal(
    gitOutput(root, [
      "for-each-ref",
      "--format=%(contents:subject)",
      `refs/tags/${tag}`,
    ]),
    message,
  );
}

export function createReleaseTag(root, { tag, commit, message }) {
  execFileSync(
    "git",
    ["tag", "--annotate", "--message", message, tag, commit],
    {
      cwd: root,
      stdio: "inherit",
    },
  );
}
