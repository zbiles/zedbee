import type { LineRange } from "../../../core/git/change-set.js";
import type { ClassMember } from "./class-members.js";
import type { LineDelta } from "./unchanged-lines.js";

/** Target members by the baseline member with the same source. */
export type MemberAnchors = ReadonlyMap<ClassMember, ClassMember>;

/** Target members that share one source text. */
interface SourceGroup {
  readonly members: ClassMember[];
  readonly unedited: ClassMember[];
  readonly uneditedByLines: Map<string, ClassMember[]>;
}

function groupBySource(
  target: readonly ClassMember[],
  addedRanges: readonly LineRange[],
): ReadonlyMap<string, SourceGroup> {
  const groups = new Map<string, SourceGroup>();
  for (const member of target) {
    let group = groups.get(member.sourceKey);
    if (group === undefined) {
      group = { members: [], unedited: [], uneditedByLines: new Map() };
      groups.set(member.sourceKey, group);
    }
    group.members.push(member);
    const { startLine, endLine } = member.span.entity;
    if (
      addedRanges.some(({ start, end }) => startLine <= end && endLine >= start)
    )
      continue;
    group.unedited.push(member);
    const lines = `${startLine}:${endLine}`;
    const atLines = group.uneditedByLines.get(lines);
    if (atLines === undefined) group.uneditedByLines.set(lines, [member]);
    else atLines.push(member);
  }
  return groups;
}

function countBySource(
  members: readonly ClassMember[],
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const { sourceKey } of members)
    counts.set(sourceKey, (counts.get(sourceKey) ?? 0) + 1);
  return counts;
}

/** The one member the evidence singles out: same lines, then sole survivor. */
function findAnchor(
  member: ClassMember,
  group: SourceGroup,
  uniqueBefore: boolean,
  lineDelta: LineDelta,
): ClassMember | undefined {
  const { startLine, endLine } = member.span.entity;
  const delta = lineDelta(startLine, endLine);
  if (delta !== undefined) {
    const mapped = group.uneditedByLines.get(
      `${startLine + delta}:${endLine + delta}`,
    );
    if (mapped?.length === 1) return mapped[0];
  }
  if (!uniqueBefore) return undefined;
  if (group.unedited.length === 1) return group.unedited[0];
  return group.members.length === 1 ? group.members[0] : undefined;
}

export function anchorMembers(
  baseline: readonly ClassMember[],
  target: readonly ClassMember[],
  lineDelta: LineDelta,
  addedRanges: readonly LineRange[],
): MemberAnchors {
  const groups = groupBySource(target, addedRanges);
  const baselineCounts = countBySource(baseline);
  const anchors = new Map<ClassMember, ClassMember>();
  for (const member of baseline) {
    const group = groups.get(member.sourceKey);
    if (group === undefined) continue;
    const uniqueBefore = baselineCounts.get(member.sourceKey) === 1;
    const anchor = findAnchor(member, group, uniqueBefore, lineDelta);
    if (anchor !== undefined) anchors.set(member, anchor);
  }
  // Source anchors must be one-to-one before they can establish class ownership.
  const anchorCounts = new Map<ClassMember, number>();
  for (const candidate of anchors.values())
    anchorCounts.set(candidate, (anchorCounts.get(candidate) ?? 0) + 1);
  for (const [member, candidate] of anchors) {
    if (anchorCounts.get(candidate)! > 1) anchors.delete(member);
  }
  return anchors;
}
