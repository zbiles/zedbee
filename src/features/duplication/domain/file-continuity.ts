import type { DuplicationSourceIndex, SourceToken } from "./source-tokens.js";

function sameToken(a: SourceToken, b: SourceToken): boolean {
  return a.kind === b.kind && a.text === b.text;
}

/** How a valid target file lines up with its valid baseline file. */
export interface FileContinuity {
  readonly prefix: number;
  readonly suffix: number;
  readonly nextLength: number;
  readonly priorLength: number;
  readonly equal: boolean;
}

function commonPrefix(
  next: readonly SourceToken[],
  prior: readonly SourceToken[],
): number {
  let prefix = 0;
  while (
    prefix < next.length &&
    prefix < prior.length &&
    sameToken(next[prefix]!, prior[prefix]!)
  )
    prefix++;
  return prefix;
}

function commonSuffix(
  next: readonly SourceToken[],
  prior: readonly SourceToken[],
  prefix: number,
): number {
  let suffix = 0;
  while (
    suffix < next.length - prefix &&
    suffix < prior.length - prefix &&
    sameToken(
      next[next.length - suffix - 1]!,
      prior[prior.length - suffix - 1]!,
    )
  )
    suffix++;
  return suffix;
}

export function fileContinuity(
  targetSources: DuplicationSourceIndex,
  baselineSources: DuplicationSourceIndex,
  previousPath: (file: string) => string,
  mode: string,
): Map<string, FileContinuity> {
  const continuity = new Map<string, FileContinuity>();
  for (const [file, source] of targetSources) {
    const prior = baselineSources.get(previousPath(file));
    if (!source.valid || !prior?.valid) continue;
    const prefix = commonPrefix(source.tokens, prior.tokens);
    continuity.set(file, {
      prefix,
      suffix: commonSuffix(source.tokens, prior.tokens, prefix),
      nextLength: source.tokens.length,
      priorLength: prior.tokens.length,
      equal:
        mode === "mild"
          ? prefix === source.tokens.length && prefix === prior.tokens.length
          : source.text === prior.text,
    });
  }
  return continuity;
}

/** Where an unchanged run of target tokens began in the baseline file. */
export function previousOrdinal(
  mapping: FileContinuity | undefined,
  ordinal: number,
  length: number,
): number | undefined {
  if (mapping === undefined) return undefined;
  if (ordinal + length <= mapping.prefix) return ordinal;
  if (ordinal >= mapping.nextLength - mapping.suffix)
    return ordinal + mapping.priorLength - mapping.nextLength;
  return undefined;
}
