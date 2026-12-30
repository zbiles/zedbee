import type {
  CheckFixCandidate,
  ExactFixEdit,
} from "../../../core/checks/contract/fix-candidate.js";
import type { FixableCheckId } from "../../../core/catalog/fixable-checks.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import { exactFixesOverlap } from "./exact-edits.js";

/** Every selected fix for one working file, and the checks that proposed them. */
export interface FileCandidates {
  readonly file: string;
  readonly candidates: readonly CheckFixCandidate[];
  readonly checkIds: readonly FixableCheckId[];
}

interface CombinedExactEdits {
  readonly baseSource: string | undefined;
  readonly edits: readonly ExactFixEdit[];
  readonly invalid: boolean;
}

export function groupCandidates(
  candidates: readonly CheckFixCandidate[],
): readonly FileCandidates[] {
  const grouped = new Map<string, CheckFixCandidate[]>();
  for (const candidate of candidates) {
    const group = grouped.get(candidate.file);
    if (group === undefined) grouped.set(candidate.file, [candidate]);
    else group.push(candidate);
  }
  return [...grouped.entries()]
    .sort(([left], [right]) => compareCodeUnits(left, right))
    .map(([file, fileCandidates]) => ({
      file,
      candidates: fileCandidates,
      checkIds: fileCandidates.map(({ checkId }) => checkId),
    }));
}

/** One ordered edit list; invalid when edits collide or disagree on their base. */
export function combineExactEdits(
  candidates: readonly CheckFixCandidate[],
): CombinedExactEdits {
  const exact = candidates.filter(
    (candidate) => candidate.kind === "exact-file",
  );
  if (exact.length === 0)
    return { baseSource: undefined, edits: [], invalid: false };
  const baseSource = exact[0]!.baseSource;
  const edits = exact
    .flatMap((candidate) => candidate.edits)
    .sort(
      (left, right) =>
        left.start - right.start ||
        left.end - right.end ||
        compareCodeUnits(left.findingId, right.findingId),
    );
  const invalid =
    exact.some((candidate) => candidate.baseSource !== baseSource) ||
    edits.some(
      (edit, index) => index > 0 && exactFixesOverlap(edits[index - 1]!, edit),
    );
  return { baseSource, edits, invalid };
}
