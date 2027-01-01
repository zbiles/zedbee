import { lineRuns, type LineRun } from "../../../shared/line-runs.js";
import type { SourceToken } from "./source-tokens.js";
import type { TokenSpan } from "./token-span.js";

/** A copy in the old version of a file, by its place in the list of copies. */
export interface OldCopy extends TokenSpan {
  readonly index: number;
}

/** Lines up two versions of a file by their tokens, however they are laid out. */
export function tokenRuns(
  before: readonly SourceToken[],
  after: readonly SourceToken[],
): readonly LineRun[] {
  const asLines = (tokens: readonly SourceToken[]) =>
    tokens.map(({ text }) => `${JSON.stringify(text)}\n`).join("");
  return lineRuns(asLines(before), asLines(after));
}

/** How many tokens of the new copy were already in the old one. */
function keptTokens(
  runs: readonly LineRun[],
  old: TokenSpan,
  next: TokenSpan,
): number {
  let kept = 0;
  for (const run of runs) {
    if (!run.unchanged) continue;
    const oldStart = run.baselineStart - 1;
    const shift = run.targetStart - run.baselineStart;
    const start = Math.max(oldStart + shift, old.start + shift, next.start);
    const end = Math.min(
      oldStart + shift + run.baselineCount,
      old.start + shift + old.tokens.length,
      next.start + next.tokens.length,
    );
    kept += Math.max(0, end - start);
  }
  return kept;
}

/**
 * The old copy that this one is an edit of. Most of it must be the same code,
 * and it must not have grown, since that means more of it is duplicated.
 */
export function editedCopy(
  runs: readonly LineRun[],
  copies: readonly OldCopy[],
  next: TokenSpan,
): OldCopy | undefined {
  let best: OldCopy | undefined;
  let most = next.tokens.length / 2;
  for (const old of copies) {
    if (old.tokens.length < next.tokens.length) continue;
    const kept = keptTokens(runs, old, next);
    if (kept > most) {
      best = old;
      most = kept;
    }
  }
  return best;
}
