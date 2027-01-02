import type { CheckId } from "../../../../core/catalog/check-ids.js";
import type { ResolvedCheckPolicy } from "../../../../core/configuration/resolved-config.js";
import { checkLabel } from "../../../../core/catalog/check-label.js";
import type { CheckTarget } from "../../../../core/catalog/check-target.js";
import { recordPerformance } from "../../../../core/performance/scan-performance.js";
import type { ApplicableCheck } from "../../../../core/checks/contract/adapter.js";
import type { InspectedAdapter } from "./inspection.js";
import {
  settleIncomplete,
  settleSkipped,
  type DispatchSchedule,
} from "./schedule.js";
import { executionResult } from "./execution-result.js";
import { executeDispatchTarget } from "./target.js";
import { incompleteResult } from "../../../../core/checks/results/incomplete-result.js";
import { resolveScheduledTargetPolicy } from "./policy-scheduling.js";
import { SettingsConflictError } from "../../../../core/configuration/settings-conflict.js";
import { sanitizeCheckResult } from "../../../../core/checks/results/sanitize-result.js";

/** Reports a target whose policy failed with the same events as a run target. */
function settleTargetPolicyFailure(
  { clock, emit, settled }: DispatchSchedule,
  checkId: string,
  target: CheckTarget,
  error: unknown,
): void {
  const label = checkLabel(checkId);
  const queuedAt = clock();
  emit({
    type: "check-queued",
    checkId,
    target: target.id,
    timestamp: queuedAt,
  });
  const startedAt = clock();
  emit({
    type: "check-running",
    checkId,
    target: target.id,
    timestamp: startedAt,
  });
  const result = incompleteResult({
    checkId,
    target: target.id,
    durationMs: 0,
    code: "TARGET_POLICY_FAILED",
    ...(error instanceof SettingsConflictError
      ? {
          message: `${label} has settings that cannot be used. ${error.message}`,
          remediation: "Correct .zedbeerc.jsonc, stage it, and try again.",
        }
      : {
          message: `${label} could not resolve policy for ${target.id}.`,
          remediation: "Check the target configuration and run zedbee doctor.",
        }),
  });
  const execution = executionResult(result, null, { target });
  emit({
    type: "check-completed",
    checkId,
    target: target.id,
    timestamp: clock(),
    result: sanitizeCheckResult(result),
  });
  settled.push(Promise.resolve(execution));
}

interface TargetJob {
  readonly applicability: ApplicableCheck;
  readonly target: CheckTarget;
  readonly policy: ResolvedCheckPolicy;
}

function scheduleTargetJob(
  schedule: DispatchSchedule,
  { adapter, checkContext }: InspectedAdapter,
  { applicability, target, policy }: TargetJob,
): void {
  const { clock, collectObservations, emit, options } = schedule;
  schedule.scheduledTargets.push({ checkId: adapter.id, target });
  schedule.jobs.push(async (queuedAt) => {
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
    return executeDispatchTarget({
      adapter,
      context: checkContext,
      target,
      policy,
      requiresBaseline: applicability.requiresBaseline,
      clock,
      emit,
      collectObservations,
      collectFixes: options.collectFixes === true,
    });
  });
}

/** Queues one job per enabled target of an applicable check. */
export async function scheduleTargets(
  schedule: DispatchSchedule,
  inspected: InspectedAdapter,
  applicability: ApplicableCheck,
): Promise<void> {
  const { adapter, checkContext } = inspected;
  const { targets } = applicability;
  if (targets.length === 0) {
    settleIncomplete(
      schedule,
      {
        checkId: adapter.id,
        code: "ADAPTER_TARGETS_MISSING",
        message: `${checkLabel(adapter.id)} could not determine which selected targets to analyze.`,
        remediation:
          "Check the selected paths and repository configuration, then retry.",
      },
      null,
    );
    return;
  }
  let excludedTargets = 0;
  for (const target of targets) {
    let policy: ResolvedCheckPolicy | undefined;
    try {
      policy = await resolveScheduledTargetPolicy(schedule.context.config, {
        checkId: adapter.id as CheckId,
        target,
        context: checkContext,
        policyForFile: checkContext.policyForFile,
      });
    } catch (error) {
      settleTargetPolicyFailure(schedule, adapter.id, target, error);
      continue;
    }
    if (policy === undefined) {
      excludedTargets += 1;
      continue;
    }
    scheduleTargetJob(schedule, inspected, { applicability, target, policy });
  }
  if (excludedTargets === targets.length) {
    settleSkipped(
      schedule,
      {
        checkId: adapter.id,
        skipReason: "No applicable targets enabled by configuration",
      },
      null,
    );
  }
}
