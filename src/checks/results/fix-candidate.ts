import type {
  ExactFixCheckId,
  FormatFixCheckId,
} from "../../core/catalog/fixable-checks.js";
import type { FormattingSettings } from "../../core/configuration/checks/formatting.js";
import type { FormattingFixSelection } from "../prettier/project-types.js";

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
