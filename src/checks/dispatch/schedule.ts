import type { CheckTarget } from "../../catalog/check-target.js";
import type { CheckResult } from "../../findings/types.js";
import type { ResolvedCheckPolicy } from "../../configuration/resolved-config.js";
import type { CheckExecutionResult } from "../contract/adapter.js";
import type { createDispatchObservationCollector } from "./cache.js";
import type { DispatchContext } from "./context.js";
import { executionResult } from "./target.js";
import type { DispatchOptions } from "./dispatcher.js";
import type { ScanEvent } from "./events.js";
import {
  incompleteResult,
  type IncompleteResultInput,
} from "../results/incomplete-result.js";

/** Shared inputs and accumulated work for one dispatch preparation. */
export interface DispatchSchedule {
  /** The caller's context, used for policy decisions made before scheduling. */
  readonly context: DispatchContext;
  /** The immutable snapshot of that context handed to adapters. */
  readonly adapterContext: DispatchContext;
  readonly options: DispatchOptions;
  readonly clock: () => number;
  readonly emit: (event: ScanEvent) => void;
  readonly collectObservations: ReturnType<
    typeof createDispatchObservationCollector
  >;
  /** Check IDs that also have a Python adapter in this dispatch. */
  readonly pythonChecks: ReadonlySet<string>;
  readonly hasChangedJs: boolean;
  /** Results already decided during preparation, in reporting order. */
  readonly settled: Promise<CheckExecutionResult>[];
  readonly jobs: ((queuedAt: number) => Promise<CheckExecutionResult>)[];
  readonly scheduledTargets: { checkId: string; target: CheckTarget }[];
}

type ReportPolicy = Readonly<ResolvedCheckPolicy> | null;

function settleResult(
  schedule: DispatchSchedule,
  result: CheckResult,
  policy: ReportPolicy,
): void {
  schedule.settled.push(Promise.resolve(executionResult(result, policy)));
}

/** Records a check that preparation could not complete. */
export function settleIncomplete(
  schedule: DispatchSchedule,
  input: Omit<IncompleteResultInput, "durationMs">,
  policy: ReportPolicy,
): void {
  settleResult(schedule, incompleteResult({ durationMs: 0, ...input }), policy);
}

/** Records a check, or one of its targets, that has nothing to run. */
export function settleSkipped(
  schedule: DispatchSchedule,
  skip: {
    readonly checkId: string;
    readonly target?: string;
    readonly skipReason: string;
  },
  policy: ReportPolicy,
): void {
  settleResult(
    schedule,
    {
      checkId: skip.checkId,
      ...(skip.target === undefined ? {} : { target: skip.target }),
      status: "skipped",
      durationMs: 0,
      findings: [],
      skipReason: skip.skipReason,
    },
    policy,
  );
}
