import { usesProjectEngine } from "../../../../core/configuration/project-engine.js";
import { usesCompiler } from "../../../../core/catalog/check-definitions.js";
import type { CheckRunContext } from "../../../../core/checks/contract/adapter.js";
import { classifyCompilerChanges } from "../../../../core/checks/compiler/change-inputs.js";
import {
  coverageEvidence,
  type CoverageEvidence,
} from "../../../../core/findings/coverage-evidence.js";

/** Reuse compiler classification only when staged managed checks can be broad due to inputs. */
export async function stagedBroadEvidence(
  context: CheckRunContext,
  checkId: string,
): Promise<CoverageEvidence | undefined> {
  if (
    context.baseComparison ||
    context.mergeComparison ||
    context.policy.when === "always" ||
    !usesCompiler(checkId) ||
    usesProjectEngine(context.policy)
  )
    return undefined;
  try {
    const classification = await classifyCompilerChanges(context);
    if (
      classification.complete &&
      classification.broadPaths.size > 0 &&
      (classification.requiresBroadComparison ||
        classification.localNpmInputs.size > 0 ||
        classification.unclassifiedPaths.size > 0)
    )
      return coverageEvidence("trigger", classification.broadPaths);
  } catch {
    // Display evidence must not affect the check result.
  }
  return undefined;
}
