import { basename } from "node:path";
import {
  PACKAGE_NAME,
  packageArchiveName,
} from "../shared/package-identity.mjs";
import { BUNDLED_PACKAGE_NAMES } from "./bundled-inventory.mjs";

export function assertPackMetadata(packOutput, expectedVersion) {
  const parsed = JSON.parse(packOutput);
  const record = parsed[0];
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 1 ||
    record?.name !== PACKAGE_NAME ||
    record?.version !== expectedVersion
  ) {
    throw new Error("Package identity does not match the release manifest.");
  }
  if (
    !Array.isArray(record.bundled) ||
    JSON.stringify([...record.bundled].sort()) !==
      JSON.stringify(BUNDLED_PACKAGE_NAMES)
  ) {
    throw new Error(
      "Package bundled dependencies must match the reviewed managed engine inventory.",
    );
  }
  const cli = Array.isArray(record.files)
    ? record.files.find((file) => file?.path === "dist/cli.js")
    : undefined;
  if (
    process.platform !== "win32" &&
    (typeof cli?.mode !== "number" ||
      !Number.isInteger(cli.mode) ||
      (cli.mode & 0o111) === 0)
  ) {
    throw new Error("Package CLI entrypoint must be executable.");
  }
}

export function packageFilePaths(packOutput) {
  const parsed = JSON.parse(packOutput);
  if (!Array.isArray(parsed) || !Array.isArray(parsed[0]?.files)) {
    throw new Error("npm pack returned invalid JSON");
  }
  return parsed[0].files
    .map((file) => file?.path)
    .filter((path) => typeof path === "string");
}

/** The archive name npm reported, once it matches the release manifest. */
export function releaseArtifactFilename(packOutput, manifest) {
  let parsed;
  try {
    parsed = JSON.parse(packOutput);
  } catch {
    throw new Error("npm did not describe a valid release artifact.");
  }
  const record =
    Array.isArray(parsed) && parsed.length === 1 ? parsed[0] : null;
  const expected = packageArchiveName(manifest.version);
  if (
    manifest.name !== PACKAGE_NAME ||
    typeof manifest.version !== "string" ||
    record?.name !== manifest.name ||
    record?.version !== manifest.version ||
    record?.filename !== expected ||
    basename(record.filename ?? "") !== record.filename
  ) {
    throw new Error(
      "npm did not produce the canonical Zedbee release artifact.",
    );
  }
  return record.filename;
}
