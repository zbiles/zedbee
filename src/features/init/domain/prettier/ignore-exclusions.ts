import { posix } from "node:path";
import type { PathExclusion } from "../../../../core/configuration/resolved-config.js";
import { readContainedFile } from "../../../../core/project/read-contained-file.js";
import type { SnapshotRegistry } from "../../../../core/project/snapshot-registry.js";
import { LIMITS } from "../../../../shared/settings/limits.js";
import type { ProjectPrettierDiscovery } from "../../data/prettier/discovery.js";

async function importIgnoreFiles(
  registry: SnapshotRegistry,
  projectRoot: string,
  limitations: string[],
): Promise<readonly PathExclusion[]> {
  const exclusions: PathExclusion[] = [];
  for (const name of [".prettierignore", ".gitignore"]) {
    const path = projectRoot === "." ? name : posix.join(projectRoot, name);
    if (registry.resolve(path)?.targetKind !== "file") continue;
    try {
      const contents = await readContainedFile(registry, path, {
        maxBytes: LIMITS.files.editorConfigBytes,
      });
      const files = contents.split(/\r\n|\n|\r/u);
      if (
        files.length > LIMITS.projectPrettier.ignoreLines ||
        contents.includes("\0")
      )
        throw new Error("Unsupported ignore file");
      exclusions.push(
        Object.freeze({
          syntax: "gitignore",
          basePath: projectRoot,
          files: Object.freeze(files),
          checks: Object.freeze(["formatting"] as const),
          reason: `Copied from ${path}`.slice(0, 200),
          generated: "prettier-copy",
        }),
      );
    } catch {
      limitations.push(
        `${path} could not be copied within the ignore-file limits.`,
      );
    }
  }
  return exclusions;
}

export async function collectIgnoreExclusions(
  registry: SnapshotRegistry,
  discoveries: readonly ProjectPrettierDiscovery[],
  limitations: string[],
): Promise<PathExclusion[]> {
  const ignoreRoots = new Set([
    ".",
    ...discoveries.map((entry) => entry.projectRoot),
  ]);
  for (const entry of registry.entries()) {
    if (
      posix.basename(entry.repositoryPath) === "package.json" &&
      entry.targetKind === "file"
    )
      ignoreRoots.add(posix.dirname(entry.repositoryPath));
  }
  const pathExclusions: PathExclusion[] = [];
  for (const root of [...ignoreRoots].sort())
    pathExclusions.push(
      ...(await importIgnoreFiles(registry, root, limitations)),
    );
  return pathExclusions;
}
