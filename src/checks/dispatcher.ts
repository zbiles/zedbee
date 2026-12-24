import { displayRepositoryPath } from "../core/display-text.js";
import {
  hasOnlyChangedPythonFiles,
  PYTHON_SOURCE_SKIP_REASON,
} from "./applicability.js";
import { projectWorkspaceComparison } from "./workspace-comparison.js";
import {
  validateCompilerScopeProofs,
  releaseCompilerScopeProofs,
} from "./typescript/compiler-scope-graph.js";
import { recordPerformance } from "../diagnostics/scan-performance.js";
import pLimit from "p-limit";
import { type CheckId, type ResolvedCheckPolicy } from "../config/schema.js";
import { isCheckId } from "../core/check-ids.js";
import type {
  CheckAdapter,
  CheckExecutionResult,
  InspectionContext,
} from "./adapter.js";
import type { ScanEvent } from "./events.js";
import { sanitizeCheckResult } from "./sanitize-result.js";
import { incompleteResult } from "./incomplete-result.js";
import {
  CheckIncompleteError,
  incompleteErrorDetails,
} from "./incomplete-error.js";
import { compareCodeUnits } from "../core/compare.js";
import { checkLabel } from "../core/check-label.js";
import type { ObservationCache } from "./cache/store.js";
import {
  resolveInspectionPolicy,
  resolveScheduledTargetPolicy,
} from "./policy-scheduling.js";
import {
  adapterBaseContext,
  immutablePolicy,
  inspectionContext,
  type DispatchContext,
} from "./dispatch-context.js";
import { snapshotAdapter, snapshotApplicability } from "./dispatch-adapter.js";
import { createDispatchObservationCollector } from "./dispatch-cache.js";
import { executeDispatchTarget, executionResult } from "./dispatch-target.js";

export interface DispatchOptions {
  clock?: () => number;
  onEvent?: (event: ScanEvent) => void;
  cache?: ObservationCache;
  cacheEngineIdentity?: (checkId: string) => string | undefined;
  /** Invoke adapter fix providers after staged findings receive policy filtering. */
  collectFixes?: boolean;
}

function checkPolicy(
  context: InspectionContext,
  checkId: string,
): ResolvedCheckPolicy | undefined {
  const checks = context.config.checks as unknown as Readonly<
    Record<string, ResolvedCheckPolicy | undefined>
  >;
  return checks[checkId];
}

function mayBeEnabled(context: InspectionContext, checkId: string): boolean {
  const policy = checkPolicy(context, checkId);
  if (policy === undefined) return false;
  if (policy.severity !== "off") return true;
  if (!isCheckId(checkId)) return false;
  return context.config.overrides.some(
    (override) =>
      override.checks[checkId]?.severity !== undefined &&
      override.checks[checkId]?.severity !== "off",
  );
}

function inspectionPolicy(
  context: InspectionContext,
  checkId: string,
): ResolvedCheckPolicy | undefined {
  const root = checkPolicy(context, checkId);
  if (root === undefined || !isCheckId(checkId)) return root;
  return resolveInspectionPolicy(context.config, checkId);
}

function compareResults(
  left: CheckExecutionResult,
  right: CheckExecutionResult,
): number {
  return (
    compareCodeUnits(left.result.checkId, right.result.checkId) ||
    compareCodeUnits(left.result.target ?? "", right.result.target ?? "")
  );
}

export interface PreparedCheckDispatch {
  readonly hasJobs: boolean;
  readonly scheduledTargets: readonly {
    checkId: string;
    target: import("../core/check-target.js").CheckTarget;
  }[];
}
const preparedExecutions = new WeakMap<
  PreparedCheckDispatch,
  () => Promise<CheckExecutionResult[]>
>();

export function executePreparedCheckDispatch(
  plan: PreparedCheckDispatch,
): Promise<CheckExecutionResult[]> {
  const execute = preparedExecutions.get(plan);
  if (execute === undefined)
    throw new TypeError("Invalid or consumed dispatch plan");
  preparedExecutions.delete(plan);
  return execute();
}

