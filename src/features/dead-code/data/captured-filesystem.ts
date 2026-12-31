import type * as NodeFs from "node:fs";
import { posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { SnapshotRegistry } from "../../../core/files/snapshot-registry.js";
import {
  captureImportableRegistry,
  captureSnapshotRegistry,
} from "../../../core/files/capture-snapshot-registry.js";
import { hasIgnoredDirectorySegment } from "../../../core/files/ignored-directories.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { CapturedDependencies } from "../../../core/checks/cache/captured-dependencies.js";
import type { DependencyCaptureContext } from "../../../core/checks/cache/dependency-roots.js";
import {
  createMemoryFilesystem,
  virtualCanonicalPath,
  VIRTUAL_ROOT,
  writeManagedConfig,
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

/**
 * Code in folders like dist and generated can be imported, but is not checked.
 * Knip sees those files as empty. JSON is kept, because manifests decide where
 * a folder import leads.
 */
function isOpaque(repositoryPath: string): boolean {
  return (
    hasIgnoredDirectorySegment(repositoryPath) &&
    !repositoryPath.endsWith(".json")
  );
}

/** Leaves out unchecked folders when they alone would exceed the capacity. */
async function captureInventory(
  snapshotRoot: string,
): Promise<SnapshotRegistry> {
  const importable = await captureImportableRegistry(snapshotRoot);
  return importable.entries().length > LIMITS.dependencyInputs.probes
    ? captureSnapshotRegistry(snapshotRoot)
    : importable;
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
    const entry = this.registry.resolve(relativePath);
    if (entry?.targetKind !== "file") return;
    if (isOpaque(relativePath)) return;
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
  const registry = await captureInventory(snapshotRoot);
  if (registry.entries().length > LIMITS.dependencyInputs.probes)
    throw new RangeError("Knip snapshot capacity");
  const capture = new CapturedDependencies(context, "knip");
  const memory = await createMemoryFilesystem();
  writeSnapshotInventory(memory.fs, registry, capture);
  writeManagedConfig(memory.fs, config);
  return new KnipFilesystem(memory, registry, capture);
}
