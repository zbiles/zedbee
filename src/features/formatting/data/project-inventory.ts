import { relativeRepositoryPath } from "#src/shared/repository-path.js";
import { LIMITS } from "#src/shared/settings/limits.js";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { compareCodeUnits } from "#src/shared/compare.js";
import { isGeneratedLockfile } from "#src/core/checks/applicability/formatting-paths.js";

interface ProjectFormattingInventory {
  readonly files: readonly string[];
  readonly truncated: boolean;
}

/**
 * Builds one deterministic, repository-wide regular-file inventory. The
 * limit is shared by every directory; reaching it never masquerades as a
 * complete inventory.
 */
export async function collectProjectFormattingInventory(
  root: string,
  maxFiles = LIMITS.projectPrettier.inventoryFiles,
): Promise<ProjectFormattingInventory> {
  if (!Number.isSafeInteger(maxFiles) || maxFiles <= 0) {
    throw new TypeError("Expected a positive safe inventory limit");
  }
  const files: string[] = [];
  let truncated = false;

  const visit = async (directory: string): Promise<void> => {
    if (truncated) return;
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => compareCodeUnits(left.name, right.name));
    for (const entry of entries) {
      if (entry.name === "node_modules") continue;
      const fullPath = join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(fullPath);
      } else if (entry.isFile()) {
        const repositoryPath = relativeRepositoryPath(root, fullPath);
        if (!isGeneratedLockfile(repositoryPath)) {
          if (files.length === maxFiles) {
            truncated = true;
            return;
          }
          files.push(repositoryPath);
        }
      }
      if (truncated) return;
    }
  };

  await visit(root);
  return Object.freeze({ files: Object.freeze(files), truncated });
}
