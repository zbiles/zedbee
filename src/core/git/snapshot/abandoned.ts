import { lstat, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIMITS } from "../../../shared/settings/limits.js";
import { SNAPSHOT_PREFIX, validateSnapshotPath } from "./path.js";

async function isAbandoned(path: string, now: number): Promise<boolean> {
  const metadata = await lstat(path);
  const isOwn =
    process.getuid === undefined || metadata.uid === process.getuid();
  return (
    metadata.isDirectory() &&
    isOwn &&
    now - metadata.mtimeMs > LIMITS.abandonedSnapshots.ageMs
  );
}

/**
 * Removes copies of the code that a killed scan left in the temporary folder.
 * It never fails a scan: whatever cannot be removed is left for the next one.
 */
export async function removeAbandonedSnapshots(
  now = Date.now(),
): Promise<void> {
  let names: readonly string[];
  try {
    names = await readdir(tmpdir());
  } catch {
    return;
  }
  let removed = 0;
  for (const name of names) {
    if (!name.startsWith(SNAPSHOT_PREFIX)) continue;
    if (removed === LIMITS.abandonedSnapshots.perScan) return;
    const path = join(tmpdir(), name);
    try {
      if (!(await isAbandoned(path, now))) continue;
      await rm(await validateSnapshotPath(path), {
        recursive: true,
        force: true,
      });
      removed += 1;
    } catch {
      // Another scan may have removed it first.
    }
  }
}
