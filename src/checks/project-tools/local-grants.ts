import { createHash } from "node:crypto";
import { GitClient } from "../../git/client.js";

/**
 * Consent to run a project's own tools, kept in the repository's local Git
 * configuration so that it is never tracked, shared or inherited.
 */

export const GRANTED = "v1";

/** Names a project within a repository without storing its path. */
export function grantDigest(trustRoot: string, projectRoot: string): string {
  return createHash("sha256")
    .update(`${trustRoot}\0${projectRoot}`, "utf8")
    .digest("hex");
}

export async function readLocalGrant(
  repositoryRoot: string,
  key: string,
): Promise<string | undefined> {
  const result = await new GitClient(repositoryRoot).tryRun([
    "config",
    "--local",
    "--no-includes",
    "--get",
    key,
  ]);
  if (result.exitCode !== 0) return undefined;
  const value = result.stdout.trim();
  return value === "" ? undefined : value;
}

export async function writeLocalGrant(
  repositoryRoot: string,
  key: string,
  value: string,
): Promise<void> {
  await new GitClient(repositoryRoot).run(["config", "--local", key, value]);
}

/** Removes every value of a key. False when Git could not remove it. */
export async function removeLocalGrant(
  repositoryRoot: string,
  key: string,
): Promise<boolean> {
  const result = await new GitClient(repositoryRoot).tryRun([
    "config",
    "--local",
    "--unset-all",
    key,
  ]);
  // Git returns 5 when the key is already absent.
  return result.exitCode === 0 || result.exitCode === 5;
}
