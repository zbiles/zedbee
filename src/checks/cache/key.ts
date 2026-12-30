import { LIMITS } from "../../settings/limits.js";
import {
  joinSnapshotReaders,
  settleSnapshotWork,
} from "../../git/snapshot/work.js";
import { baselineRenameMap } from "../../git/comparison/baseline-renames.js";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readlink, realpath } from "node:fs/promises";
import { isAbsolute, posix, relative, sep } from "node:path";
import {
  dependencyPathParts,
  isInstalledDependencyPath,
  type DependencyInputManifest,
  type DependencyProbe,
} from "./dependency-inputs.js";
import pLimit from "p-limit";
import type { CheckTarget } from "../../catalog/check-target.js";
import { normalizeRepositoryRelativePath } from "../../shared/repository-path.js";
import { createFilePolicyResolver } from "../../configuration/file-policy.js";
import type { CheckId } from "../../configuration/schema.js";
import type {
  ResolvedCheckPolicy,
  ResolvedConfig,
} from "../../configuration/resolved-config.js";
import {
  immutableConfigurationSnapshot,
  snapshotManagedPolicy,
} from "../../configuration/settings-registry.js";
import { compareCodeUnits } from "../../shared/compare.js";
import { ZEDBEE_VERSION } from "../../shared/package-version.js";
import type { ChangeSet } from "../../git/change-set.js";
import { isGitObjectId } from "../../git/comparison/base-ref.js";
import { captureSnapshotRegistry } from "../../project/snapshot-registry.js";
import type { ScanMode } from "../../catalog/scan-mode.js";

export { observationCacheEngineIdentity } from "../contract/engine-identity.js";

export {
  isCacheableObservationCheck,
  type CacheableObservationCheckId,
} from "../contract/metadata.js";

export interface ObservationCacheKeyInput {
  readonly checkId: string;
  readonly engineIdentity: string;
  readonly policy: Readonly<ResolvedCheckPolicy>;
  readonly checkTarget: CheckTarget;
  readonly baselineRoot: string;
  readonly targetRoot: string;
  readonly mode: ScanMode;
  readonly baseline: "HEAD" | string | null;
  readonly target: "index" | string;
  readonly relevantConfig?: unknown;
  readonly nodeVersion?: string;
  readonly platform?: string;
  readonly arch?: string;
  readonly zedbeeVersion?: string;
}

interface CacheSourceIdentity {
  readonly mode: ScanMode;
  readonly baseline: "HEAD" | string | null;
  readonly target: "index" | string;
}

function validatedCacheSource(
  source: CacheSourceIdentity,
): CacheSourceIdentity {
  if (source.mode === "index") {
    if (
      source.target !== "index" ||
      (source.baseline !== null &&
        source.baseline !== "HEAD" &&
        !isGitObjectId(source.baseline))
    ) {
      throw new TypeError("Expected a valid index cache source identity");
    }
    return Object.freeze({ ...source });
  }
  if (!isGitObjectId(source.baseline) || !isGitObjectId(source.target)) {
    throw new TypeError("Expected a valid committed cache source identity");
  }
  return Object.freeze({ ...source });
}

function targetPolicyPaths(
  paths: readonly string[],
  renames: ReadonlyMap<string, string>,
): readonly string[] {
  return Object.freeze(
    [
      ...new Set(
        paths.map((path) => {
          const normalized = normalizeRepositoryRelativePath(path);
          return renames.get(normalized) ?? normalized;
        }),
      ),
    ].sort(compareCodeUnits),
  );
}

type EffectiveBehaviorFingerprint = Readonly<{
  repository: unknown;
  files: readonly Readonly<{ path: string; policy: unknown }>[];
}>;

/** Build once for an immutable dispatch, and only when a cache key is needed. */
export function createEffectiveBehaviorFingerprint(
  config: ResolvedConfig,
  changeSet: ChangeSet,
): (
  checkId: CheckId,
  paths: readonly string[],
) => EffectiveBehaviorFingerprint {
  const policyForFile = createFilePolicyResolver(config, changeSet);
  const renames = baselineRenameMap(changeSet);
  return (checkId, paths) => {
    const files = Object.freeze(
      targetPolicyPaths(paths, renames).map((path) =>
        Object.freeze({
          path,
          policy: snapshotManagedPolicy(
            checkId,
            policyForFile(checkId, path, "target"),
          ),
        }),
      ),
    );
    return immutableConfigurationSnapshot({
      repository: {
        profile: config.profile,
        policy: snapshotManagedPolicy(checkId, config.checks[checkId]),
      },
      files,
    });
  };
}

