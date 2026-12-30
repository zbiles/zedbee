import { checksWhere } from "../../catalog/check-definitions.js";
import { stagedBroadEvidence } from "./staged-broad-evidence.js";
import { hasWorkspaceAliases } from "../project/workspace-comparison.js";
import { realpath } from "node:fs/promises";
import { recordPerformance } from "../../performance/scan-performance.js";
import { captureDiagnosticDetails } from "../results/diagnostic-capture.js";
import {
  retainDiagnosticDetails,
  hasDiagnosticDetailSession,
  needsContextualDiagnosticDetails,
} from "../results/diagnostic-session.js";
import {
  CHECK_IDS,
  type CheckId,
  type ResolvedCheckPolicy,
} from "../../configuration/schema.js";
import type { RepositoryInspection } from "../../project/types.js";
import { compareCodeUnits } from "../../shared/compare.js";
import {
  changeSetCacheDigest,
  createEffectiveBehaviorFingerprint,
  createObservationCacheKeyBuilder,
} from "../cache/key.js";
import { sanitizeCacheableObservationSet } from "../cache/store.js";
import { validateDependencyInputs } from "../cache/captured-dependencies.js";
import { observationCacheEngineIdentity } from "../contract/engine-identity.js";
import {
  isCacheableObservationCheck,
  requiresDependencyInputs,
} from "../contract/metadata.js";
import {
  createDiagnosticMessageSanitizer,
  SOURCE_BEARING_MESSAGES,
} from "../results/diagnostic-messages.js";
import type {
  CheckObservationSet,
  CheckRunContext,
} from "../contract/adapter.js";
import {
  type CheckTarget,
  sameCheckTarget,
} from "../../catalog/check-target.js";
import type { AdapterSnapshot } from "./adapter.js";
import type { DispatchContext } from "./context.js";
import type { DispatchOptions } from "./dispatcher.js";
import { COMPILER_SOURCE as REACT_COMPLEXITY_SOURCE_PATH } from "../compiler/paths.js";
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

const LINT_SOURCE_PATH = /\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts)$/u;
const FILE_BEHAVIOR_CHECKS = checksWhere(
  ({ typescriptParser }) => typescriptParser,
);

