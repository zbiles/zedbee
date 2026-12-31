import type { ResolvedCheckPolicy } from "../../../../core/configuration/resolved-config.js";
import type { CheckTarget } from "../../../../core/catalog/check-target.js";
import type { ScanMode } from "../../../../core/catalog/scan-mode.js";
import { isGitObjectId } from "../../../../core/git/comparison/base-ref.js";
import type { ChangeSet } from "../../../../core/git/change-set.js";
import { compareCodeUnits } from "../../../../shared/compare.js";
import { stableDigest } from "../../data/stable-digest.js";
import type { DependencyInputManifest } from "../../../../core/checks/contract/dependency-manifest.js";
import {
  type SnapshotCacheIdentity,
  type SnapshotIdentityPair,
  fileProbeMatches,
  snapshotIdentity,
} from "../../data/snapshot-identity.js";
import { settleSnapshotWork } from "../../../../core/git/snapshot/work.js";
import { ZEDBEE_VERSION } from "../../../../shared/package-version.js";

interface ObservationCacheKeyInput {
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
