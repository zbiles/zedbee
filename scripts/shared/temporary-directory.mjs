import { lstatSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

/** Delete a directory only if it is one these tools created with this prefix. */
function removeTemporaryDirectory(path, prefix) {
  const canonicalPath = realpathSync(path);
  if (
    dirname(canonicalPath) !== realpathSync(tmpdir()) ||
    !basename(canonicalPath).startsWith(prefix) ||
    !lstatSync(canonicalPath).isDirectory()
  )
    throw new Error(`Refused to clean an invalid ${prefix} directory.`);
  rmSync(canonicalPath, { recursive: true, force: false });
}

/** Lend a new temporary directory to synchronous work, then delete it. */
export function withTemporaryDirectory(prefix, use) {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  try {
    return use(directory);
  } finally {
    removeTemporaryDirectory(directory, prefix);
  }
}

/** The same loan for work that returns a promise. */
export async function withTemporaryDirectoryAsync(prefix, use) {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  try {
    return await use(directory);
  } finally {
    removeTemporaryDirectory(directory, prefix);
  }
}