function isFileBehaviorPath(checkId: CheckId, path: string): boolean {
  return checkId === "lint"
    ? LINT_SOURCE_PATH.test(path)
    : REACT_COMPLEXITY_SOURCE_PATH.test(path);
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

/** Trusted dispatch-local cache state is never included in adapter contexts. */
export function createDispatchObservationCollector(
  context: DispatchContext,
  options: DispatchOptions,
): (
  adapter: Extract<AdapterSnapshot, { output: "observations" }>,
  runContext: CheckRunContext,
) => Promise<CheckObservationSet> {
  const sanitizeMessages = createDiagnosticMessageSanitizer();
  const collect = async (
    adapter: Extract<AdapterSnapshot, { output: "observations" }>,
    runContext: CheckRunContext,
  ) => {
    const value = await sanitizeMessages(
      await captureDiagnosticDetails(runContext, () =>
        Reflect.apply(adapter.collect, undefined, [runContext]),
      ),
    );
    retainDiagnosticDetails(value);
    const { diagnosticDetails: _privateDetails, ...safe } = value;
    return safe;
  };
  const identities = new Map<string, string | undefined>();
  const engineIdentityFor =
    options.cacheEngineIdentity ??
    ((checkId: string) => {
      if (!identities.has(checkId))
        identities.set(checkId, observationCacheEngineIdentity(checkId));
      return identities.get(checkId);
    });
  let cacheKeyFor:
    ReturnType<typeof createObservationCacheKeyBuilder> | undefined;
  let behaviorFor:
    ReturnType<typeof createEffectiveBehaviorFingerprint> | undefined;
  let changeSetDigest: string | undefined;
  let preparationFailed = false;
  let checkoutScope: Promise<string> | undefined;
  function prepareCache() {
    if (preparationFailed) throw new Error("Cache preparation unavailable");
    try {
      // These inputs are immutable for this dispatch. Reuse canonical metadata,
      // matchers and rename indexes across every eligible target and cache hit.
      behaviorFor ??= createEffectiveBehaviorFingerprint(
        context.config,
        context.changeSet,
      );
      changeSetDigest ??= changeSetCacheDigest(context.changeSet);
      cacheKeyFor ??= createObservationCacheKeyBuilder(
        context.snapshots.baselineDir,
        context.snapshots.targetDir,
        context.snapshots.targetRef === "index"
          ? {
              mode: "index",
              baseline: context.snapshots.baselineRef,
              target: "index",
            }
          : {
              mode: "base",
              baseline: context.snapshots.baselineRef,
              target: context.snapshots.targetRef,
            },
        context.signal,
      );
      return { cacheKeyFor, behaviorFor, changeSetDigest };
    } catch (error) {
      preparationFailed = true;
      throw error;
    }
  }
  return async (adapter, runContext) => {
    if (
      adapter.id === "lint" &&
      "engine" in runContext.policy &&
      runContext.policy.engine === "project"
    ) {
      return Reflect.apply(adapter.collect, undefined, [runContext]);
    }
    if (
      (runContext.target.kind === "workspace" &&
        (hasWorkspaceAliases(runContext.baselineInspection) ||
          hasWorkspaceAliases(runContext.targetInspection))) ||
      !isCacheableObservationCheck(adapter.id) ||
      (options.cache === undefined && options.cacheEngineIdentity === undefined)
    ) {
      recordPerformance({
        checkId: adapter.id,
        kind: "cache_bypass",
        durationMs: 0,
      });
      return collect(adapter, runContext);
    }
    const engineIdentity = engineIdentityFor(adapter.id);
    if (engineIdentity === undefined) {
      recordPerformance({
        checkId: adapter.id,
        kind: "cache_bypass",
        durationMs: 0,
      });
      return collect(adapter, runContext);
    }
    let cacheKey: string | undefined;
    if (options.cache !== undefined) {
      try {
        const preparationStarted = performance.now();
        const prepared = prepareCache();
        const checkId = adapter.id as CheckId;
        cacheKey = await prepared.cacheKeyFor({
          checkId: adapter.id,
          engineIdentity,
          policy: FILE_BEHAVIOR_CHECKS.has(checkId)
            ? context.config.checks[checkId]
            : runContext.policy,
          checkTarget: runContext.target,
          relevantConfig: {
            schemaVersion: runContext.config.schemaVersion,
            behavior: CHECK_IDS.includes(checkId)
              ? prepared.behaviorFor(
                  checkId,
                  cacheBehaviorPaths(
                    checkId,
                    runContext.target,
                    context.baselineInspection,
                    context.targetInspection,
                  ),
                )
              : undefined,
            changeSetDigest: prepared.changeSetDigest,
            // Dependency witnesses already bind to the physical checkout.
            // Keep identical trees in different checkouts from evicting one another.
            ...(requiresDependencyInputs(adapter.id)
              ? {
                  checkout: await (checkoutScope ??= realpath(
                    context.repositoryRoot,
                  )),
                }
              : {}),
            baseline: cacheInspection(
              runContext.baselineInspection,
              runContext.target,
            ),
            target: cacheInspection(
              runContext.targetInspection,
              runContext.target,
            ),
          },
        });
        recordPerformance({
          checkId: adapter.id,
          kind: "cache_prepare",
          durationMs: performance.now() - preparationStarted,
        });
        const lookupStarted = performance.now();
        const cached = await options.cache.get(cacheKey).catch(() => undefined);
        recordPerformance({
          checkId: adapter.id,
          kind: "cache_lookup",
          durationMs: performance.now() - lookupStarted,
        });
        if (
          !(
            hasDiagnosticDetailSession() &&
            runContext.config.reporting.diagnosticMessages === "contextual" &&
            cached !== undefined &&
            needsContextualDiagnosticDetails(
              cached,
              runContext.mergeComparison !== true,
            ) &&
            SOURCE_BEARING_MESSAGES.has(adapter.id)
          ) &&
          cached !== undefined &&
          cached.checkId === adapter.id &&
          (!["types", "lint"].includes(adapter.id) ||
            cached.comparisonContext?.status === "comparable") &&
          sameCheckTarget(cached.target, runContext.target) &&
          (!requiresDependencyInputs(adapter.id) ||
            validateDependencyInputs(
              cached.dependencyInputs,
              runContext,
              adapter.id === "deadCode" ? "knip" : false,
            ))
        ) {
          recordPerformance({
            checkId: adapter.id,
            kind: "cache_hit",
            durationMs: 0,
          });
          const safe = await sanitizeMessages(
            sanitizeCacheableObservationSet(cached),
          );
          retainDiagnosticDetails(safe);
          if (
            safe.scopeReason === "inputs" &&
            runContext.baseComparison !== true
          ) {
            const evidence = await stagedBroadEvidence(runContext, adapter.id);
            return {
              ...safe,
              coverageEvidence: evidence ?? {
                kind: "cached",
                paths: [],
                total: 0,
              },
            };
          }
          return runContext.baseComparison === true
            ? {
                ...safe,
                coverageEvidence: { kind: "cached", paths: [], total: 0 },
              }
            : safe;
        }
      } catch {
        cacheKey = undefined;
      }
    }

    recordPerformance({
      checkId: adapter.id,
      kind: cacheKey === undefined ? "cache_bypass" : "cache_miss",
      durationMs: 0,
    });
    const collected = await collect(adapter, runContext);
    if (
      cacheKey !== undefined &&
      options.cache !== undefined &&
      !runContext.signal.aborted &&
      (adapter.id !== "deadCode" ||
        (await cacheKeyFor?.matchesSnapshotFiles(
          collected.dependencyInputs,
        ))) &&
      (!requiresDependencyInputs(adapter.id) ||
        validateDependencyInputs(
          collected.dependencyInputs,
          runContext,
          adapter.id === "deadCode" ? "knip" : false,
        ))
    ) {
      const { coverageEvidence: _coverageEvidence, ...cacheable } = collected;
      await options.cache.set(cacheKey, cacheable).catch(() => undefined);
    }
    return collected;
  };
}
