import type { ClassMember } from "./class-members.js";
import type { MemberAnchors } from "./member-anchors.js";

function scopeOwner(scope: string): string {
  const segments = scope.split("/");
  return segments.slice(0, -1).join("/");
}

function groupedScopes(
  input: readonly ClassMember[],
): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  for (const member of input) {
    for (const scope of member.scopes) {
      const owner = scopeOwner(scope);
      const group = result.get(owner) ?? new Set<string>();
      group.add(scope);
      result.set(owner, group);
    }
  }
  return result;
}

/** Rewrite the longest paired prefix of a scope path. */
export function remapScope(
  owner: string,
  pairs: ReadonlyMap<string, string>,
): string {
  for (let end = owner.length; end > 0; end = owner.lastIndexOf("/", end - 1)) {
    const prefix = owner.slice(0, end);
    const matched = pairs.get(prefix);
    if (matched !== undefined) return matched + owner.slice(end);
  }
  return owner;
}

interface AnchoredScopes {
  /** Every target scope that anchors suggest for a baseline scope. */
  readonly forward: ReadonlyMap<string, ReadonlySet<string>>;
  /** Baseline scopes with exactly one target scope, in both directions. */
  readonly pairs: Map<string, string>;
}

function anchoredScopes(anchors: MemberAnchors): AnchoredScopes {
  const forward = new Map<string, Set<string>>();
  const backward = new Map<string, Set<string>>();
  for (const [member, candidate] of anchors) {
    for (const [index, scope] of member.scopes.entries()) {
      const matched = candidate.scopes[index]!;
      const choices = forward.get(scope) ?? new Set<string>();
      choices.add(matched);
      forward.set(scope, choices);
      const origins = backward.get(matched) ?? new Set<string>();
      origins.add(scope);
      backward.set(matched, origins);
    }
  }
  const pairs = new Map<string, string>();
  for (const [scope, choices] of forward) {
    const [candidate] = choices;
    if (choices.size === 1 && backward.get(candidate!)?.size === 1)
      pairs.set(scope, candidate!);
  }
  return { forward, pairs };
}

/** Whether anchors leave a sibling ambiguous, or paired outside its owner. */
function contradictsAnchors(
  { forward, pairs }: AnchoredScopes,
  siblings: ReadonlySet<string>,
  candidates: ReadonlySet<string>,
): boolean {
  return [...siblings].some((scope) => {
    const paired = pairs.get(scope);
    return paired === undefined ? forward.has(scope) : !candidates.has(paired);
  });
}

/** Pair the class scopes of one file's baseline and target members. */
export function pairClassScopes(
  baseline: readonly ClassMember[],
  target: readonly ClassMember[],
  anchors: MemberAnchors,
): ReadonlyMap<string, string> {
  const anchored = anchoredScopes(anchors);
  const { pairs } = anchored;
  const pairedTargets = new Set(pairs.values());
  const newScopes = groupedScopes(target);
  // After source anchors, only a single remaining old/new class can be paired
  // without guessing among rewritten siblings. Equal counts do not prove order.
  for (const [owner, siblings] of [...groupedScopes(baseline)].sort(
    ([left], [right]) => left.length - right.length,
  )) {
    const candidates = newScopes.get(remapScope(owner, pairs));
    if (candidates?.size !== siblings.size) continue;
    if (contradictsAnchors(anchored, siblings, candidates)) continue;
    const unmatchedOld = [...siblings].filter((scope) => !pairs.has(scope));
    const unmatchedNew = [...candidates].filter(
      (scope) => !pairedTargets.has(scope),
    );
    if (unmatchedOld.length === 1 && unmatchedNew.length === 1) {
      pairs.set(unmatchedOld[0]!, unmatchedNew[0]!);
      pairedTargets.add(unmatchedNew[0]!);
    }
  }
  return pairs;
}
