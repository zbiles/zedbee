import { ContainedFileSizeError } from "../../../core/project/open-contained-file.js";
import { readContainedFile } from "../../../core/project/read-contained-file.js";
import type { SnapshotRegistry } from "../../../core/project/snapshot-registry.js";
import { hasIgnoredDirectorySegment } from "../../../core/project/ignored-directories.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { InvalidUtf8Error } from "../../../shared/utf8.js";
import { SecretContentError, unsafeSecretFile } from "./content-error.js";

export interface SecretTextSource {
  readonly content: string;
  readonly reportPath: string;
  readonly identityPath: string;
}

function requireRegularFile(
  registry: SnapshotRegistry,
  repositoryPath: string,
): void {
  // A selected input is not permission to widen this consumer's inventory.
  const excluded = hasIgnoredDirectorySegment(repositoryPath);
  let entry;
  try {
    entry = excluded ? undefined : registry.resolve(repositoryPath);
  } catch {
    throw unsafeSecretFile(repositoryPath);
  }
  if (entry === undefined) {
    throw new SecretContentError({
      code: "SECRET_FILE_UNSAFE",
      message: "A changed file could not be read from the required snapshot.",
      path: repositoryPath,
      remediation:
        "Refresh the selected target snapshot and retry the scan. If it persists, run zedbee doctor.",
    });
  }
  if (entry.kind === "symlink" || entry.targetKind !== "file") {
    throw unsafeSecretFile(repositoryPath);
  }
}

async function readText(
  registry: SnapshotRegistry,
  repositoryPath: string,
): Promise<string> {
  try {
    return await readContainedFile(registry, repositoryPath, {
      maxBytes: LIMITS.secrets.fileBytes,
      requireValidUtf8: true,
    });
  } catch (error) {
    if (error instanceof InvalidUtf8Error) {
      throw new SecretContentError({
        code: "SECRET_FILE_INVALID_UTF8",
        message:
          "A changed file is not valid UTF-8 and cannot be scanned safely.",
        path: repositoryPath,
        remediation:
          "Convert the selected target file to valid UTF-8 text and retry.",
      });
    }
    if (!(error instanceof ContainedFileSizeError)) throw error;
    throw new SecretContentError({
      code: "SECRET_FILE_TOO_LARGE",
      message: "A changed text file exceeds the 1 MiB secrets-scanning limit.",
      path: repositoryPath,
      remediation:
        "Reduce this text file to at most 1 MiB, or intentionally exclude its path from the secrets check with exclusions, then retry.",
    });
  }
}

/** One text to scan, or undefined when it is binary. */
export async function readTextSource(
  registry: SnapshotRegistry,
  repositoryPath: string,
  identityPath: string,
  binary: boolean,
): Promise<SecretTextSource | undefined> {
  requireRegularFile(registry, repositoryPath);
  // Git classifies the complete blob while materializing each snapshot. Use
  // that result before the text size limit, including binary baselines and
  // files too large for the optional immutable source capture.
  if (binary) return undefined;
  const content = await readText(registry, repositoryPath);
  if (content.includes("\u0000")) return undefined;
  return Object.freeze({ content, reportPath: repositoryPath, identityPath });
}
