import {
  MANAGED_SOURCE_PATH,
  SOURCE_PATH,
} from "../../../../core/project/source-paths.js";
import { canonicalPath } from "../../../../core/platform/canonical-path.js";
import {
  checksWhere,
  usesCompiler,
} from "../../../../core/catalog/check-definitions.js";
import type { CheckTarget } from "../../../../core/catalog/check-target.js";
import { CHECK_IDS } from "../../../../core/catalog/check-ids.js";
import type { CheckId } from "../../../../core/catalog/check-ids.js";
import type { RepositoryInspection } from "../../../../core/project/types.js";
import { compareCodeUnits } from "../../../../shared/compare.js";
import {
  changeSetCacheDigest,
  createObservationCacheKeyBuilder,
} from "../cache-key/key.js";
import { createEffectiveBehaviorFingerprint } from "../cache-key/behavior-fingerprint.js";

import type {
  CheckObservationSet,
  CheckRunContext,
} from "../../../../core/checks/contract/adapter.js";
import { requiresDependencyInputs } from "../../../../core/checks/contract/metadata.js";
import type { DispatchContext } from "./context.js";
import { targetWorkspaces } from "./policy-scheduling.js";

function cacheInspection(
  inspection: RepositoryInspection,
  target: CheckTarget,
): unknown {
  const workspaces = targetWorkspaces(target, inspection).map((workspace) => ({
    name: workspace.name,
    relativeRoot: workspace.relativeRoot,
    manifestPath: workspace.manifestPath,
    sourceFiles: workspace.sourceFiles,
    tsconfigPaths: workspace.tsconfigPaths,
    environments: workspace.environments,
    dependencyDeclarations: workspace.dependencyDeclarations,
    productionDependencies: workspace.productionDependencies,
    developmentDependencies: workspace.developmentDependencies,
  }));
  return {
    packageManager: inspection.packageManager,
    lockfiles: inspection.lockfiles,
    workspaces,
  };
}

const FILE_BEHAVIOR_CHECKS = checksWhere(
  ({ typescriptParser }) => typescriptParser,
);

function isFileBehaviorPath(checkId: CheckId, path: string): boolean {
  return usesCompiler(checkId)
    ? MANAGED_SOURCE_PATH.test(path)
    : SOURCE_PATH.test(path);
}

function cacheBehaviorPaths(
  checkId: CheckId,
  target: CheckTarget,
  baseline: RepositoryInspection,
  staged: RepositoryInspection,
): readonly string[] {
  if (!FILE_BEHAVIOR_CHECKS.has(checkId)) return Object.freeze([]);
  const paths = [baseline, staged].flatMap((inspection) =>
    targetWorkspaces(target, inspection).flatMap(({ sourceFiles }) =>
      sourceFiles.filter((path) => isFileBehaviorPath(checkId, path)),
    ),
  );
  return Object.freeze([...new Set(paths)].sort(compareCodeUnits));
}

interface PreparedKeyInputs {
  readonly cacheKeyFor: ReturnType<typeof createObservationCacheKeyBuilder>;
  readonly behaviorFor: ReturnType<typeof createEffectiveBehaviorFingerprint>;
  readonly changeSetDigest: string;
}

/**
 * Builds the observation cache key of each check target in one dispatch. The
 * dispatch-wide inputs are immutable, so canonical metadata, matchers and
 * rename indexes are reused across every eligible target and cache hit.
 */
export class DispatchCacheKeys {
  private prepared: PreparedKeyInputs | undefined;
  private preparationFailed = false;
  private checkoutScope: Promise<string> | undefined;

  constructor(private readonly context: DispatchContext) {}

  async keyFor(
    checkId: CheckId,
    engineIdentity: string,
    runContext: CheckRunContext,
  ): Promise<string> {
    const { context } = this;
    const { cacheKeyFor, behaviorFor, changeSetDigest } = this.prepare();
    const { target } = runContext;
    return cacheKeyFor({
      checkId,
      engineIdentity,
      policy: FILE_BEHAVIOR_CHECKS.has(checkId)
        ? context.config.checks[checkId]
        : runContext.policy,
      checkTarget: target,
      relevantConfig: {
        schemaVersion: runContext.config.schemaVersion,
        behavior: CHECK_IDS.includes(checkId)
          ? behaviorFor(
              checkId,
              cacheBehaviorPaths(
                checkId,
                target,
                context.baselineInspection,
                context.targetInspection,
              ),
            )
          : undefined,
        changeSetDigest,
        // Dependency witnesses already bind to the physical checkout.
        // Keep identical trees in different checkouts from evicting one another.
        ...(requiresDependencyInputs(checkId)
          ? {
              checkout: await (this.checkoutScope ??= canonicalPath(
                context.repositoryRoot,
              )),
            }
          : {}),
        baseline: cacheInspection(runContext.baselineInspection, target),
        target: cacheInspection(runContext.targetInspection, target),
      },
    });
  }

  async matchesSnapshotFiles(
    manifest: CheckObservationSet["dependencyInputs"],
  ): Promise<boolean> {
    return (
      (await this.prepared?.cacheKeyFor.matchesSnapshotFiles(manifest)) === true
    );
  }

  /** A failed preparation stays failed: later targets bypass the cache. */
  private prepare(): PreparedKeyInputs {
    if (this.preparationFailed)
      throw new Error("Cache preparation unavailable");
    try {
      return (this.prepared ??= this.createInputs());
    } catch (error) {
      this.preparationFailed = true;
      throw error;
    }
  }

  private createInputs(): PreparedKeyInputs {
    const { changeSet, config, signal, snapshots } = this.context;
    const { baselineDir, baselineRef, targetDir, targetRef } = snapshots;
    return {
      behaviorFor: createEffectiveBehaviorFingerprint(config, changeSet),
      changeSetDigest: changeSetCacheDigest(changeSet),
      cacheKeyFor: createObservationCacheKeyBuilder(
        baselineDir,
        targetDir,
        targetRef === "index"
          ? { mode: "index", baseline: baselineRef, target: "index" }
          : { mode: "base", baseline: baselineRef, target: targetRef },
        signal,
      ),
    };
  }
}
