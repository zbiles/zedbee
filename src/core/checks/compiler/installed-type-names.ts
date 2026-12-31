import { resolve } from "node:path";
import type { CapturedDependencies } from "../cache/captured-dependencies.js";

/** The packages TypeScript includes without an import, from each `@types`
 * folder. pnpm installs every one of them as a link to a folder. */
export function installedTypeNames(
  dependencies: CapturedDependencies,
  typeRoots: readonly string[],
): string[] {
  const names = typeRoots.flatMap((typeRoot) =>
    dependencies
      .directoryEntries(typeRoot)
      .filter(
        ({ name, type }) =>
          !name.startsWith(".") &&
          (type === "directory" ||
            (type === "symlink" &&
              dependencies.directoryExists(resolve(typeRoot, name)))),
      )
      .map(({ name }) => name),
  );
  return [...new Set(names)].sort();
}
