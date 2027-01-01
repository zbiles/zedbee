import { statSync } from "node:fs";
import type * as NodeFs from "node:fs";
import { posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  SnapshotRegistry,
  SnapshotRegistryEntry,
} from "../../../core/files/snapshot-registry.js";
import { relativeRepositoryPath } from "../../../shared/repository-path.js";
import { captureImportableRegistry } from "../../../core/files/capture-snapshot-registry.js";
import {
  hasIgnoredDirectorySegment,
  outermostIgnoredDirectory,
} from "../../../core/files/ignored-directories.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { CapturedDependencies } from "../../../core/checks/cache/captured-dependencies.js";
import type { DependencyCaptureContext } from "../../../core/checks/cache/dependency-roots.js";
import {
  createMemoryFilesystem,
  virtualCanonicalPath,
  VIRTUAL_ROOT,
  writeManagedConfig,
  writeRootManifest,
  writeSnapshotInventory,
  type MemoryFilesystem,
} from "./virtual-snapshot.js";

export const INERT_TSCONFIG = ".zedbee-managed-no-tsconfig.json";

const FORBIDDEN =
  /^(?:write|append|truncate|ftruncate|mkdir|mkdtemp|unlink|rm|rmdir|rename|copy|cp|link|symlink|chmod|chown|lchmod|lchown|fchmod|fchown|utimes|lutimes|futimes|watch|unwatch|createWriteStream)/u;

function denied(): Error {
  return Object.assign(new Error("Knip filesystem operation denied"), {
    code: "EACCES",
  });
}

function pathArgument(argument: unknown): string | undefined {
  if (argument instanceof URL) return fileURLToPath(argument);
  return typeof argument === "string" ? argument : undefined;
}

/** A built bundle too large to read stays empty, so the check can finish. */
function isHugeBuildOutput(
  repositoryPath: string,
  { canonicalPath }: SnapshotRegistryEntry,
): boolean {
  return (
    hasIgnoredDirectorySegment(repositoryPath) &&
    statSync(canonicalPath).size > LIMITS.dependencyInputs.fileBytes
  );
}

/** Snapshot entries grouped by the ignored folder that holds them, if any. */
function groupByIgnoredFolder(
  registry: SnapshotRegistry,
): Map<string | undefined, SnapshotRegistryEntry[]> {
  const groups = new Map<string | undefined, SnapshotRegistryEntry[]>();
  for (const entry of registry.entries()) {
    const folder = outermostIgnoredDirectory(entry.repositoryPath);
    const group = groups.get(folder);
    if (group === undefined) groups.set(folder, [entry]);
    else group.push(entry);
  }
  return groups;
}

/**
 * Lays out checked code at once, but a folder like dist only when something
 * looks inside it: committed build output can be very large.
 */
class SnapshotLayout {
  readonly #groups: Map<string | undefined, SnapshotRegistryEntry[]>;

  constructor(
    private readonly memory: MemoryFilesystem,
    private readonly registry: SnapshotRegistry,
    private readonly capture: CapturedDependencies,
  ) {
    this.#groups = groupByIgnoredFolder(registry);
    const checked = this.#groups.get(undefined) ?? [];
    if (checked.length > LIMITS.dependencyInputs.probes)
      throw new RangeError("Knip snapshot capacity");
    this.#write(undefined);
    for (const { kind, canonicalPath } of checked)
      if (kind === "symlink")
        this.reach(
          relativeRepositoryPath(registry.snapshotRoot, canonicalPath),
        );
  }

  /** Lays out the ignored folder that holds this path, the first time. */
  reach(repositoryPath: string): void {
    const folder = outermostIgnoredDirectory(repositoryPath);
    if (folder !== undefined) this.#write(folder);
  }

  #write(folder: string | undefined): void {
    const entries = this.#groups.get(folder);
    if (entries === undefined) return;
    this.#groups.delete(folder);
    const { snapshotRoot } = this.registry;
    writeSnapshotInventory(this.memory.fs, snapshotRoot, entries, this.capture);
  }
}

