import { checkDefinition } from "#src/core/catalog/check-definitions.js";
import type { CheckId } from "#src/core/catalog/check-ids.js";
import type { InitProposal } from "../contract/types.js";

/** Checks the project's own ESLint decides once it is the engine. */
export function controlledByProjectEslint(
  check: CheckId,
  engine: InitProposal["eslintEngine"],
): boolean {
  return (
    engine === "project" &&
    checkDefinition(check)?.replacedByProjectEslint === true
  );
}
