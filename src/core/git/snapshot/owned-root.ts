import { TEMPORARY_FOLDERS } from "../../../shared/temporary-folders.js";
import { isFileNotFound } from "../../../shared/path-errors.js";
import { lstat, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SnapshotConstructionCleanupError,
  safeConstructionError,
} from "./construction-error.js";
import { verifyDirectory } from "./contained-path.js";
import {
  SnapshotError,
  type ValidatedSnapshotPath,
  validateSnapshotPath,
} from "./path.js";

async function createCanonicalSnapshotParent(): Promise<ValidatedSnapshotPath> {
  const temporaryParent = await mkdtemp(
    join(tmpdir(), TEMPORARY_FOLDERS.snapshot),
  );
  try {
    return await validateSnapshotPath(await realpath(temporaryParent));
  } catch (error) {
    await rm(temporaryParent, { recursive: true, force: true }).catch(
      () => undefined,
    );
    throw error;
  }
}

export interface OwnedSnapshotRoot {
  canonicalParent: ValidatedSnapshotPath;
  baselineDir: string;
  targetDir: string;
  cleanup(): Promise<void>;
}

export async function createOwnedSnapshotRoot(): Promise<OwnedSnapshotRoot> {
  const canonicalParent = await createCanonicalSnapshotParent();
  const baselineDir = join(canonicalParent, "baseline");
  const targetDir = join(canonicalParent, "target");
  let cleaned = false;
  const root: OwnedSnapshotRoot = {
    canonicalParent,
    baselineDir,
    targetDir,
    async cleanup() {
      if (cleaned) return;
      try {
        await lstat(canonicalParent);
      } catch (error) {
        if (isFileNotFound(error)) {
          cleaned = true;
          return;
        }
        throw error;
      }
      const validatedParent = await validateSnapshotPath(canonicalParent);
      if (validatedParent !== canonicalParent) {
        throw new SnapshotError(
          "INVALID_TEMP_PATH",
          "Zedbee refused to clean a temporary path whose identity changed.",
        );
      }
      await rm(canonicalParent, { recursive: true, force: false });
      cleaned = true;
    },
  };
  try {
    await mkdir(baselineDir, { mode: 0o700 });
    await mkdir(targetDir, { mode: 0o700 });
    await verifyDirectory(baselineDir);
    await verifyDirectory(targetDir);
    return root;
  } catch (error) {
    return cleanupConstructionFailure(root, error);
  }
}

export async function cleanupConstructionFailure(
  root: OwnedSnapshotRoot,
  error: unknown,
): Promise<never> {
  try {
    await root.cleanup();
  } catch {
    let temporaryPath: ValidatedSnapshotPath | undefined;
    try {
      temporaryPath = await validateSnapshotPath(root.canonicalParent);
    } catch {
      // Changed or inaccessible identities are intentionally unreportable.
    }
    throw new SnapshotConstructionCleanupError(
      safeConstructionError(error),
      temporaryPath,
    );
  }
  throw error;
}
