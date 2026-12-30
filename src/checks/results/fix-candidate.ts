import {
  checkDefinition,
  checksWhere,
  type CheckIdWith,
} from "../../core/catalog/check-definitions.js";
import type { FormattingSettings } from "../../core/configuration/checks/formatting.js";
import type { FormattingFixSelection } from "../prettier/project-types.js";

type ExactFixCheckId = CheckIdWith<"fixes", "exact-file">;
type FormatFixCheckId = CheckIdWith<"fixes", "format-file">;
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

export interface ExactFixEdit {
  readonly findingId: string;
  readonly severity: "warning" | "error";
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

export interface ExactFileFixCandidate {
  readonly kind: "exact-file";
  readonly checkId: ExactFixCheckId;
  readonly file: string;
  readonly baseSource: string;
  readonly edits: readonly ExactFixEdit[];
}

export interface FormatFileFixCandidate {
  readonly kind: "format-file";
  readonly checkId: FormatFixCheckId;
  readonly file: string;
  readonly findingIds: readonly string[];
  readonly severities: readonly ("warning" | "error")[];
  readonly settings: Readonly<FormattingSettings>;
  /** Present on freshly built plans; project selections reference engine identity, not functions. */
  readonly selection?: FormattingFixSelection;
}

export type CheckFixCandidate = ExactFileFixCandidate | FormatFileFixCandidate;
