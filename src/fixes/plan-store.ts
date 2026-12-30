import { defined } from "../shared/defined.js";
import { LIMITS } from "../shared/settings/limits.js";
import { renderFixPlanJson } from "./public-plan.js";
import type { PreparedFixPlan } from "./types.js";
import type { TemporaryReportStore } from "../reports/temporary/common.js";
import type { TemporaryReportResult } from "../reports/temporary/common.js";

export async function maintainPlan(
  plan: PreparedFixPlan,
  store: TemporaryReportStore,
  persistCompletePlan: boolean,
  diagnostics = false,
): Promise<TemporaryReportResult> {
  const json =
    persistCompletePlan &&
    (plan.publicPlan.items.length > LIMITS.fixes.compactDetails ||
      plan.publicPlan.files.length > LIMITS.fixes.confirmationFiles)
      ? renderFixPlanJson(plan.publicPlan)
      : undefined;
  try {
    return await store.maintain({
      repositoryRoot: plan.repositoryRoot,
      maxAgeMs: plan.temporaryReportMaxAgeMs,
      reportKind: "fix-plan",
      ...(diagnostics ? { diagnostics: true } : {}),
      ...defined({ json }),
    });
  } catch {
    return {
      warnings: [
        {
          code: "TEMP_REPORT_WRITE_FAILED",
          message: "The temporary fix plan could not be maintained.",
        },
      ],
    };
  }
}
