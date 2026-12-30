import type { DuplicationSourceIndex, SourceToken } from "./source-tokens.js";
import type { NormalizedCloneFragment } from "../contract/types.js";

/** The fragment's tokens and the ordinal of its first token in the file. */
export interface TokenSpan {
  readonly start: number;
  readonly tokens: readonly SourceToken[];
}

function lowerBound(
  tokens: readonly SourceToken[],
  predicate: (token: SourceToken) => boolean,
): number {
  let low = 0,
    high = tokens.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (predicate(tokens[mid]!)) high = mid;
    else low = mid + 1;
  }
  return low;
}

/** Undefined when the source is invalid or no token starts inside the fragment. */
export function tokenSpan(
  location: NormalizedCloneFragment,
  source: DuplicationSourceIndex,
): TokenSpan | undefined {
  const entry = source.get(location.file);
  if (!entry?.valid) return undefined;
  const tokens = entry.tokens;
  const start = lowerBound(
    tokens,
    location.startOffset === undefined
      ? (token) => token.line >= location.startLine
      : (token) => token.start >= location.startOffset!,
  );
  const end = lowerBound(
    tokens,
    location.endOffset === undefined
      ? (token) => token.line > location.endLine
      : (token) => token.end > location.endOffset!,
  );
  return end > start ? { start, tokens: tokens.slice(start, end) } : undefined;
}