export async function dispatchChecks(
  adapters: readonly CheckAdapter[],
  context: DispatchContext,
  options: DispatchOptions = {},
): Promise<CheckExecutionResult[]> {
  return executePreparedCheckDispatch(
    await prepareCheckDispatch(adapters, context, options),
  );
}

export async function prepareCheckDispatch(
  adapters: readonly CheckAdapter[],
  context: DispatchContext,
  options: DispatchOptions = {},
): Promise<PreparedCheckDispatch> {
  const clock = options.clock ?? performance.now.bind(performance);
  const emit = (event: ScanEvent): void => {
    try {
      options.onEvent?.(event);
    } catch {
      // Observers are display-only and must not change scan execution.
    }
  };
  // Bounded producers retain only four active adapter inputs. Worker/class
  // scheduling belongs to the shared executor, including its four-worker mode.
  const limit = pLimit(4);
  const adapterContext = adapterBaseContext(context);
  const collectObservations = createDispatchObservationCollector(
    adapterContext,
    options,
  );

  const scheduled: Promise<CheckExecutionResult>[] = [];
  const jobs: ((queuedAt: number) => Promise<CheckExecutionResult>)[] = [];
  const scheduledTargets: {
    checkId: string;
    target: import("../core/check-target.js").CheckTarget;
  }[] = [];
  const adapterSnapshots = adapters.map(snapshotAdapter);
  const pythonChecks = new Set(
    adapterSnapshots.flatMap((snapshot) =>
      snapshot.valid && snapshot.adapter.output === "python"
        ? [snapshot.adapter.id]
        : [],
    ),
  );
  const hasChangedJs = [...context.changeSet.files.values()].some(
    (file) =>
      file.status !== "deleted" && /\.(?:[cm]?[jt]s|[jt]sx)$/u.test(file.path),
  );
  for (const snapshot of adapterSnapshots) {
    if (!snapshot.valid) {
      const label = checkLabel(snapshot.id);
      scheduled.push(
        Promise.resolve(
          executionResult(
            incompleteResult({
              checkId: snapshot.id,
              durationMs: 0,
              code: "ADAPTER_INVALID",
              message: `${label} has an invalid adapter definition.`,
              remediation:
                "Check the installed Zedbee version and run zedbee doctor.",
            }),
            null,
          ),
        ),
      );
      continue;
    }
    const adapter = snapshot.adapter;
    if (!mayBeEnabled(context, adapter.id)) {
      continue;
    }

    let inspectPolicy: ResolvedCheckPolicy | undefined;
    try {
      inspectPolicy = inspectionPolicy(context, adapter.id);
    } catch {
      const label = checkLabel(adapter.id);
      scheduled.push(
        Promise.resolve(
          executionResult(
            incompleteResult({
              checkId: adapter.id,
              durationMs: 0,
              code: "POLICY_RESOLUTION_FAILED",
              message: `${label} could not resolve its repository policy.`,
              remediation:
                "Check the repository configuration and run zedbee doctor.",
            }),
            null,
          ),
        ),
      );
      continue;
    }
    if (inspectPolicy === undefined) continue;
    const inspectExecutionPolicy = immutablePolicy(adapter.id, inspectPolicy);
    const checkContext =
      adapter.output === "python"
        ? adapterContext
        : projectWorkspaceComparison(adapterContext, adapter.id);
    let applicability;
    try {
      applicability = snapshotApplicability(
        await Reflect.apply(adapter.inspect, undefined, [
          inspectionContext(checkContext, adapter.id, inspectPolicy),
        ]),
      );
    } catch (error) {
      const label = checkLabel(adapter.id);
      scheduled.push(
        Promise.resolve(
          executionResult(
            error instanceof CheckIncompleteError
              ? incompleteResult({
                  checkId: adapter.id,
                  durationMs: 0,
                  ...incompleteErrorDetails(error),
                })
              : incompleteResult({
                  checkId: adapter.id,
                  durationMs: 0,
                  code: "ADAPTER_INSPECTION_FAILED",
                  message: `${label} could not determine whether it applies.`,
                  remediation:
                    "Check the repository configuration and run zedbee doctor.",
                }),
            error instanceof CheckIncompleteError
              ? inspectExecutionPolicy
              : null,
          ),
        ),
      );
      continue;
    }

    const uncoveredPaths = applicability.uncoveredPaths ?? [];
    if (uncoveredPaths.length > 0) {
      scheduled.push(
        Promise.resolve(
          executionResult(
            incompleteResult({
              checkId: adapter.id,
              durationMs: 0,
              code: "PROJECT_NOT_DISCOVERED",
              path: uncoveredPaths[0]!,
              paths: uncoveredPaths,
              message:
                "Changed source files are present without a discovered project owner in the selected target.",
              remediation:
                "Verify that the selected target contains the project's package.json and that project discovery includes its source files, then retry.",
            }),
            inspectExecutionPolicy,
          ),
        ),
      );
    }
    const unownedPaths = applicability.unownedPaths ?? [];
    if (unownedPaths.length > 0) {
      const visiblePaths: string[] = [];
      let length = 0;
      for (const path of unownedPaths) {
        const safePath = displayRepositoryPath(path);
        if (length + safePath.length > 3000) break;
        visiblePaths.push(safePath);
        length += safePath.length + 2;
      }
      const remaining = unownedPaths.length - visiblePaths.length;
      const pathSummary = `${visiblePaths.join(", ")}${remaining > 0 ? ` (+${remaining} more)` : ""}`;
      scheduled.push(
        Promise.resolve(
          executionResult(
            {
              checkId: adapter.id,
              status: "skipped",
              durationMs: 0,
              findings: [],
              skipReason: `No project owner for changed source: ${pathSummary}`,
            },
            inspectExecutionPolicy,
          ),
        ),
      );
    }
    for (const target of applicability.independentTargets ?? []) {
      scheduled.push(
        Promise.resolve(
          executionResult(
            {
              checkId: adapter.id,
              target: target.id,
              status: "skipped",
              durationMs: 0,
              findings: [],
              skipReason:
                "Workspace compiler inputs are independent of the selected changes",
            },
            inspectExecutionPolicy,
          ),
        ),
      );
    }

    const suppressVacantNative =
      adapter.output !== "python" &&
      isCheckId(adapter.id) &&
      pythonChecks.has(adapter.id) &&
      !hasChangedJs &&
      inspectPolicy.when !== "always" &&
      [...context.changeSet.files.values()].some(
        (file) =>
          file.status !== "deleted" &&
          /\.pyi?$/u.test(file.path) &&
          context.policyForFile(adapter.id as CheckId, file.path, "target")
            .severity !== "off" &&
          (adapter.id !== "formatting" ||
            context.policyForFile("formatting", file.path, "target").engine !==
              "project"),
      );
    for (const target of suppressVacantNative
      ? []
      : (applicability.unchangedLintTargets ?? [])) {
      scheduled.push(
        Promise.resolve(
          executionResult(
            {
              checkId: adapter.id,
              target: target.id,
              status: "skipped",
              durationMs: 0,
              findings: [],
              skipReason: hasOnlyChangedPythonFiles(checkContext)
                ? PYTHON_SOURCE_SKIP_REASON
                : "No changed source files require lint in this workspace",
            },
            inspectExecutionPolicy,
          ),
        ),
      );
    }

    if (!applicability.applies) {
      if (
        suppressVacantNative &&
        !applicability.independentTargets?.length &&
        !uncoveredPaths.length
      )
        continue;
      if (
        applicability.independentTargets?.length ||
        applicability.unchangedLintTargets?.length ||
        uncoveredPaths.length > 0 ||
        unownedPaths.length > 0
      )
        continue;
      scheduled.push(
        Promise.resolve(
          executionResult(
            {
              checkId: adapter.id,
              status: "skipped",
              durationMs: 0,
              findings: [],
              skipReason: applicability.reason,
            },
            inspectExecutionPolicy,
          ),
        ),
      );
      continue;
    }

    const targets = applicability.targets;
    if (targets.length === 0) {
      const label = checkLabel(adapter.id);
      scheduled.push(
        Promise.resolve(
          executionResult(
            incompleteResult({
              checkId: adapter.id,
              durationMs: 0,
              code: "ADAPTER_TARGETS_MISSING",
              message: `${label} could not determine which selected targets to analyze.`,
              remediation:
                "Check the selected paths and repository configuration, then retry.",
            }),
            null,
          ),
        ),
      );
      continue;
    }
    let excludedTargets = 0;
    for (const target of targets) {
      let policy: ResolvedCheckPolicy;
      try {
        const scheduledPolicy = await resolveScheduledTargetPolicy(
          context.config,
          adapter.id as CheckId,
          target,
          checkContext,
          checkContext.policyForFile,
        );
        if (scheduledPolicy === undefined) {
          excludedTargets += 1;
          continue;
        }
        policy = scheduledPolicy;
      } catch {
        const label = checkLabel(adapter.id);
        const queuedAt = clock();
        emit({
          type: "check-queued",
          checkId: adapter.id,
          target: target.id,
          timestamp: queuedAt,
        });
        const startedAt = clock();
        emit({
          type: "check-running",
          checkId: adapter.id,
          target: target.id,
          timestamp: startedAt,
        });
        const result = incompleteResult({
          checkId: adapter.id,
          target: target.id,
          durationMs: 0,
          code: "TARGET_POLICY_FAILED",
          message: `${label} could not resolve policy for ${target.id}.`,
          remediation: "Check the target configuration and run zedbee doctor.",
        });
        const execution = executionResult(result, null, target);
        emit({
          type: "check-completed",
          checkId: adapter.id,
          target: target.id,
          timestamp: clock(),
          result: sanitizeCheckResult(result),
        });
        scheduled.push(Promise.resolve(execution));
        continue;
      }
      const executionPolicy = immutablePolicy(adapter.id, policy);

      scheduledTargets.push({ checkId: adapter.id, target });
      jobs.push(async (queuedAt) => {
        recordPerformance({
          checkId: adapter.id,
          kind: "dispatcher",
          durationMs: performance.now() - queuedAt,
        });
        if (applicability.networkDisclosure !== undefined) {
          emit({
            type: "network-disclosure",
            checkId: adapter.id,
            target: target.id,
            timestamp: clock(),
            services: applicability.networkDisclosure.services,
            metadata: applicability.networkDisclosure.metadata,
          });
        }

        emit({
          type: "check-queued",
          checkId: adapter.id,
          target: target.id,
          timestamp: clock(),
        });
        return executeDispatchTarget(
          adapter,
          checkContext,
          target,
          executionPolicy,
          applicability.requiresBaseline,
          {
            clock,
            emit,
            collectObservations,
            collectFixes: options.collectFixes === true,
          },
        );
      });
    }
    if (excludedTargets === targets.length) {
      scheduled.push(
        Promise.resolve(
          executionResult(
            {
              checkId: adapter.id,
              status: "skipped",
              durationMs: 0,
              findings: [],
              skipReason: "No applicable targets enabled by configuration",
            },
            null,
          ),
        ),
      );
    }
  }

  const plan: PreparedCheckDispatch = Object.freeze({
    hasJobs: jobs.length > 0,
    scheduledTargets: Object.freeze(scheduledTargets),
  });
  preparedExecutions.set(plan, async () => {
    try {
      const results = await Promise.all([
        ...scheduled,
        ...jobs.map((job) => {
          const queuedAt = performance.now();
          return limit(() => job(queuedAt));
        }),
      ]);
      await validateCompilerScopeProofs(adapterContext);
      return results.sort(compareResults);
    } finally {
      releaseCompilerScopeProofs(adapterContext);
    }
  });
  return plan;
}
