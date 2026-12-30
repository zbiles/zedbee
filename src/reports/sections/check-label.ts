import { checkDefinition } from "../../catalog/check-definitions.js";
export { checkLabel } from "../../catalog/check-label.js";

export function findingCheckLabel(checkId: string): string {
  if (checkId === "zedbee") return "Zedbee";
  return checkDefinition(checkId)?.tool ?? checkId;
}
