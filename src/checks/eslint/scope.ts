import { MANAGED_SOURCE_PATH } from "../../core/project/source-paths.js";
import { classifyCompilerChanges } from "../compiler/change-inputs.js";
import type { InspectionContext } from "../contract/adapter.js";
import type { ResolvedCheckPolicy } from "../../core/configuration/resolved-config.js";

/** A non-source edit can change lint configuration or its dependencies. */
export async function isChangedSourceLintScope(
  context: InspectionContext & {
    readonly policy: Readonly<ResolvedCheckPolicy>;
  },
): Promise<boolean> {
  if (
    context.changeSet.isEmpty ||
    context.mergeComparison ||
    context.policy.when === "always"
  )
    return false;
  const classification = await classifyCompilerChanges(context);
  return (
    classification.complete &&
    !classification.requiresBroadComparison &&
    classification.localNpmInputs.size === 0 &&
    classification.unclassifiedPaths.size === 0 &&
    [...context.changeSet.files.values()].some(
      ({ path, previousPath }) =>
        MANAGED_SOURCE_PATH.test(path) ||
        (previousPath !== undefined && MANAGED_SOURCE_PATH.test(previousPath)),
    )
  );
}
