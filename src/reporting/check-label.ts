import { checkDefinition } from "../core/check-definitions.js";
export { checkLabel } from "../core/check-label.js";

export function findingCheckLabel(checkId: string): string {
  if (checkId === "zedbee") return "Zedbee";
  return checkDefinition(checkId)?.tool ?? checkId;
}
