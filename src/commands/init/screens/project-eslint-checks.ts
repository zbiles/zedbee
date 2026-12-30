import type { CheckId } from "../../../configuration/schema.js";
import type { InitProposal } from "../../../setup/types.js";

/** Checks the project's own ESLint decides once it is the engine. */
export function controlledByProjectEslint(
  check: CheckId,
  engine: InitProposal["eslintEngine"],
): boolean {
  return (
    engine === "project" &&
    (check === "reactCorrectness" || check === "reactAccessibility")
  );
}
