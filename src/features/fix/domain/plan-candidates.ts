import { defined } from "../../../shared/defined.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import { offeredOnWorkingText } from "./working-text-check.js";
import {
  createExactEditMapping,
  overlappingExactEdits,
} from "./exact-edits.js";
import type { FixPlanItem, WorkingFilePreview } from "../contract/types.js";
import type {
  CheckFixCandidate,
  ExactFileFixCandidate,
  ExactFixEdit,
  FormatFileFixCandidate,
} from "../../../core/checks/contract/fix-candidate.js";
import type { FixableCheckId } from "../../../core/catalog/fixable-checks.js";

interface FixPlanItemDraft {
  readonly checkId: FixableCheckId;
  readonly file: string;
  readonly findingIds: readonly string[];
  readonly scope: "finding" | "working-file";
  readonly fixes: number;
  readonly status: "applicable" | "skipped";
  readonly reason?: string;
  readonly severities: readonly Readonly<{
    findingId: string;
    severity: "warning" | "error";
  }>[];
}

function itemForExact(
  candidate: ExactFileFixCandidate,
  edits: readonly ExactFixEdit[],
  reason?: string,
): FixPlanItemDraft {
  return Object.freeze({
    checkId: candidate.checkId,
    file: candidate.file,
    findingIds: Object.freeze([
      ...new Set(edits.map((edit) => edit.findingId)),
    ]),
    scope: "finding" as const,
    fixes: edits.length,
    status:
      reason === undefined ? ("applicable" as const) : ("skipped" as const),
    ...defined({ reason }),
    severities: Object.freeze(
      edits.map((edit) => ({
        findingId: edit.findingId,
        severity: edit.severity,
      })),
    ),
  });
}

function itemForFormatting(
  candidate: FormatFileFixCandidate,
  reason?: string,
): FixPlanItemDraft {
  return Object.freeze({
    checkId: candidate.checkId,
    file: candidate.file,
    findingIds: Object.freeze([...new Set(candidate.findingIds)]),
    scope: "working-file" as const,
    fixes: 1,
    status:
      reason === undefined ? ("applicable" as const) : ("skipped" as const),
    ...defined({ reason }),
    severities: Object.freeze(
      candidate.findingIds.map((findingId, index) => ({
        findingId,
        severity: candidate.severities[index]!,
      })),
    ),
  });
}

function finalizeItems(
  drafts: readonly FixPlanItemDraft[],
): readonly FixPlanItem[] {
  const countedFindings = new Set<string>();
  return Object.freeze(
    drafts
      .map((draft): FixPlanItem => {
        const severities = new Map<string, "warning" | "error">();
        for (const entry of draft.severities) {
          if (
            severities.get(entry.findingId) !== "error" ||
            entry.severity === "error"
          ) {
            severities.set(entry.findingId, entry.severity);
          }
        }
        const unique = [...severities].filter(([findingId]) => {
          if (countedFindings.has(findingId)) return false;
          countedFindings.add(findingId);
          return true;
        });
        return Object.freeze({
          checkId: draft.checkId,
          file: draft.file,
          findingIds: draft.findingIds,
          scope: draft.scope,
          fixes: draft.fixes,
          blocking: unique.filter(([, severity]) => severity === "error")
            .length,
          warnings: unique.filter(([, severity]) => severity === "warning")
            .length,
          status: draft.status,
          ...defined({ reason: draft.reason }),
        });
      })
      .sort(compareItems),
  );
}

function compareItems(left: FixPlanItem, right: FixPlanItem): number {
  return (
    compareCodeUnits(left.file, right.file) ||
    compareCodeUnits(left.checkId, right.checkId) ||
    compareCodeUnits(left.scope, right.scope) ||
    compareCodeUnits(left.findingIds[0] ?? "", right.findingIds[0] ?? "")
  );
}

interface PlannedCandidates {
  readonly candidates: readonly CheckFixCandidate[];
  readonly items: readonly FixPlanItem[];
}

const WORKING_OVERLAP_REASON = "Working changes overlap a managed exact fix.";
const OUTDATED_FIX_REASON =
  "Unstaged changes mean this fix may no longer be right.";
const MAPPING_LIMIT_REASON =
  "Managed exact fixes could not be mapped within the preview time limit.";
const MANAGED_OVERLAP_REASON = "Managed exact fixes overlap each other.";
const INCOMPATIBLE_BASE_REASON =
  "Managed exact fixes use incompatible staged sources.";

