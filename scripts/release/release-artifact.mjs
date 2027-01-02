import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { npmPack } from "../packaging/npm-pack.mjs";
import { refreshPackManifests } from "../packaging/pack-manifests.mjs";
import { releaseArtifactFilename } from "../packaging/pack-output.mjs";
import { assertCanonicalPackedContents } from "../packaging/package-contents.mjs";
import { readJson, writeJson } from "../shared/json-file.mjs";
import { runCommand } from "../shared/run-command.mjs";
import { withTemporaryDirectory } from "../shared/temporary-directory.mjs";
import { smokeInstalledPackage } from "./installed-package-smoke.mjs";
import {
  assertCleanReleaseCheckout,
  RELEASE_DIRECTORY,
  RELEASE_EVIDENCE,
  releaseArtifactIdentity,
  releaseHead,
} from "./release-identity.mjs";
import { lastPublishedRelease } from "./upgrade/last-release.mjs";
import { smokeConsumerUpgrade } from "./upgrade/consumer-upgrades.mjs";

function assertNoExistingCandidate(root) {
  const directory = join(root, RELEASE_DIRECTORY);
  if (
    existsSync(directory) &&
    (!lstatSync(directory).isDirectory() || readdirSync(directory).length !== 0)
  )
    throw new Error(
      "The release artifact directory already contains a candidate.",
    );
}

function packReleaseArchive(root, manifest, scratch) {
  runCommand(
    process.execPath,
    [join(root, "scripts", "check-package-contents.mjs")],
    { cwd: root, label: "Release package contents" },
  );
  refreshPackManifests(root);
  const output = npmPack({
    cwd: root,
    cache: join(scratch, "npm-cache"),
    destination: scratch,
    label: "Release artifact packing",
  });
  assertCanonicalPackedContents(root, output);
  const filename = releaseArtifactFilename(output, manifest);
  const archive = join(scratch, filename);
  if (!lstatSync(archive).isFile())
    throw new Error("Expected a regular npm archive.");
  return { filename, archive };
}

/** Pack the checkout, then rehearse new installations and an upgrade with it. */
function packAndSmokeTest(root, manifest, scratch) {
  const { version } = manifest;
  const upgradedFrom = lastPublishedRelease(root, version);
  const upgrade = { root, version, previous: upgradedFrom, run: runCommand };
  smokeConsumerUpgrade({ ...upgrade, scratch });
  const { filename, archive } = packReleaseArchive(root, manifest, scratch);
  smokeInstalledPackage(archive, manifest);
  const installedSmoke = join(scratch, "installed");
  mkdirSync(installedSmoke);
  smokeConsumerUpgrade({
    ...upgrade,
    scratch: installedSmoke,
    cache: join(scratch, "consumer-npm-cache"),
    archive,
  });
  return { filename, archive, upgradedFrom };
}

function hostedRun() {
  const runId = process.env.GITHUB_RUN_ID;
  return process.env.GITHUB_ACTIONS === "true" && /^[0-9]+$/u.test(runId ?? "")
    ? { runId }
    : {};
}

/** Put the archive and its evidence in place together, or not at all. */
function promoteCandidate(root, candidate) {
  const { filename, archive, identity, upgradedFrom } = candidate;
  const artifactDirectory = join(root, RELEASE_DIRECTORY);
  const promotion = mkdtempSync(join(root, `${RELEASE_DIRECTORY}-pending-`));
  try {
    copyFileSync(archive, join(promotion, filename));
    writeJson(join(promotion, RELEASE_EVIDENCE), {
      ...identity,
      upgradedFrom,
      ...hostedRun(),
    });
    if (existsSync(artifactDirectory)) rmdirSync(artifactDirectory);
    renameSync(promotion, artifactDirectory);
  } finally {
    rmSync(promotion, { recursive: true, force: true });
  }
}

/** Run every packaging and installation check without keeping an archive. */
export function smokeTestRelease(cwd) {
  const root = realpathSync(cwd);
  const manifest = readJson(join(root, "package.json"));
  return withTemporaryDirectory(
    "zedbee-release-smoke-",
    (scratch) => packAndSmokeTest(root, manifest, scratch).filename,
  );
}

/** Leave one tested archive and its evidence in the release directory. */
export function prepareReleaseArtifact(cwd) {
  const root = realpathSync(cwd);
  assertCleanReleaseCheckout(root);
  assertNoExistingCandidate(root);
  const manifest = readJson(join(root, "package.json"));
  const startingCommit = releaseHead(root);
  return withTemporaryDirectory("zedbee-release-smoke-", (scratch) => {
    const tested = packAndSmokeTest(root, manifest, scratch);
    assertCleanReleaseCheckout(root);
    const identity = releaseArtifactIdentity(root, tested.archive);
    if (
      identity.commit !== startingCommit ||
      identity.version !== manifest.version
    )
      throw new Error("The release checkout changed during verification.");
    promoteCandidate(root, { ...tested, identity });
    return tested.filename;
  });
}
