import { readContainedFile } from "../../../core/files/read-contained-file.js";
import type { SnapshotRegistry } from "../../../core/files/snapshot-registry.js";
import {
  isToolConfig,
  TEST_FILE_PATTERN,
  TEST_FOLDER_PATTERN,
} from "../../../core/checks/project/source-roles.js";
import {
  declaresVite,
  VITE_CONFIGS,
} from "../../../core/checks/project/vite-inputs.js";
import type { WorkspaceInspection } from "../../../core/project/types.js";
import { isRecord } from "../../../shared/is-record.js";
import { relativeToWorkspace } from "./package-entrypoints.js";

const TEST_FILE = new RegExp(TEST_FILE_PATTERN, "u");
const TEST_FOLDER = new RegExp(TEST_FOLDER_PATTERN, "u");
const EXPORTS = /^\s*export\b|\bmodule\.exports\b|\bexports\.\w/mu;

/** Workspace-relative files that test runners and other tools load themselves. */
export async function toolEntrypoints(
  workspace: WorkspaceInspection,
  registry: SnapshotRegistry,
): Promise<readonly string[]> {
  const hasVite = declaresVite(workspace);
  const entries: string[] = [];
  for (const source of workspace.sourceFiles) {
    const path = relativeToWorkspace(workspace, source);
    // The Vite rules choose which Vite configuration counts.
    if (hasVite && VITE_CONFIGS.some((name) => name === path)) continue;
    if (
      TEST_FILE.test(path) ||
      isToolConfig(path) ||
      // Some runners take every file in the folder. A test exports nothing,
      // while a helper does and must still be used by a test.
      (TEST_FOLDER.test(path) &&
        !EXPORTS.test(await readContainedFile(registry, source)))
    )
      entries.push(path);
  }
  return entries;
}

function commandWords(value: unknown): readonly string[] {
  if (typeof value === "string")
    return value
      .split(/[^\w@./-]+/u)
      .flatMap((word) => [word, word.slice(word.lastIndexOf("/") + 1)]);
  if (Array.isArray(value)) return value.flatMap(commandWords);
  return isRecord(value) ? Object.values(value).flatMap(commandWords) : [];
}

/** The words of every command a manifest's scripts run. */
export function scriptWords(manifest: Record<string, unknown>): Set<string> {
  return new Set(
    [manifest.scripts, manifest["lint-staged"]].flatMap(commandWords),
  );
}

/**
 * Declared packages that a script runs. Nothing is installed to tell which
 * commands a package has, so its own name or scope must appear.
 */
export function scriptPackages(
  workspace: WorkspaceInspection,
  words: ReadonlySet<string>,
): readonly string[] {
  return [
    ...(workspace.productionDependencies ?? []),
    ...(workspace.developmentDependencies ?? []),
  ].filter(
    (name) =>
      !name.startsWith("@types/") &&
      [name, ...name.replace("@", "").split("/")].some((part) =>
        words.has(part),
      ),
  );
}
