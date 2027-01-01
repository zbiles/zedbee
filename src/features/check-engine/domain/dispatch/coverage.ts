import { hasPythonChange } from "../../../python/index.js";
import type { CheckId } from "../../../../core/catalog/check-ids.js";
import { isCheckId } from "../../../../core/catalog/check-ids.js";
import { displayRepositoryPath } from "../../../../shared/display-text.js";
import {
  hasOnlyChangedPythonFiles,
  PYTHON_SOURCE_SKIP_REASON,
} from "../../../../core/checks/applicability/changed-python.js";
import type { InspectedAdapter } from "./inspection.js";
import {
  settleIncomplete,
  settleSkipped,
  type DispatchSchedule,
} from "./schedule.js";

function settleUncoveredPaths(
  schedule: DispatchSchedule,
  { adapter, applicability, executionPolicy }: InspectedAdapter,
): void {
  const uncoveredPaths = applicability.uncoveredPaths ?? [];
  if (uncoveredPaths.length === 0) return;
  settleIncomplete(
    schedule,
    {
      checkId: adapter.id,
      code: "PROJECT_NOT_DISCOVERED",
      path: uncoveredPaths[0]!,
      paths: uncoveredPaths,
      message:
        "Changed source files are present without a discovered project owner in the selected target.",
      remediation:
        "Verify that the selected target contains the project's package.json and that project discovery includes its source files, then retry.",
    },
    executionPolicy,
  );
}

function summarizePaths(paths: readonly string[]): string {
  const visiblePaths: string[] = [];
  let length = 0;
  for (const path of paths) {
    const safePath = displayRepositoryPath(path);
    if (length + safePath.length > 3000) break;
    visiblePaths.push(safePath);
    length += safePath.length + 2;
  }
  const remaining = paths.length - visiblePaths.length;
  return `${visiblePaths.join(", ")}${remaining > 0 ? ` (+${remaining} more)` : ""}`;
}

/** Records changed source that is left unchecked, and why. */
function settleSkippedPaths(
  schedule: DispatchSchedule,
  { adapter, applicability, executionPolicy }: InspectedAdapter,
): void {
  const { unownedPaths = [], outputFolderPaths = [] } = applicability;
  for (const [why, paths] of [
    ["No project owner for changed source", unownedPaths],
    ["Not checked, in a build or generated folder", outputFolderPaths],
  ] as const)
    if (paths.length > 0)
      settleSkipped(
        schedule,
        {
          checkId: adapter.id,
          skipReason: `${why}: ${summarizePaths(paths)}`,
        },
        executionPolicy,
      );
}

function settleIndependentTargets(
  schedule: DispatchSchedule,
  { adapter, applicability, executionPolicy }: InspectedAdapter,
): void {
  for (const target of applicability.independentTargets ?? []) {
    settleSkipped(
      schedule,
      {
        checkId: adapter.id,
        target: target.id,
        skipReason:
          "Workspace compiler inputs are independent of the selected changes",
      },
      executionPolicy,
    );
  }
}

/**
 * Whether the Python adapter for the same check covers every relevant change,
 * so the native adapter's "nothing to do" results would only be noise.
 */
function pythonCoversNativeCheck(
  { context, hasChangedJs, pythonChecks }: DispatchSchedule,
  { adapter, inspectPolicy }: InspectedAdapter,
): boolean {
  return (
    adapter.language !== "python" &&
    isCheckId(adapter.id) &&
    pythonChecks.has(adapter.id) &&
    !hasChangedJs &&
    inspectPolicy.when !== "always" &&
    hasPythonChange(
      context.changeSet,
      adapter.id as CheckId,
      context.policyForFile,
    )
  );
}

function settleUnchangedLintTargets(
  schedule: DispatchSchedule,
  { adapter, applicability, checkContext, executionPolicy }: InspectedAdapter,
): void {
  for (const target of applicability.unchangedLintTargets ?? []) {
    settleSkipped(
      schedule,
      {
        checkId: adapter.id,
        target: target.id,
        skipReason: hasOnlyChangedPythonFiles(checkContext)
          ? PYTHON_SOURCE_SKIP_REASON
          : "No changed source files require lint in this workspace",
      },
      executionPolicy,
    );
  }
}

/** Records why a check does not apply unless a specific result already did. */
function settleNotApplicable(
  schedule: DispatchSchedule,
  { adapter, applicability, executionPolicy }: InspectedAdapter,
  suppressVacantNative: boolean,
): void {
  if (applicability.applies) return;
  const hasIndependentTargets = !!applicability.independentTargets?.length;
  const hasUncoveredPaths = !!applicability.uncoveredPaths?.length;
  if (suppressVacantNative && !hasIndependentTargets && !hasUncoveredPaths)
    return;
  if (
    hasIndependentTargets ||
    applicability.unchangedLintTargets?.length ||
    hasUncoveredPaths ||
    applicability.unownedPaths?.length ||
    applicability.outputFolderPaths?.length
  )
    return;
  settleSkipped(
    schedule,
    { checkId: adapter.id, skipReason: applicability.reason },
    executionPolicy,
  );
}

/** Records everything inspection decided without needing to run a target. */
export function settleInspectionCoverage(
  schedule: DispatchSchedule,
  inspected: InspectedAdapter,
): void {
  settleUncoveredPaths(schedule, inspected);
  settleSkippedPaths(schedule, inspected);
  settleIndependentTargets(schedule, inspected);
  const suppressVacantNative = pythonCoversNativeCheck(schedule, inspected);
  if (!suppressVacantNative) settleUnchangedLintTargets(schedule, inspected);
  settleNotApplicable(schedule, inspected, suppressVacantNative);
}
