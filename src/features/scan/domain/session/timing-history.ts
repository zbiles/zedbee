import type { PreparedCheckDispatch } from "../../../../checks/dispatch/dispatcher.js";
import type { RepositoryInspection } from "../../../../core/project/types.js";
import { LIMITS } from "../../../../shared/settings/limits.js";
import { scanTimingScope, stagedLineCounts } from "../timing-scope.js";
import type { AnalyzeInput } from "./dispatch-context.js";
import type { SessionRun } from "./session-run.js";

/** Tell the timing observer how large this scan is. It never affects the scan. */
export async function reportTimingScope(
  { options, signal }: SessionRun,
  { git, config, changeSet }: AnalyzeInput,
  prepared: PreparedCheckDispatch,
  targetInspection: RepositoryInspection,
): Promise<void> {
  if (
    options.onTimingScope === undefined ||
    options.mergeComparison ||
    options.baseRef !== undefined ||
    changeSet.files.size > 100
  )
    return;
  try {
    const numstat = await git.run(
      [
        "diff",
        "--cached",
        "--numstat",
        "-z",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        ...(git.selectedComparison === undefined
          ? []
          : [git.selectedComparison.diffBase]),
      ],
      { maxOutputBytes: LIMITS.git.indexQueryBytes, signal },
    );
    const lineCounts = stagedLineCounts(numstat.stdout);
    if (lineCounts === undefined) return;
    await options.onTimingScope(
      scanTimingScope({
        policy: config,
        files: [...changeSet.files.values()],
        checks: prepared.scheduledTargets,
        workspaceSizes: targetInspection.workspaces.map(
          (workspace) => workspace.sourceFiles.length,
        ),
        lineCounts,
      }),
      config.reporting.temporaryReportMaxAge,
    );
  } catch {
    // Timing history is advisory.
  }
}
