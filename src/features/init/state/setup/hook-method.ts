import type { InitProposal } from "#src/features/init/contract/types.js";

export function fixedMethodText({ hook, hookSelection }: InitProposal): string {
  if (hookSelection === "tracked")
    return "Tracked hooks and worktree support selected.";
  return hook === "raw"
    ? "Local — this checkout only"
    : "Reuse the existing hook integration.";
}
export function canChooseOwner({ hookChoices }: InitProposal): boolean {
  return (
    hookChoices?.includes("tracked") === true &&
    (hookChoices.includes("raw") || hookChoices.includes("husky"))
  );
}
