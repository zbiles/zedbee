import { lstat, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIMITS } from "../../shared/settings/limits.js";
import { TEMPORARY_FOLDERS } from "../../shared/temporary-folders.js";

const PREFIXES = Object.values(TEMPORARY_FOLDERS);

async function isAbandoned(path: string, now: number): Promise<boolean> {
  const metadata = await lstat(path);
  const isOwn =
    process.getuid === undefined || metadata.uid === process.getuid();
  return (
    metadata.isDirectory() &&
    isOwn &&
    now - metadata.mtimeMs > LIMITS.abandonedFolders.ageMs
  );
}

/**
 * Removes the folders, most holding copies of the code, that a killed scan left in the temporary folder.
 * It never fails a scan: whatever cannot be removed is left for the next one.
 */
export async function removeAbandonedFolders(now = Date.now()): Promise<void> {
  let names: readonly string[];
  try {
    names = await readdir(tmpdir());
  } catch {
    return;
  }
  let removed = 0;
  for (const name of names) {
    if (!PREFIXES.some((prefix) => name.startsWith(prefix))) continue;
    if (removed === LIMITS.abandonedFolders.perScan) return;
    const path = join(tmpdir(), name);
    try {
      if (!(await isAbandoned(path, now))) continue;
      await rm(path, { recursive: true, force: true });
      removed += 1;
    } catch {
      // Another scan may have removed it first.
    }
  }
}
