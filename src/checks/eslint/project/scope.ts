import { LIMITS } from "../../../settings/limits.js";
import { isBuiltin } from "node:module";
import { lstat, realpath } from "node:fs/promises";
import { posix, relative, resolve, sep } from "node:path";
import { MANAGED_SOURCE_PATH } from "../../../project/source-paths.js";
import { captureSnapshotRegistry } from "../../../project/capture-snapshot-registry.js";
import { type SnapshotRegistry } from "../../../project/snapshot-registry.js";
import type { RepositoryInspection } from "../../../project/types.js";
import { readContainedFile } from "../../../project/read-contained-file.js";
import type { InspectionContext } from "../../contract/adapter.js";
import type { CheckTarget } from "../../../catalog/check-target.js";
import type { ResolvedCheckPolicy } from "../../../configuration/schema.js";
import { isChangedSourceLintScope } from "../scope.js";
import { SUPPORTED_ESLINT_CONFIG_FILE_NAMES } from "./config-files.js";

const packageNameCache = new WeakMap<
  RepositoryInspection,
  Promise<ReadonlySet<string> | undefined>
>();

function capturedPackageNames(
  inspection: RepositoryInspection,
  registry: SnapshotRegistry,
  signal?: AbortSignal,
): Promise<ReadonlySet<string> | undefined> {
  const previous = packageNameCache.get(inspection);
  if (previous !== undefined) return previous;
  const pending = (async () => {
    const manifests = registry
      .entries()
      .filter(
        ({ repositoryPath }) =>
          posix.basename(repositoryPath) === "package.json",
      );
    if (manifests.length > 256) return undefined;
    const names = new Set<string>();
    for (const manifest of manifests) {
      signal?.throwIfAborted();
      if (manifest.kind !== "file") return undefined;
      const source = await readContainedFile(
        registry,
        manifest.repositoryPath,
        { maxBytes: LIMITS.files.manifestBytes },
      ).catch(() => undefined);
      if (source === undefined) return undefined;
      try {
        const data: unknown = JSON.parse(source);
        if (typeof data !== "object" || data === null || Array.isArray(data))
          return undefined;
        if ("name" in data && typeof data.name === "string")
          names.add(data.name);
      } catch {
        return undefined;
      }
    }
    return names;
  })();
  packageNameCache.set(inspection, pending);
  void pending.catch(() => packageNameCache.delete(inspection));
  return pending;
}

/** An installed package is external only if its resolved directory is not a
 * checkout source directory. Missing or ambiguous installation state widens. */
async function externalPackage(
  root: string,
  file: string,
  specifier: string,
): Promise<boolean> {
  const match = /^(?:@[^/]+\/[^/]+|[^/@][^/]*)(?:\/.*)?$/u.exec(specifier);
  if (match === null || specifier.includes("\\") || specifier.includes(":"))
    return false;
  const name = specifier.startsWith("@")
    ? specifier.split("/").slice(0, 2).join("/")
    : specifier.split("/")[0]!;
  const checkout = await realpath(root).catch(() => undefined);
  if (checkout === undefined) return false;
  let directory = posix.dirname(file);
  for (;;) {
    const candidate = resolve(checkout, directory, "node_modules", name);
    const target = await realpath(candidate).catch(() => undefined);
    if (target !== undefined) {
      const metadata = await lstat(target).catch(() => undefined);
      if (!metadata?.isDirectory()) return false;
      const path = relative(checkout, target);
      return (
        path === ".." ||
        path.startsWith(`..${sep}`) ||
        path.split(sep).includes("node_modules")
      );
    }
    if ((await lstat(candidate).catch(() => undefined)) !== undefined)
      return false;
    if (directory === ".") break;
    directory = posix.dirname(directory);
  }
  return false;
}

/** Follow statically named local config imports in each captured snapshot. */
export async function projectLintScopeIsNarrow(
  context: InspectionContext & {
    readonly target: CheckTarget;
    readonly policy: Readonly<ResolvedCheckPolicy>;
  },
): Promise<boolean> {
  if (!(await isChangedSourceLintScope(context))) return false;
  if (
    [...context.changeSet.files.values()].some(
      ({ path, previousPath }) =>
        !MANAGED_SOURCE_PATH.test(path) ||
        (previousPath !== undefined && !MANAGED_SOURCE_PATH.test(previousPath)),
    )
  )
    return false;
  const changed = new Set(
    [...context.changeSet.files.values()].flatMap(({ path, previousPath }) =>
      previousPath ? [path, previousPath] : [path],
    ),
  );
  for (const inspection of [
    context.baselineInspection,
    context.targetInspection,
  ]) {
    context.signal?.throwIfAborted();
    const registry = await captureSnapshotRegistry(inspection.snapshotRoot);
    let directory = context.target.relativeRoot;
    let config: string | undefined;
    for (;;) {
      config = SUPPORTED_ESLINT_CONFIG_FILE_NAMES.map((name) =>
        directory === "." ? name : `${directory}/${name}`,
      ).find((path) => registry.exact(path) !== undefined);
      if (config !== undefined || directory === ".") break;
      directory = posix.dirname(directory);
    }
    if (config === undefined) return false;
    const ts = await import("typescript");
    const pending = [config];
    const seen = new Set<string>();
    while (pending.length) {
      context.signal?.throwIfAborted();
      const file = pending.pop()!;
      if (seen.has(file)) continue;
      if (
        seen.size >= 256 ||
        registry.exact(file)?.kind !== "file" ||
        changed.has(file)
      )
        return false;
      seen.add(file);
      const source = await readContainedFile(registry, file, {
        maxBytes: LIMITS.files.manifestBytes,
      }).catch(() => undefined);
      if (source === undefined) return false;
      if (file.endsWith(".json")) continue;
      if (
        /\b(?:require|import)\s*\(\s*(?!['"])/u.test(source) ||
        /\b(?:require\s*\.\s*resolve|import\s*\.\s*meta\s*\.\s*resolve)\s*\(/u.test(
          source,
        )
      )
        return false;
      for (const imported of ts.preProcessFile(source, true, true)
        .importedFiles) {
        if (
          imported.fileName.startsWith("#") ||
          imported.fileName.startsWith("file:")
        )
          return false;
        if (!imported.fileName.startsWith(".")) {
          const specifier = imported.fileName;
          if (isBuiltin(specifier)) continue;
          if (specifier.startsWith("/")) return false;
          const localNames = await capturedPackageNames(
            inspection,
            registry,
            context.signal,
          );
          context.signal?.throwIfAborted();
          if (
            localNames === undefined ||
            [...localNames].some(
              (name) => specifier === name || specifier.startsWith(`${name}/`),
            ) ||
            !(await externalPackage(context.repositoryRoot, file, specifier))
          )
            return false;
          continue;
        }
        if (
          !imported.fileName.startsWith("./") &&
          !imported.fileName.startsWith("../")
        )
          return false;
        const base = posix.normalize(
          posix.join(posix.dirname(file), imported.fileName),
        );
        if (base === ".." || base.startsWith("../")) return false;
        if (
          registry.exact(base)?.kind === "directory" &&
          registry.exact(`${base}/package.json`) !== undefined
        )
          return false;
        const candidates = [
          base,
          `${base}.js`,
          `${base}.cjs`,
          `${base}.json`,
          `${base}/index.js`,
          `${base}/index.cjs`,
        ].filter((path) => registry.exact(path)?.kind === "file");
        if (candidates.length !== 1) return false;
        pending.push(candidates[0]!);
      }
    }
  }
  return true;
}
