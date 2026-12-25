import {
  validateCompilerScopeProofs,
  releaseCompilerScopeProofs,
} from "./typescript/compiler-scope-graph.js";
import pLimit from "p-limit";
import type { CheckAdapter, CheckExecutionResult } from "./adapter.js";
import type { ScanEvent } from "./events.js";
import { compareCodeUnits } from "../core/compare.js";
import { checkLabel } from "../core/check-label.js";
import type { ObservationCache } from "./cache/store.js";
import {
  adapterBaseContext,
  type DispatchContext,
} from "./dispatch-context.js";
import { snapshotAdapter } from "./dispatch-adapter.js";
import { createDispatchObservationCollector } from "./dispatch-cache.js";
import { settleInspectionCoverage } from "./dispatch-coverage.js";
import { inspectAdapter } from "./dispatch-inspection.js";
import {
  settleIncomplete,
  type DispatchSchedule,
} from "./dispatch-schedule.js";
import { scheduleTargets } from "./dispatch-target-scheduling.js";

export interface DispatchOptions {
  clock?: () => number;
  onEvent?: (event: ScanEvent) => void;
  cache?: ObservationCache;
  cacheEngineIdentity?: (checkId: string) => string | undefined;
  /** Invoke adapter fix providers after staged findings receive policy filtering. */
  collectFixes?: boolean;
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

function createDispatchSchedule(
  adapterSnapshots: readonly ReturnType<typeof snapshotAdapter>[],
  context: DispatchContext,
  adapterContext: DispatchContext,
  options: DispatchOptions,
): DispatchSchedule {
  return {
    context,
    adapterContext,
    options,
    clock: options.clock ?? performance.now.bind(performance),
    emit: (event) => {
      try {
        options.onEvent?.(event);
      } catch {
        // Observers are display-only and must not change scan execution.
      }
    },
    collectObservations: createDispatchObservationCollector(
      adapterContext,
      options,
    ),
    pythonChecks: new Set(
      adapterSnapshots.flatMap((snapshot) =>
        snapshot.valid && snapshot.adapter.output === "python"
          ? [snapshot.adapter.id]
          : [],
      ),
    ),
    hasChangedJs: [...context.changeSet.files.values()].some(
      (file) =>
        file.status !== "deleted" &&
        /\.(?:[cm]?[jt]s|[jt]sx)$/u.test(file.path),
    ),
    settled: [],
    jobs: [],
    scheduledTargets: [],
  };
}

async function scheduleAdapter(
  schedule: DispatchSchedule,
  snapshot: ReturnType<typeof snapshotAdapter>,
): Promise<void> {
  if (!snapshot.valid) {
    settleIncomplete(
      schedule,
      {
        checkId: snapshot.id,
        code: "ADAPTER_INVALID",
        message: `${checkLabel(snapshot.id)} has an invalid adapter definition.`,
        remediation:
          "Check the installed Zedbee version and run zedbee doctor.",
      },
      null,
    );
    return;
  }
  const inspected = await inspectAdapter(schedule, snapshot.adapter);
  if (inspected === undefined) return;
  settleInspectionCoverage(schedule, inspected);
  const { applicability } = inspected;
  if (applicability.applies)
    await scheduleTargets(schedule, inspected, applicability);
}

export async function prepareCheckDispatch(
  adapters: readonly CheckAdapter[],
  context: DispatchContext,
  options: DispatchOptions = {},
): Promise<PreparedCheckDispatch> {
  // Bounded producers retain only four active adapter inputs. Worker/class
  // scheduling belongs to the shared executor, including its four-worker mode.
  const limit = pLimit(4);
  const adapterContext = adapterBaseContext(context);
  const adapterSnapshots = adapters.map(snapshotAdapter);
  const schedule = createDispatchSchedule(
    adapterSnapshots,
    context,
    adapterContext,
    options,
  );
  for (const snapshot of adapterSnapshots)
    await scheduleAdapter(schedule, snapshot);

  const { jobs, scheduledTargets, settled } = schedule;
  const plan: PreparedCheckDispatch = Object.freeze({
    hasJobs: jobs.length > 0,
    scheduledTargets: Object.freeze(scheduledTargets),
  });
  preparedExecutions.set(plan, async () => {
    try {
      const results = await Promise.all([
        ...settled,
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
