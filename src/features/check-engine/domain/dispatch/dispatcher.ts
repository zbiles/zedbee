import { MANAGED_SOURCE_PATH } from "../../../../core/project/source-paths.js";
import type { CheckTarget } from "../../../../core/catalog/check-target.js";
import {
  assertInstalledPackagesUnchanged,
  forgetInstalledPackages,
} from "../../../../core/checks/compiler/reach/installed-packages.js";
import pLimit from "p-limit";
import type {
  CheckAdapter,
  CheckExecutionResult,
} from "../../../../core/checks/contract/adapter.js";
import { compareCodeUnits } from "../../../../shared/compare.js";
import { adapterBaseContext, type DispatchContext } from "./context.js";
import { createDispatchObservationCollector } from "./observation-collector.js";
import { settleInspectionCoverage } from "./coverage.js";
import { inspectAdapter } from "./inspection.js";
import type { DispatchSchedule } from "./schedule.js";
import { scheduleTargets } from "./target-scheduling.js";
import type { DispatchOptions } from "./options.js";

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
    target: CheckTarget;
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
  adapters: readonly CheckAdapter[],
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
      adapters
        .filter(({ language }) => language === "python")
        .map(({ id }) => id),
    ),
    hasChangedJs: [...context.changeSet.files.values()].some(
      (file) =>
        file.status !== "deleted" && MANAGED_SOURCE_PATH.test(file.path),
    ),
    settled: [],
    jobs: [],
    scheduledTargets: [],
  };
}

async function scheduleAdapter(
  schedule: DispatchSchedule,
  adapter: CheckAdapter,
): Promise<void> {
  const inspected = await inspectAdapter(schedule, adapter);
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
  const schedule = createDispatchSchedule(
    adapters,
    context,
    adapterContext,
    options,
  );
  for (const adapter of adapters) await scheduleAdapter(schedule, adapter);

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
      assertInstalledPackagesUnchanged(adapterContext);
      return results.sort(compareResults);
    } finally {
      forgetInstalledPackages(adapterContext);
    }
  });
  return plan;
}
