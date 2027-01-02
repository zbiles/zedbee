import type { ResolvedCheckPolicy } from "../../../../core/configuration/resolved-config.js";
import { isCheckId } from "../../../../core/catalog/check-ids.js";
import { checkLabel } from "../../../../core/catalog/check-label.js";
import type {
  CheckAdapter,
  CheckApplicability,
  InspectionContext,
} from "../../../../core/checks/contract/adapter.js";
import { inspectionContext, type DispatchContext } from "./context.js";
import { compareCodeUnits } from "../../../../shared/compare.js";
import {
  sanitizeCheckTarget,
  type CheckTarget,
} from "../../../../core/catalog/check-target.js";
import { settleIncomplete, type DispatchSchedule } from "./schedule.js";
import {
  CheckIncompleteError,
  incompleteErrorDetails,
} from "../../../../core/checks/failures/incomplete-error.js";
import { resolveInspectionPolicy } from "./policy-scheduling.js";
import { projectWorkspaceComparison } from "../../../../core/checks/contract/workspace-comparison.js";

/** An enabled adapter together with what its inspection established. */
export interface InspectedAdapter {
  readonly adapter: CheckAdapter;
  readonly checkContext: DispatchContext;
  readonly policy: ResolvedCheckPolicy;
  readonly applicability: CheckApplicability;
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

function resolvePolicyForInspection(
  schedule: DispatchSchedule,
  checkId: string,
): ResolvedCheckPolicy | undefined {
  try {
    return inspectionPolicy(schedule.context, checkId);
  } catch {
    settleIncomplete(
      schedule,
      {
        checkId,
        code: "POLICY_RESOLUTION_FAILED",
        message: `${checkLabel(checkId)} could not resolve its repository policy.`,
        remediation:
          "Check the repository configuration and run zedbee doctor.",
      },
      null,
    );
    return undefined;
  }
}

function settleInspectionFailure(
  schedule: DispatchSchedule,
  checkId: string,
  policy: ResolvedCheckPolicy,
  error: unknown,
): void {
  if (error instanceof CheckIncompleteError) {
    settleIncomplete(
      schedule,
      { checkId, ...incompleteErrorDetails(error) },
      policy,
    );
    return;
  }
  settleIncomplete(
    schedule,
    {
      checkId,
      code: "ADAPTER_INSPECTION_FAILED",
      message: `${checkLabel(checkId)} could not determine whether it applies.`,
      remediation: "Check the repository configuration and run zedbee doctor.",
    },
    null,
  );
}

function sortedTargets(
  targets: readonly CheckTarget[],
): readonly CheckTarget[] {
  return targets
    .map(sanitizeCheckTarget)
    .sort((left, right) => compareCodeUnits(left.id, right.id));
}

/** Sorts what a check said about its scope, and makes its names safe to show. */
function inReportOrder(applicability: CheckApplicability): CheckApplicability {
  const { independentTargets = [], unchangedLintTargets = [] } = applicability;
  const {
    uncoveredPaths = [],
    unownedPaths = [],
    outputFolderPaths = [],
  } = applicability;
  return {
    ...applicability,
    ...(applicability.applies
      ? { targets: sortedTargets(applicability.targets) }
      : {}),
    independentTargets: sortedTargets(independentTargets),
    unchangedLintTargets: sortedTargets(unchangedLintTargets),
    uncoveredPaths: uncoveredPaths.toSorted(compareCodeUnits),
    unownedPaths: unownedPaths.toSorted(compareCodeUnits),
    outputFolderPaths: outputFolderPaths.toSorted(compareCodeUnits),
  };
}

/**
 * Resolves the adapter's policy and asks whether it applies. Returns undefined
 * when the check is disabled or its failure has already been recorded.
 */
export async function inspectAdapter(
  schedule: DispatchSchedule,
  adapter: CheckAdapter,
): Promise<InspectedAdapter | undefined> {
  if (!mayBeEnabled(schedule.context, adapter.id)) return undefined;
  const policy = resolvePolicyForInspection(schedule, adapter.id);
  if (policy === undefined) return undefined;
  const checkContext =
    adapter.language === "python"
      ? schedule.adapterContext
      : projectWorkspaceComparison(schedule.adapterContext, adapter.id);
  try {
    const applicability = inReportOrder(
      await adapter.inspect(
        inspectionContext(checkContext, adapter.id, policy),
      ),
    );
    return { adapter, checkContext, policy, applicability };
  } catch (error) {
    settleInspectionFailure(schedule, adapter.id, policy, error);
    return undefined;
  }
}
