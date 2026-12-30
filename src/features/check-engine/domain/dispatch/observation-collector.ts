import { usesProjectEngine } from "../../../../core/configuration/project-engine.js";
import {
  checkDefinition,
  usesCompiler,
} from "../../../../core/catalog/check-definitions.js";
import { SOURCE_BEARING_MESSAGES } from "../../../../core/catalog/check-definitions.js";
import { sameCheckTarget } from "../../../../core/catalog/check-target.js";
import type { CheckId } from "../../../../core/catalog/check-ids.js";
import { recordPerformance } from "../../../../core/performance/scan-performance.js";
import { validateDependencyInputs } from "../../../../core/checks/cache/captured-dependencies.js";
import {
  sanitizeCacheableObservationSet,
  type ObservationCache,
} from "../../../../core/checks/cache/store.js";
import type {
  CheckObservationSet,
  CheckRunContext,
} from "../../../../core/checks/contract/adapter.js";
import { observationCacheEngineIdentity } from "../../../../core/checks/contract/engine-identity.js";
import {
  isCacheableObservationCheck,
  requiresDependencyInputs,
} from "../../../../core/checks/contract/metadata.js";
import { hasWorkspaceAliases } from "../../../../core/checks/contract/workspace-comparison.js";
import { captureDiagnosticDetails } from "../../../../core/checks/results/diagnostic-capture.js";
import { createDiagnosticMessageSanitizer } from "./diagnostic-messages.js";
import {
  hasDiagnosticDetailSession,
  needsContextualDiagnosticDetails,
  retainDiagnosticDetails,
} from "../../../../core/checks/results/diagnostic-session.js";
import type { AdapterSnapshot } from "./adapter.js";
import { DispatchCacheKeys } from "./cache-key-inputs.js";
import type { DispatchContext } from "./context.js";
import type { DispatchOptions } from "./options.js";
import { stagedBroadEvidence } from "./staged-broad-evidence.js";

type ObservationAdapter = Extract<AdapterSnapshot, { output: "observations" }>;

function recordCacheEvent(
  checkId: string,
  kind: "cache_bypass" | "cache_hit" | "cache_miss",
): void {
  recordPerformance({ checkId, kind, durationMs: 0 });
}

function hasCurrentDependencies(
  checkId: string,
  set: CheckObservationSet,
  runContext: CheckRunContext,
): boolean {
  return (
    !requiresDependencyInputs(checkId) ||
    validateDependencyInputs(
      set.dependencyInputs,
      runContext,
      checkDefinition(checkId)?.entryPoints ? "knip" : false,
    )
  );
}

/** Cached sets hold no reviewed prose, so some must be collected again. */
function lacksRequestedDetails(
  checkId: string,
  cached: CheckObservationSet,
  runContext: CheckRunContext,
): boolean {
  return (
    hasDiagnosticDetailSession() &&
    runContext.config.reporting.messages === "contextual" &&
    needsContextualDiagnosticDetails(
      cached,
      runContext.mergeComparison !== true,
    ) &&
    SOURCE_BEARING_MESSAGES.has(checkId)
  );
}

function isReusable(
  checkId: string,
  cached: CheckObservationSet,
  runContext: CheckRunContext,
): boolean {
  return (
    !lacksRequestedDetails(checkId, cached, runContext) &&
    cached.checkId === checkId &&
    (!usesCompiler(checkId) ||
      cached.comparisonContext?.status === "comparable") &&
    sameCheckTarget(cached.target, runContext.target) &&
    hasCurrentDependencies(checkId, cached, runContext)
  );
}

/** Says that the displayed coverage came from the cache, and why it is broad. */
async function withCachedCoverage(
  checkId: string,
  set: CheckObservationSet,
  runContext: CheckRunContext,
): Promise<CheckObservationSet> {
  const cached = { kind: "cached" as const, paths: [], total: 0 };
  if (runContext.baseComparison === true)
    return { ...set, coverageEvidence: cached };
  if (set.scopeReason !== "inputs") return set;
  return {
    ...set,
    coverageEvidence:
      (await stagedBroadEvidence(runContext, checkId)) ?? cached,
  };
}

/** Collects one dispatch's observations, through the cache where it may be used. */
class DispatchObservationCollector {
  private readonly sanitizeMessages = createDiagnosticMessageSanitizer();
  private readonly engineIdentities = new Map<string, string | undefined>();
  private readonly keys: DispatchCacheKeys;

  constructor(
    context: DispatchContext,
    private readonly options: DispatchOptions,
  ) {
    this.keys = new DispatchCacheKeys(context);
  }

