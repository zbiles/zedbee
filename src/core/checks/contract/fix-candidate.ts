import type {
  ExactFixCheckId,
  FormatFixCheckId,
} from "#src/core/catalog/fixable-checks.js";
import type { FormattingSettings } from "#src/core/configuration/checks/formatting.js";
import type { FormattingFixSelection } from "./project-prettier.js";

export interface TextReplacement {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

export interface ExactFixEdit extends TextReplacement {
  readonly findingId: string;
  readonly severity: "warning" | "error";
}

/** Every fix the same rules offer for a file that has unstaged changes. */
export interface WorkingTextFixes {
  readonly sha256: string;
  readonly fixes: readonly TextReplacement[];
}

export interface ExactFileFixCandidate {
  readonly kind: "exact-file";
  readonly checkId: ExactFixCheckId;
  readonly file: string;
  readonly baseSource: string;
  readonly edits: readonly ExactFixEdit[];
  /** Present when the working file differs from `baseSource`. */
  readonly working?: WorkingTextFixes;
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