/** A read-only `node:fs` over one snapshot that records every byte it serves. */
class KnipFilesystem {
  readonly fs: typeof NodeFs;
  readonly #hydrated = new Set<string>();
  readonly #descriptors = new Set<number>();
  #closed = false;
  #incomplete = false;

  constructor(
    private readonly memory: MemoryFilesystem,
    private readonly registry: SnapshotRegistry,
    readonly capture: CapturedDependencies,
    private readonly layout: SnapshotLayout,
  ) {
    const promises = this.#guard(memory.fs.promises);
    this.fs = new Proxy(this.#guard(memory.fs), {
      get: (target, key) =>
        key === "promises" ? promises : Reflect.get(target, key),
    });
  }

  assertComplete(): void {
    if (this.#incomplete) throw new Error("Incomplete Knip filesystem capture");
  }

  close(): void {
    this.#closed = true;
    for (const fd of this.#descriptors) this.memory.fs.closeSync(fd);
    this.#descriptors.clear();
    this.#hydrated.clear();
    this.memory.vol.reset();
  }

  #guard<T extends object>(source: T): T {
    return new Proxy(source, {
      get: (target, key) => {
        const value = Reflect.get(target, key);
        if (typeof value !== "function") return value;
        const fn = (...args: unknown[]) => this.#call(target, key, value, args);
        if (key === "realpathSync") Object.assign(fn, { native: fn });
        return fn;
      },
    });
  }

  #call(
    target: object,
    key: string | symbol,
    operation: Function,
    args: unknown[],
  ): unknown {
    this.#authorize(key, args);
    try {
      this.#hydrate(args[0]);
    } catch (error) {
      this.#incomplete = true;
      throw error;
    }
    const result: unknown = Reflect.apply(operation, target, args);
    if (key === "openSync") this.#descriptors.add(result as number);
    if (key === "closeSync") this.#descriptors.delete(args[0] as number);
    return result;
  }

  #authorize(key: string | symbol, args: readonly unknown[]): void {
    if (this.#closed || FORBIDDEN.test(String(key))) throw denied();
    if (key === "open") throw denied();
    if (key === "openSync") {
      if (args[1] !== "r" && args[1] !== 0) throw denied();
      if (this.#descriptors.size >= 256)
        throw new RangeError("Knip descriptor capacity");
    }
  }

  /** Copy a snapshot file's captured bytes into memory before its first use. */
  #hydrate(argument: unknown): void {
    const path = pathArgument(argument);
    if (path === undefined || !path.startsWith(`${VIRTUAL_ROOT}/`)) return;
    const relativePath = posix.relative(VIRTUAL_ROOT, path);
    if (relativePath.startsWith("../") || relativePath.includes("\\"))
      throw denied();
    this.layout.reach(relativePath);
    const entry = this.registry.resolve(relativePath);
    if (entry?.targetKind !== "file") return;
    if (isHugeBuildOutput(relativePath, entry)) return;
    const { snapshotRoot } = this.registry;
    const bytes = this.capture.readBytes(
      resolve(snapshotRoot, relativePath),
      entry.canonicalPath,
    );
    if (this.#hydrated.has(entry.canonicalPath)) return;
    this.memory.fs.writeFileSync(
      virtualCanonicalPath(snapshotRoot, entry.canonicalPath),
      bytes,
    );
    this.#hydrated.add(entry.canonicalPath);
  }
}

/** One owned snapshot inventory, shared by JS reads and the WASI filesystem. */
export async function createKnipFilesystem(
  context: DependencyCaptureContext,
  snapshotRoot: string,
  config: unknown,
): Promise<KnipFilesystem> {
  if (
    ![context.snapshots?.baselineDir, context.snapshots?.targetDir].includes(
      snapshotRoot,
    )
  )
    throw new TypeError("Invalid Knip snapshot owner");
  const registry = await captureImportableRegistry(snapshotRoot);
  const capture = new CapturedDependencies(context, "knip");
  const memory = await createMemoryFilesystem();
  const layout = new SnapshotLayout(memory, registry, capture);
  if (registry.resolve("package.json") === undefined)
    writeRootManifest(memory.fs);
  writeManagedConfig(memory.fs, config);
  return new KnipFilesystem(memory, registry, capture, layout);
}
