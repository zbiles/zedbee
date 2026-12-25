import { checkDefinition } from "./check-definitions.js";

export function checkLabel(checkId: string): string {
  return checkDefinition(checkId)?.label ?? checkId;
}
