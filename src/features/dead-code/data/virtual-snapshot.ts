import { relativeRepositoryPath } from "../../../shared/repository-path.js";
import type * as NodeFs from "node:fs";
import { createRequire } from "node:module";
import { posix } from "node:path";
import { pathToFileURL } from "node:url";
import type { SnapshotRegistryEntry } from "../../../core/files/snapshot-registry.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import type { CapturedDependencies } from "../../../core/checks/cache/captured-dependencies.js";

export const VIRTUAL_ROOT = "/snapshot";
export const MANAGED_CONFIG = "/managed/knip.json";
const require = createRequire(import.meta.url);

export interface MemoryFilesystem {
  readonly fs: typeof NodeFs;
  readonly vol: { reset(): void };
}

export async function createMemoryFilesystem(): Promise<MemoryFilesystem> {
  const { memfs } = (await import(
    new URL(
      "./dist/fs.js",
      pathToFileURL(require.resolve("@napi-rs/wasm-runtime")),
    ).href
  )) as { memfs(): MemoryFilesystem };
  return memfs();
}

function virtualPath(repositoryPath: string): string {
  return posix.join(VIRTUAL_ROOT, repositoryPath);
}

export function virtualCanonicalPath(
  snapshotRoot: string,
  canonicalPath: string,
): string {
  return virtualPath(relativeRepositoryPath(snapshotRoot, canonicalPath));
}

/** Lay out the inventory with empty files; contents arrive when first read. */
export function writeSnapshotInventory(
  fs: typeof NodeFs,
  snapshotRoot: string,
  entries: readonly SnapshotRegistryEntry[],
  capture: CapturedDependencies,
): void {
  let metadataBytes = 0;
  for (const entry of entries) {
    metadataBytes += Buffer.byteLength(entry.repositoryPath) + 256;
    if (metadataBytes > LIMITS.dependencyInputs.metadataBytes)
      throw new RangeError("Knip inventory capacity");
    const path = virtualPath(entry.repositoryPath);
    if (entry.kind === "directory") {
      fs.mkdirSync(path, { recursive: true });
      // Listings close the captured inventory over every possible missing child.
      capture.directoryEntries(entry.absolutePath);
    } else if (entry.kind === "file") {
      fs.writeFileSync(path, "");
    }
  }
  for (const entry of entries) {
    if (entry.kind !== "symlink") continue;
    fs.symlinkSync(
      virtualCanonicalPath(snapshotRoot, entry.canonicalPath),
      virtualPath(entry.repositoryPath),
    );
  }
}

/** Knip does not start without one, even when every package is in a folder. */
export function writeRootManifest(fs: typeof NodeFs): void {
  fs.mkdirSync(VIRTUAL_ROOT, { recursive: true });
  fs.writeFileSync(virtualPath("package.json"), '{"private":true}');
}

export function writeManagedConfig(fs: typeof NodeFs, config: unknown): void {
  const managed = JSON.stringify(config);
  if (Buffer.byteLength(managed) > LIMITS.dependencyInputs.fileBytes)
    throw new RangeError("Knip config capacity");
  fs.mkdirSync("/managed");
  fs.writeFileSync(MANAGED_CONFIG, managed);
}
