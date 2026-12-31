import { captureSnapshotRegistry } from "../../../core/files/capture-snapshot-registry.js";
import { readContainedFile } from "../../../core/files/read-contained-file.js";
import { canonicalizeSnapshotRoot } from "../../../core/files/snapshot-root.js";
import { LIMITS } from "../../../shared/settings/limits.js";

/** The working files whose text differs from the staged text given for them. */
export async function changedWorkingSources(
  repositoryRoot: string,
  staged: ReadonlyMap<string, string>,
): Promise<ReadonlyMap<string, string>> {
  const root = await canonicalizeSnapshotRoot(repositoryRoot);
  const changed = new Map<string, string>();
  for (const [file, stagedSource] of staged) {
    const source = await readWorkingSource(root, file);
    if (source !== undefined && source !== stagedSource)
      changed.set(file, source);
  }
  return changed;
}

async function readWorkingSource(
  root: string,
  file: string,
): Promise<string | undefined> {
  try {
    const registry = await captureSnapshotRegistry(root, [file]);
    return await readContainedFile(registry, file, {
      maxBytes: LIMITS.fixes.fileBytes,
      requireValidUtf8: true,
    });
  } catch {
    // Building the preview reads the file again and reports why it cannot.
    return undefined;
  }
}
