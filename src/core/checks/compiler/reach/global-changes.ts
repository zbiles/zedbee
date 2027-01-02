import { LIMITS } from "#src/shared/settings/limits.js";
import { captureSnapshotRegistry } from "#src/core/files/capture-snapshot-registry.js";
import { readContainedFile } from "#src/core/files/read-contained-file.js";
import type { SnapshotRegistry } from "#src/core/files/snapshot-registry.js";
import { joinSnapshotReaders } from "#src/core/git/snapshot/work.js";
import type { InspectionContext } from "#src/core/checks/contract/adapter.js";
import { mayDeclareGlobals } from "./mentions.js";

const IMPORT = /\b(?:from|import|require)\s*\(?\s*(["'`][^"'`\r\n]*)/gu;

/** The file's imports in order, or undefined when it may declare globals. */
function moduleImports(path: string, text: string): string | undefined {
  if (mayDeclareGlobals(path, text)) return undefined;
  const imports = [...text.matchAll(IMPORT)].map(([, specifier]) => specifier!);
  return JSON.stringify([...new Set(imports)].sort());
}

async function readSource(
  registry: SnapshotRegistry,
  path: string,
): Promise<string> {
  // A missing file is like an empty module: it adds nothing.
  return registry.resolve(path)?.targetKind === "file"
    ? readContainedFile(registry, path, {
        maxBytes: LIMITS.compilerScope.sourceBytes,
      })
    : "export {};";
}

/**
 * Whether a source change could affect files that do not import it. A module
 * only does so by declaring globals, or by starting or ceasing to import a
 * file or package that does.
 */
export async function mayChangeGlobals(
  { baselineInspection, targetInspection }: InspectionContext,
  sourcePaths: ReadonlySet<string>,
): Promise<boolean> {
  const paths = [...sourcePaths];
  const [before, after] = await Promise.all(
    [baselineInspection, targetInspection].map(({ snapshotRoot }) =>
      captureSnapshotRegistry(snapshotRoot, paths),
    ),
  );
  const changesGlobals = async (path: string) => {
    const old = moduleImports(path, await readSource(before!, path));
    return (
      old === undefined ||
      old !== moduleImports(path, await readSource(after!, path))
    );
  };
  const batch = LIMITS.concurrency.fileReads;
  for (let start = 0; start < paths.length; start += batch) {
    const found = await joinSnapshotReaders(
      paths.slice(start, start + batch).map(changesGlobals),
    );
    if (found.includes(true)) return true;
  }
  return false;
}
