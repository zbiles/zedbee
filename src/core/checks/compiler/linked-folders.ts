import { dirname, relative, resolve } from "node:path";
import type { SnapshotRegistry } from "../../files/snapshot-registry.js";
import { isContainedPath } from "../../../shared/repository-path.js";

/**
 * Folders that are committed as links to other folders. TypeScript names a file
 * by the path that led to it, but the captured files only have real paths.
 */
export class LinkedFolders {
  constructor(
    /** Real folders by the absolute path of their link. */
    readonly targets: ReadonlyMap<string, string> = new Map(),
  ) {}

  /** The path without links. Takes and returns absolute paths. */
  realPath(path: string): string {
    if (this.targets.size === 0) return path;
    let real = path;
    let folder = path;
    for (;;) {
      const target = this.targets.get(folder);
      if (target !== undefined) {
        // The target can contain links too.
        real = target + real.slice(folder.length);
        folder = real;
        continue;
      }
      const parent = dirname(folder);
      if (parent === folder) return real;
      folder = parent;
    }
  }

  /** Also follows the same links below another copy of the folder `from`. */
  alsoBelow(from: string, to: string): LinkedFolders {
    const moved = (path: string) => resolve(to, relative(from, path));
    return new LinkedFolders(
      new Map(
        [...this.targets].flatMap(([link, target]) => [
          [link, target],
          [moved(link), moved(target)],
        ]),
      ),
    );
  }
}

/** Leaves out links above `exceptAbove`, whose files are captured separately. */
export function findLinkedFolders(
  registry: SnapshotRegistry,
  exceptAbove: string | undefined,
): LinkedFolders {
  return new LinkedFolders(
    new Map(
      registry
        .entries()
        .filter(
          ({ kind, targetKind, absolutePath }) =>
            kind === "symlink" &&
            targetKind === "directory" &&
            (exceptAbove === undefined ||
              !isContainedPath(absolutePath, exceptAbove)),
        )
        .map(({ absolutePath, canonicalPath }) => [
          absolutePath,
          canonicalPath,
        ]),
    ),
  );
}