function exactCandidatesByFile(
  candidates: readonly CheckFixCandidate[],
): Map<string, ExactFileFixCandidate[]> {
  const exactByFile = new Map<string, ExactFileFixCandidate[]>();
  for (const candidate of candidates) {
    if (candidate.kind !== "exact-file") continue;
    const existing = exactByFile.get(candidate.file);
    if (existing === undefined) exactByFile.set(candidate.file, [candidate]);
    else existing.push(candidate);
  }
  return exactByFile;
}

function markFileReasons(
  exactCandidates: readonly ExactFileFixCandidate[],
  preview: WorkingFilePreview | undefined,
  reasons: Map<ExactFixEdit, string>,
): void {
  const baseSource = exactCandidates[0]!.baseSource;
  const edits = exactCandidates.flatMap((candidate) => candidate.edits);
  if (
    exactCandidates.some((candidate) => candidate.baseSource !== baseSource)
  ) {
    for (const edit of edits) reasons.set(edit, INCOMPATIBLE_BASE_REASON);
    return;
  }
  for (const edit of overlappingExactEdits(edits)) {
    reasons.set(edit, MANAGED_OVERLAP_REASON);
  }
  const mapping =
    preview === undefined
      ? undefined
      : createExactEditMapping(baseSource, preview.content);
  const unmappedReason =
    preview !== undefined && mapping === undefined
      ? MAPPING_LIMIT_REASON
      : WORKING_OVERLAP_REASON;
  for (const candidate of exactCandidates) {
    const isOffered = offeredOnWorkingText(candidate, preview);
    for (const edit of candidate.edits) {
      if (reasons.has(edit)) continue;
      const place = mapping?.mapEdit(edit);
      if (preview === undefined || place === undefined)
        reasons.set(edit, unmappedReason);
      else if (!place.isApplied && !isOffered({ ...edit, ...place }))
        reasons.set(edit, OUTDATED_FIX_REASON);
    }
  }
}

function exactEditReasons(
  candidates: readonly CheckFixCandidate[],
  workingFiles: ReadonlyMap<string, WorkingFilePreview>,
): ReadonlyMap<ExactFixEdit, string> {
  const reasons = new Map<ExactFixEdit, string>();
  for (const [file, exactCandidates] of exactCandidatesByFile(candidates)) {
    markFileReasons(exactCandidates, workingFiles.get(file), reasons);
  }
  return reasons;
}

function partitionByReason(
  edits: readonly ExactFixEdit[],
  reasons: ReadonlyMap<ExactFixEdit, string>,
): Map<string | undefined, ExactFixEdit[]> {
  const partitions = new Map<string | undefined, ExactFixEdit[]>();
  for (const edit of edits) {
    const reason = reasons.get(edit);
    const partition = partitions.get(reason);
    if (partition === undefined) partitions.set(reason, [edit]);
    else partition.push(edit);
  }
  return partitions;
}

export function planCandidates(
  candidates: readonly CheckFixCandidate[],
  workingFiles: ReadonlyMap<string, WorkingFilePreview>,
  /** Why a file's working copy cannot be fixed, for each such file. */
  unreadable: ReadonlyMap<string, string> = new Map(),
): PlannedCandidates {
  const reasons = exactEditReasons(candidates, workingFiles);
  const itemDrafts: FixPlanItemDraft[] = [];
  const applicable: CheckFixCandidate[] = [];
  for (const candidate of candidates) {
    const fileReason = unreadable.get(candidate.file);
    if (fileReason !== undefined) {
      itemDrafts.push(
        candidate.kind === "format-file"
          ? itemForFormatting(candidate, fileReason)
          : itemForExact(candidate, candidate.edits, fileReason),
      );
      continue;
    }
    if (candidate.kind === "format-file") {
      itemDrafts.push(itemForFormatting(candidate));
      applicable.push(candidate);
      continue;
    }
    for (const [reason, partition] of partitionByReason(
      candidate.edits,
      reasons,
    )) {
      itemDrafts.push(itemForExact(candidate, partition, reason));
    }
    const edits = candidate.edits.filter((edit) => !reasons.has(edit));
    if (edits.length > 0) {
      applicable.push(
        Object.freeze({ ...candidate, edits: Object.freeze(edits) }),
      );
    }
  }
  return Object.freeze({
    candidates: Object.freeze(applicable),
    items: finalizeItems(itemDrafts),
  });
}
