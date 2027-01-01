import { pathMatcher } from "../../shared/path-matcher.js";
import type { ResolvedConfig } from "./resolved-config.js";

export interface UnmatchedPattern {
  readonly pattern: string;
  /** A similar pattern that does match, when there is one. */
  readonly suggestion?: string;
}

/** The file patterns a person wrote. Setup writes others that may go stale. */
function writtenPatterns({ overrides, exclusions }: ResolvedConfig): string[] {
  return [
    ...overrides
      .filter(({ generated }) => generated === undefined)
      .flatMap(({ files, excludeFiles = [] }) => [...files, ...excludeFiles]),
    // Ignore-file lines are often copied from elsewhere and may match nothing.
    ...exclusions
      .filter(({ syntax }) => syntax !== "gitignore")
      .flatMap(({ files }) => files),
  ];
}

/**
 * What the pattern would mean in an ignore file, where "gen" covers the folder
 * and "*.gen.ts" covers every folder.
 */
function ignoreFileMeanings(pattern: string): readonly string[] {
  const path = pattern.replace(/\/$/u, "");
  const anywhere = path.includes("/") ? [] : [`**/${path}`, `**/${path}/**`];
  return [`${path}/**`, ...anywhere];
}

/** Patterns in the settings that select none of these files. */
export function unmatchedPatterns(
  config: ResolvedConfig,
  paths: readonly string[],
): readonly UnmatchedPattern[] {
  const matchesSome = (pattern: string) => paths.some(pathMatcher([pattern]));
  return [...new Set(writtenPatterns(config))]
    .filter((pattern) => !matchesSome(pattern))
    .map((pattern) => {
      const suggestion = ignoreFileMeanings(pattern).find(matchesSome);
      return suggestion === undefined ? { pattern } : { pattern, suggestion };
    });
}
