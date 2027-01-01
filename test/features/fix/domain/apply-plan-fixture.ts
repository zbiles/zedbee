import { fixPlanFile } from "../../../helpers/fix-plan.js";
import { createHash } from "node:crypto";
import type { PreparedFixPlan } from "../../../../src/features/fix/contract/types.js";

export function digest(source: string): string {
  return createHash("sha256").update(source, "utf8").digest("hex");
}

export function prepared(
  root: string,
  file: string,
  workingSource: string,
  candidates: PreparedFixPlan["candidates"],
): PreparedFixPlan {
  return {
    repositoryRoot: root,
    candidates,
    hasStagedChanges: true,
    temporaryReportMaxAgeMs: 60_000,
    publicPlan: {
      target: "index",
      selectedChecks: ["lint"],
      exitCode: 0,
      checks: [],
      summary: { fixes: 1, files: 1, blocking: 1, warnings: 0, skipped: 0 },
      files: [fixPlanFile({ path: file, fixes: 1, hasUnstagedChanges: true })],
      items: [],
    },
    workingFiles: new Map([
      [
        file,
        {
          path: file,
          sha256: digest(workingSource),
          content: workingSource,
          mode: 0o644,
          hasUnstagedChanges: true,
        },
      ],
    ]),
  };
}
