import { leavesFolder } from "../../../shared/repository-path.js";
import { isRecord } from "../../../shared/is-record.js";
import { realpath, lstat } from "node:fs/promises";
import { posix, resolve, relative, sep } from "node:path";
import { readContainedFile } from "../../files/read-contained-file.js";
import type { SnapshotRegistry } from "../../files/snapshot-registry.js";
import type { RepositoryInspection } from "../../project/types.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { isBuiltin } from "node:module";
import type { InspectionContext } from "../contract/adapter.js";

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
        if (!isRecord(data)) return undefined;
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

/** Calls whose target cannot be read from the source text. */
function hasDynamicImports(source: string): boolean {
  return (
    /\b(?:require|import)\s*\(\s*(?!['"])/u.test(source) ||
    /\b(?:require\s*\.\s*resolve|import\s*\.\s*meta\s*\.\s*resolve)\s*\(/u.test(
      source,
    )
  );
}

/** The one captured file a relative import names, or undefined if unclear. */
function relativeImportFile(
  registry: SnapshotRegistry,
  file: string,
  specifier: string,
): string | undefined {
  if (!specifier.startsWith("./") && !specifier.startsWith("../"))
    return undefined;
  const base = posix.normalize(posix.join(posix.dirname(file), specifier));
  if (leavesFolder(base)) return undefined;
  if (
    registry.exact(base)?.kind === "directory" &&
    registry.exact(`${base}/package.json`) !== undefined
  )
    return undefined;
  const candidates = [
    base,
    `${base}.js`,
    `${base}.cjs`,
    `${base}.json`,
    `${base}/index.js`,
    `${base}/index.cjs`,
  ].filter((path) => registry.exact(path)?.kind === "file");
  return candidates.length === 1 ? candidates[0] : undefined;
}

/** Follows one snapshot's config through its statically named local imports. */
export class ConfigImportWalk {
  private readonly context: InspectionContext;
  private readonly inspection: RepositoryInspection;
  private readonly registry: SnapshotRegistry;
  private readonly changed: ReadonlySet<string>;
  private readonly pending: string[];
  private readonly seen = new Set<string>();

  constructor(input: {
    readonly context: InspectionContext;
    readonly inspection: RepositoryInspection;
    readonly registry: SnapshotRegistry;
    readonly changed: ReadonlySet<string>;
    readonly config: string;
  }) {
    this.context = input.context;
    this.inspection = input.inspection;
    this.registry = input.registry;
    this.changed = input.changed;
    this.pending = [input.config];
  }

  /** True only when every reachable file is known, readable and unchanged. */
  async isUnchanged(): Promise<boolean> {
    const ts = await import("typescript");
    while (this.pending.length > 0) {
      this.context.signal?.throwIfAborted();
      const file = this.pending.pop()!;
      if (this.seen.has(file)) continue;
      if (
        this.seen.size >= 256 ||
        this.registry.exact(file)?.kind !== "file" ||
        this.changed.has(file)
      )
        return false;
      this.seen.add(file);
      const source = await readContainedFile(this.registry, file, {
        maxBytes: LIMITS.files.manifestBytes,
      }).catch(() => undefined);
      if (source === undefined) return false;
      if (file.endsWith(".json")) continue;
      if (hasDynamicImports(source)) return false;
      for (const { fileName } of ts.preProcessFile(source, true, true)
        .importedFiles)
        if (!(await this.follow(file, fileName))) return false;
    }
    return true;
  }

  private async follow(file: string, specifier: string): Promise<boolean> {
    if (!specifier.startsWith(".")) return this.isExternal(file, specifier);
    const imported = relativeImportFile(this.registry, file, specifier);
    if (imported === undefined) return false;
    this.pending.push(imported);
    return true;
  }

  private async isExternal(file: string, specifier: string): Promise<boolean> {
    if (specifier.startsWith("#") || specifier.startsWith("file:"))
      return false;
    if (isBuiltin(specifier)) return true;
    if (specifier.startsWith("/")) return false;
    const { repositoryRoot, signal } = this.context;
    const localNames = await capturedPackageNames(
      this.inspection,
      this.registry,
      signal,
    );
    signal?.throwIfAborted();
    return (
      localNames !== undefined &&
      ![...localNames].some(
        (name) => specifier === name || specifier.startsWith(`${name}/`),
      ) &&
      (await externalPackage(repositoryRoot, file, specifier))
    );
  }
}
