import { constants, copyFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { sha256File } from "../shared/hash.mjs";
import { readJson, writeJson } from "../shared/json-file.mjs";
import {
  PACKAGE_NAME,
  packageArchiveName,
} from "../shared/package-identity.mjs";
import { runCommand } from "../shared/run-command.mjs";
import { withTemporaryDirectory } from "../shared/temporary-directory.mjs";
import { npmPack } from "./npm-pack.mjs";
import { assertCanonicalPackedContents } from "./package-contents.mjs";

export function previewVersion(beta, revision) {
  if (
    !/^\d+\.\d+\.\d+-beta\.(?:0|[1-9]\d*)$/.test(beta) ||
    !/^[0-9a-f]{40}$/.test(revision)
  )
    throw new Error(
      "Expected an exact beta version and full Git SHA-1 revision.",
    );
  return `${beta}.preview.g${revision}`;
}

function run(command, args, cwd) {
  return runCommand(command, args, {
    cwd,
    label: `${command} ${args[0]}`,
    stderr: "inherit",
  }).trim();
}

function assertReviewedCheckout(root, revision) {
  if (run("git", ["status", "--porcelain", "--untracked-files=all"], root))
    throw new Error(
      "Preview packaging requires a clean checkout of the reviewed commit.",
    );
  if (run("git", ["rev-parse", "HEAD"], root) !== revision)
    throw new Error("HEAD changed during preview packaging.");
}

/** Everything in the package except the manifest, which gets a new version. */
function payloadFiles(record) {
  return record.files.filter((file) => file.path !== "package.json");
}

function extract(archive, destination) {
  run("tar", ["-xzf", archive, "-C", destination], destination);
  return join(destination, "package");
}

function repackWithVersion({ staged, version, destination }) {
  const path = join(staged, "package.json");
  const manifest = readJson(path);
  if (manifest.name !== PACKAGE_NAME)
    throw new Error("Unexpected package identity.");
  writeJson(path, { ...manifest, version });
  const [record] = JSON.parse(
    npmPack({ cwd: staged, destination, stderr: "inherit" }),
  );
  if (
    record?.name !== PACKAGE_NAME ||
    record?.version !== version ||
    record?.filename !== packageArchiveName(version)
  )
    throw new Error("Unexpected preview package identity.");
  return record;
}

/** The preview must hold the reviewed files byte for byte. */
function assertSamePayload({ original, preview, hashes, verified }) {
  if (
    JSON.stringify(payloadFiles(original)) !==
      JSON.stringify(payloadFiles(preview)) ||
    JSON.stringify(original.bundled) !== JSON.stringify(preview.bundled)
  )
    throw new Error(
      "Preview package file list or bundled dependencies changed.",
    );
  for (const { path } of payloadFiles(preview))
    if (sha256File(join(verified, path)) !== hashes.get(path))
      throw new Error(`Preview package content changed: ${path}`);
}

/** Pack HEAD under a version that names its commit, and return the archive. */
export function packPreview({ root, beta, destination }) {
  const revision = run("git", ["rev-parse", "--verify", "HEAD^{commit}"], root);
  const version = previewVersion(beta, revision);
  assertReviewedCheckout(root, revision);
  return withTemporaryDirectory("zedbee-preview-", (scratch) => {
    run("npm", ["run", "prepack"], root);
    assertReviewedCheckout(root, revision);
    const packedOutput = npmPack({
      cwd: root,
      destination: scratch,
      stderr: "inherit",
    });
    assertCanonicalPackedContents(root, packedOutput);
    const [original] = JSON.parse(packedOutput);
    assertReviewedCheckout(root, revision);
    const staged = extract(join(scratch, original.filename), scratch);
    const hashes = new Map(
      payloadFiles(original).map(({ path }) => [
        path,
        sha256File(join(staged, path)),
      ]),
    );
    const preview = repackWithVersion({
      staged,
      version,
      destination: scratch,
    });
    const archive = join(scratch, preview.filename);
    const verification = join(scratch, "verified");
    mkdirSync(verification);
    const verified = extract(archive, verification);
    assertSamePayload({ original, preview, hashes, verified });
    assertReviewedCheckout(root, revision);
    const output = join(resolve(destination), preview.filename);
    copyFileSync(archive, output, constants.COPYFILE_EXCL);
    return output;
  });
}
