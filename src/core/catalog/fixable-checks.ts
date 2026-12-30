import {
  type CheckIdWith,
  checksWhere,
  checkDefinition,
} from "./check-definitions.js";

export type ExactFixCheckId = CheckIdWith<"fixes", "exact-file">;
export type FormatFixCheckId = CheckIdWith<"fixes", "format-file">;
export type FixableCheckId = ExactFixCheckId | FormatFixCheckId;

export const FIXABLE_CHECK_IDS = Object.freeze([
  ...checksWhere(({ fixes }) => fixes !== undefined),
]) as readonly FixableCheckId[];

export function isExactFixCheck(checkId: unknown): checkId is ExactFixCheckId {
  return (
    typeof checkId === "string" &&
    checkDefinition(checkId)?.fixes === "exact-file"
  );
}

export function isFormatFixCheck(
  checkId: unknown,
): checkId is FormatFixCheckId {
  return (
    typeof checkId === "string" &&
    checkDefinition(checkId)?.fixes === "format-file"
  );
}
