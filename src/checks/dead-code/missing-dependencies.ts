import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";

export type MissingProbe = (path: string) => Promise<void>;

/** Rejects a path that exists: installs are deliberately absent. */
export async function assertMissing(path: string): Promise<void> {
  try {
    await lstat(path);
  } catch (error) {
    if (
      ["ENOENT", "ENOTDIR"].includes(
        (error as NodeJS.ErrnoException).code ?? "",
      )
    )
      return;
    throw error;
  }
  throw new TypeError("Dead-code dependency resolution escaped the snapshot");
}

/** Checks each path once, sharing probes that are still running. */
export function cachedProbe(probeMissing: MissingProbe): MissingProbe {
  const probes = new Map<string, Promise<void>>();
  return (path) => {
    let probe = probes.get(path);
    if (probe === undefined) {
      probe = probeMissing(path);
      probes.set(path, probe);
    }
    return probe;
  };
}

/** Requires a package to be absent from every directory Node would search. */
export async function assertPackageMissing(
  snapshotRoot: string,
  sourcePath: string,
  specifier: string,
  missing: MissingProbe,
): Promise<void> {
  const parts = specifier.split("/");
  const name = specifier.startsWith("@")
    ? parts.slice(0, 2).join("/")
    : parts[0]!;
  let directory = dirname(join(snapshotRoot, sourcePath));
  while (true) {
    await missing(join(directory, "node_modules", ...name.split("/")));
    const parent = dirname(directory);
    if (parent === directory) return;
    directory = parent;
  }
}