  async collect(
    adapter: ObservationAdapter,
    runContext: CheckRunContext,
  ): Promise<CheckObservationSet> {
    if (usesProjectEngine(runContext.policy))
      return Reflect.apply(adapter.collect, undefined, [runContext]);
    const engineIdentity = this.mayUseCache(adapter.id, runContext)
      ? this.engineIdentityFor(adapter.id)
      : undefined;
    const { cache } = this.options;
    if (engineIdentity === undefined || cache === undefined) {
      recordCacheEvent(adapter.id, "cache_bypass");
      return this.collectFresh(adapter, runContext);
    }

    let cacheKey: string | undefined;
    try {
      cacheKey = await this.prepareKey(adapter.id, engineIdentity, runContext);
      const reused = await this.reuse(cache, cacheKey, adapter.id, runContext);
      if (reused !== undefined) return reused;
    } catch {
      cacheKey = undefined;
    }

    recordCacheEvent(
      adapter.id,
      cacheKey === undefined ? "cache_bypass" : "cache_miss",
    );
    const collected = await this.collectFresh(adapter, runContext);
    if (
      cacheKey !== undefined &&
      (await this.isStorable(adapter.id, collected, runContext))
    ) {
      const { coverageEvidence: _coverageEvidence, ...cacheable } = collected;
      await cache.set(cacheKey, cacheable).catch(() => undefined);
    }
    return collected;
  }

  private mayUseCache(checkId: string, runContext: CheckRunContext): boolean {
    const comparesAliases =
      runContext.target.kind === "workspace" &&
      (hasWorkspaceAliases(runContext.baselineInspection) ||
        hasWorkspaceAliases(runContext.targetInspection));
    return (
      !comparesAliases &&
      isCacheableObservationCheck(checkId) &&
      (this.options.cache !== undefined ||
        this.options.cacheEngineIdentity !== undefined)
    );
  }

  private engineIdentityFor(checkId: string): string | undefined {
    if (this.options.cacheEngineIdentity !== undefined)
      return this.options.cacheEngineIdentity(checkId);
    if (!this.engineIdentities.has(checkId))
      this.engineIdentities.set(
        checkId,
        observationCacheEngineIdentity(checkId),
      );
    return this.engineIdentities.get(checkId);
  }

  private async collectFresh(
    adapter: ObservationAdapter,
    runContext: CheckRunContext,
  ): Promise<CheckObservationSet> {
    const value = await this.sanitizeMessages(
      await captureDiagnosticDetails(runContext, () =>
        Reflect.apply(adapter.collect, undefined, [runContext]),
      ),
    );
    retainDiagnosticDetails(value);
    const { diagnosticDetails: _privateDetails, ...safe } = value;
    return safe;
  }

  private async prepareKey(
    checkId: string,
    engineIdentity: string,
    runContext: CheckRunContext,
  ): Promise<string> {
    const started = performance.now();
    const cacheKey = await this.keys.keyFor(
      checkId as CheckId,
      engineIdentity,
      runContext,
    );
    recordPerformance({
      checkId,
      kind: "cache_prepare",
      durationMs: performance.now() - started,
    });
    return cacheKey;
  }

  private async reuse(
    cache: ObservationCache,
    cacheKey: string,
    checkId: string,
    runContext: CheckRunContext,
  ): Promise<CheckObservationSet | undefined> {
    const started = performance.now();
    const cached = await cache.get(cacheKey).catch(() => undefined);
    recordPerformance({
      checkId,
      kind: "cache_lookup",
      durationMs: performance.now() - started,
    });
    if (cached === undefined || !isReusable(checkId, cached, runContext))
      return undefined;
    recordCacheEvent(checkId, "cache_hit");
    const safe = await this.sanitizeMessages(
      sanitizeCacheableObservationSet(cached),
    );
    retainDiagnosticDetails(safe);
    return withCachedCoverage(checkId, safe, runContext);
  }

  /** Inputs that changed while collecting must not be stored under this key. */
  private async isStorable(
    checkId: string,
    collected: CheckObservationSet,
    runContext: CheckRunContext,
  ): Promise<boolean> {
    return (
      !runContext.signal.aborted &&
      (!checkDefinition(checkId)?.entryPoints ||
        (await this.keys.matchesSnapshotFiles(collected.dependencyInputs))) &&
      hasCurrentDependencies(checkId, collected, runContext)
    );
  }
}

export type CollectObservations = (
  adapter: ObservationAdapter,
  runContext: CheckRunContext,
) => Promise<CheckObservationSet>;

/** Trusted dispatch-local cache state is never included in adapter contexts. */
export function createDispatchObservationCollector(
  context: DispatchContext,
  options: DispatchOptions,
): CollectObservations {
  const collector = new DispatchObservationCollector(context, options);
  return (adapter, runContext) => collector.collect(adapter, runContext);
}