export function effectiveBehaviorFingerprint(
  config: ResolvedConfig,
  checkId: CheckId,
  paths: readonly string[],
  changeSet: ChangeSet,
): EffectiveBehaviorFingerprint {
  return createEffectiveBehaviorFingerprint(config, changeSet)(checkId, paths);
}

/** Collection attribution depends on metadata even when snapshot bytes match. */
export function changeSetCacheDigest(changeSet: ChangeSet): string {
  const files = [...changeSet.files.values()]
    .sort((left, right) => compareCodeUnits(left.path, right.path))
    .map((file) => ({
      path: file.path,
      previousPath: file.previousPath,
      status: file.status,
      addedRanges: [...file.addedRanges]
        .sort((left, right) => left.start - right.start || left.end - right.end)
        .map(({ start, end }) => ({ start, end })),
    }));
  return stableDigest({ isEmpty: changeSet.isEmpty, files });
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => compareCodeUnits(left, right))
      .map(([key, nested]) => [key, stable(nested)]),
  );
}

function stableDigest(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(stable(value)), "utf8")
    .digest("hex");
}

type SnapshotInputIdentity =
  | { readonly path: string; readonly kind: "directory" }
  | { readonly path: string; readonly kind: "symlink"; readonly target: string }
  | { readonly path: string; readonly kind: "file"; readonly digest: string };

interface SnapshotCacheIdentity {
  readonly root: string;
  readonly digest: string;
  readonly entriesByPath: ReadonlyMap<string, SnapshotInputIdentity>;
}

async function snapshotIdentity(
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

type SnapshotIdentityPair = readonly [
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
      ? relative(snapshot.root, entry.target).split(sep).join("/")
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

function fileProbeMatches(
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

export async function createObservationCacheKey(
  input: ObservationCacheKeyInput,
): Promise<string> {
  return createObservationCacheKeyBuilder(
    input.baselineRoot,
    input.targetRoot,
    validatedCacheSource(input),
  )(input);
}

type SnapshotBoundKeyInput = Omit<
  ObservationCacheKeyInput,
  "baselineRoot" | "targetRoot" | "mode" | "baseline" | "target"
>;

/** Internal to one dispatch over immutable snapshots; never attach to adapters. */
export function createObservationCacheKeyBuilder(
  baselineRoot: string,
  targetRoot: string,
  source: CacheSourceIdentity,
  signal?: AbortSignal,
): ((input: SnapshotBoundKeyInput) => Promise<string>) & {
  matchesSnapshotFiles(
    manifest: DependencyInputManifest | undefined,
  ): Promise<boolean>;
} {
  const validatedSource = validatedCacheSource(source);
  let identities:
    | Promise<readonly [SnapshotCacheIdentity, SnapshotCacheIdentity]>
    | undefined;
  const keyFor = async (input: SnapshotBoundKeyInput) => {
    // Share in-flight work as well as results. A rejected inventory disables
    // caching for this dispatch; a new dispatch will capture fresh identities.
    const [baseline, target] = await (identities ??= settleSnapshotWork(
      (signal) => snapshotIdentity(baselineRoot, signal),
      (signal) => snapshotIdentity(targetRoot, signal),
      signal === undefined ? {} : { signal },
    ));
    return observationCacheKey(
      input,
      validatedSource,
      baseline.digest,
      target.digest,
    );
  };
  return Object.assign(keyFor, {
    async matchesSnapshotFiles(
      manifest: DependencyInputManifest | undefined,
    ): Promise<boolean> {
      if (manifest === undefined || identities === undefined) return false;
      try {
        const snapshots: SnapshotIdentityPair = await identities;
        for (const probe of manifest.probes) {
          if (probe.kind !== "file") continue;
          if (!fileProbeMatches(probe, snapshots)) return false;
        }
        return true;
      } catch {
        return false;
      }
    },
  });
}

function observationCacheKey(
  input: SnapshotBoundKeyInput,
  source: CacheSourceIdentity,
  baselineSnapshot: string,
  target: string,
): string {
  return stableDigest({
    // v4 also binds dispatch keys to a shared canonical changeset digest.
    schema: "zedbee-observation-cache-key-v5",
    mode: source.mode,
    baseline: source.baseline,
    target: source.target,
    checkId: input.checkId,
    engineIdentity: input.engineIdentity,
    policy: input.policy,
    checkTarget: input.checkTarget,
    baselineSnapshot,
    targetSnapshot: target,
    relevantConfig: input.relevantConfig,
    nodeVersion: input.nodeVersion ?? process.versions.node,
    platform: input.platform ?? process.platform,
    arch: input.arch ?? process.arch,
    zedbeeVersion: input.zedbeeVersion ?? ZEDBEE_VERSION,
  });
}
