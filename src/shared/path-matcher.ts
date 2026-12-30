import picomatch from "picomatch";

/** Matches paths, dotfiles included, that fit an include and no exclude pattern. */
export function pathMatcher(
  include: readonly string[],
  exclude: readonly string[] = [],
): (path: string) => boolean {
  const compile = (pattern: string) => picomatch(pattern, { dot: true });
  const includes = include.map(compile);
  const excludes = exclude.map(compile);
  return (path) =>
    includes.some((match) => match(path)) &&
    !excludes.some((match) => match(path));
}
