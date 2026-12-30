import { relativeRepositoryPath } from "../../../../shared/repository-path.js";
import { readlink, realpath } from "node:fs/promises";
import { captureSnapshotRegistry } from "../../../../core/project/capture-snapshot-registry.js";
import { compareCodeUnits } from "../../../../shared/compare.js";
import pLimit from "p-limit";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { LIMITS } from "../../../../shared/settings/limits.js";
import { joinSnapshotReaders } from "../../../../core/git/snapshot/work.js";
import { stableDigest } from "./stable-digest.js";
import { isAbsolute, posix } from "node:path";
import {
  dependencyPathParts,
  isInstalledDependencyPath,
} from "../../../../core/checks/cache/dependency-inputs.js";
import type { DependencyProbe } from "../../../../core/checks/contract/dependency-manifest.js";

type SnapshotInputIdentity =
  | { readonly path: string; readonly kind: "directory" }
  | { readonly path: string; readonly kind: "symlink"; readonly target: string }
  | { readonly path: string; readonly kind: "file"; readonly digest: string };

export interface SnapshotCacheIdentity {
  readonly root: string;
  readonly digest: string;
  readonly entriesByPath: ReadonlyMap<string, SnapshotInputIdentity>;
}

export async function snapshotIdentity(
  root: string,
  signal: AbortSignal,
): Promise<SnapshotCacheIdentity> {
  const canonicalRoot = await realpath(root);
  const registry = await captureSnapshotRegistry(canonicalRoot);
  // An incomplete inventory cannot establish the existing full-snapshot key.
  for (const failure of registry.unavailableSymlinks?.values() ?? [])
    throw failure;
  const entries = [...registry.entries()].sort((left, right) =>
    compareCodeUnits(left.repositoryPath, right.repositoryPath),
  );
  const limit = pLimit(8);
  const readIdentity = async (entry: (typeof entries)[number]) => {
    signal.throwIfAborted();
    if (entry.kind === "directory") {
      return { path: entry.repositoryPath, kind: "directory" } as const;
    }
    if (entry.kind === "symlink") {
      return {
        path: entry.repositoryPath,
        kind: "symlink",
        target: await readlink(entry.absolutePath),
      } as const;
    }
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(entry.canonicalPath, {
      highWaterMark: LIMITS.files.readChunkBytes,
      signal,
    })) {
      hash.update(chunk as Buffer);
    }
    const digest = hash.digest("hex");
    return { path: entry.repositoryPath, kind: "file", digest } as const;
  };
  let failed: { reason: unknown } | undefined;
  const identities = await joinSnapshotReaders(
    entries.map((entry) =>
      limit(async () => {
        if (failed) throw failed.reason;
        try {
          return await readIdentity(entry);
        } catch (reason) {
          failed ??= { reason };
          throw reason;
        }
      }),
    ),
  );
  // Canonicalize the full inventory once per snapshot, shared by every target.
  const digest = stableDigest(identities);
  return {
    root: canonicalRoot,
    digest,
    entriesByPath: new Map(identities.map((entry) => [entry.path, entry])),
  };
}

export type SnapshotIdentityPair = readonly [
  SnapshotCacheIdentity,
  SnapshotCacheIdentity,
];

/** Rewrites the longest symlinked prefix of `path`; undefined when none is a link. */
function expandLongestLink(
  path: string,
  snapshot: SnapshotCacheIdentity,
): string | undefined {
  const parts = path.split("/");
  for (let length = parts.length; length > 0; length--) {
    const prefix = parts.slice(0, length).join("/");
    const entry = snapshot.entriesByPath.get(prefix);
    if (entry?.kind !== "symlink") continue;
    const target = isAbsolute(entry.target)
      ? relativeRepositoryPath(snapshot.root, entry.target)
      : posix.join(posix.dirname(prefix), entry.target);
    return posix.join(target, ...parts.slice(length));
  }
  return undefined;
}

/** Follows snapshot links; undefined when the path leaves the snapshot or loops. */
function canonicalSnapshotPath(
  path: string,
  snapshot: SnapshotCacheIdentity,
): string | undefined {
  let current = path;
  for (let depth = 0; depth < 32; depth++) {
    const expanded = expandLongestLink(current, snapshot);
    if (expanded === undefined) return current;
    if (expanded === ".." || expanded.startsWith("../")) return undefined;
    current = expanded;
  }
  return undefined;
}

/** Installed manifest reads are checked afresh by validateDependencyInputs;
 * they are deliberately not part of the source snapshot inventory. */
function isInstalledManifestProbe(
  scope: string,
  path: string,
  realScope: string,
  realPath: string,
): boolean {
  const installedLookup =
    scope === "packages" ||
    (scope === "repository" && isInstalledDependencyPath(path));
  return (
    installedLookup &&
    path.endsWith("/package.json") &&
    realScope === "repository" &&
    isInstalledDependencyPath(realPath) &&
    realPath.endsWith("/package.json")
  );
}

export function fileProbeMatches(
  probe: Extract<DependencyProbe, { kind: "file" }>,
  snapshots: SnapshotIdentityPair,
): boolean {
  const [scope, path] = dependencyPathParts(probe.path);
  const [realScope, realPath] = dependencyPathParts(probe.realPath);
  if (isInstalledManifestProbe(scope, path, realScope, realPath)) return true;
  const snapshot =
    scope === "baseline"
      ? snapshots[0]
      : scope === "target"
        ? snapshots[1]
        : undefined;
  if (
    snapshot === undefined ||
    scope !== realScope ||
    canonicalSnapshotPath(path, snapshot) !== realPath
  )
    return false;
  const entry = snapshot.entriesByPath.get(realPath);
  return entry?.kind === "file" && entry.digest === probe.digest;
}
