import { createHash } from "node:crypto";
import { mkdtemp, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stderr } from "node:process";
import { pathToFileURL } from "node:url";

export const MAX_RELEASE_BYTES = 64 * 1024 * 1024;
// Only fixed messages created by this helper may be shown as failure causes.
class CliDownloadError extends Error {}

// Exported for release tooling and the standalone Action.
export function exactVersion(value) {
  return (
    typeof value === "string" &&
    value.length <= 128 &&
    /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*)?$/u.test(
      value,
    )
  );
}
export function validatePinnedRelease(metadata) {
  if (
    !metadata ||
    typeof metadata.version !== "string" ||
    typeof metadata.sha256 !== "string" ||
    !exactVersion(metadata.version) ||
    metadata.url !==
      `https://registry.npmjs.org/zedbee/-/zedbee-${metadata.version}.tgz` ||
    !/^[a-f0-9]{64}$/.test(metadata.sha256)
  )
    throw new CliDownloadError("Invalid pinned CLI release.");
}
export async function downloadCli({
  fetchRelease = fetch,
  release,
  temporaryRoot = tmpdir(),
} = {}) {
  const metadata =
    release ??
    JSON.parse(
      await readFile(
        new URL("../references/cli-release.json", import.meta.url),
        "utf8",
      ),
    );
  validatePinnedRelease(metadata);
  const response = await fetchRelease(metadata.url, {
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok || !response.body)
    throw new CliDownloadError("CLI release download failed.");
  const announcedSize = Number(response.headers.get("content-length"));
  if (announcedSize > MAX_RELEASE_BYTES) {
    await response.body.cancel();
    throw new CliDownloadError("CLI release is too large.");
  }
  const directory = await mkdtemp(
    join(temporaryRoot, "zedbee-plugin-release-"),
  );
  const tarball = join(directory, `zedbee-${metadata.version}.tgz`);
  let complete = false;
  let verifiedIntegrity;
  try {
    const handle = await open(tarball, "wx", 0o600);
    try {
      const hash = createHash("sha256");
      const integrity = createHash("sha512");
      let bytes = 0;
      for await (const chunk of response.body) {
        bytes += chunk.byteLength;
        if (bytes > MAX_RELEASE_BYTES)
          throw new CliDownloadError("CLI release is too large.");
        hash.update(chunk);
        integrity.update(chunk);
        await handle.writeFile(chunk);
      }
      if (hash.digest("hex") !== metadata.sha256)
        throw new CliDownloadError("CLI release checksum did not match.");
      verifiedIntegrity = `sha512-${integrity.digest("base64")}`;
      await handle.sync();
    } finally {
      await handle.close();
    }
    complete = true;
    return {
      version: metadata.version,
      package: `zedbee@${metadata.version}`,
      url: metadata.url,
      integrity: verifiedIntegrity,
      tarball,
      directory,
    };
  } finally {
    if (!complete) await rm(directory, { recursive: true, force: true });
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(JSON.stringify(await downloadCli()));
  } catch (error) {
    console.error(
      "Swarm could not obtain the verified CLI release. No unverified artifact was retained.",
    );
    if (error instanceof CliDownloadError)
      stderr.write(`Cause: ${error.message}\n`);
    process.exitCode = 2;
  }
}
