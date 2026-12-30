import { posix } from "node:path";
import picomatch from "picomatch";
import { invalidData } from "./package-manifest.js";
import type { SnapshotRegistry } from "./snapshot-registry.js";

function normalizeWorkspacePattern(pattern: string): string {
  const negated = pattern.startsWith("!");
  const rawPattern = negated ? pattern.slice(1) : pattern;
  const normalized = rawPattern
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "");
  if (
    normalized === "" ||
    normalized.startsWith("/") ||
    /^[A-Za-z]:\//.test(normalized) ||
    normalized.split("/").includes("..")
  ) {
    throw invalidData("workspace configuration");
  }
  return negated ? `!${normalized}` : normalized;
}

export function compileWorkspacePatterns(input: readonly string[]) {
  const normalized = input.map(normalizeWorkspacePattern);
  const positive = normalized.filter((pattern) => !pattern.startsWith("!"));
  const negative = normalized
    .filter((pattern) => pattern.startsWith("!"))
    .map((pattern) => pattern.slice(1));
  try {
    const includes = positive.map((pattern) =>
      picomatch(pattern, { dot: true }),
    );
    const excludes = negative.map((pattern) =>
      picomatch(pattern, { dot: true }),
    );
    return {
      length: normalized.length,
      bases: positive.map((pattern) => picomatch.scan(pattern).base),
      matches: (path: string) =>
        includes.some((match) => match(path)) &&
        !excludes.some((match) => match(path)),
    };
  } catch {
    throw invalidData("workspace configuration");
  }
}

const compiledWorkspacePatterns = new WeakMap<
  readonly string[],
  ReturnType<typeof compileWorkspacePatterns>
>();

export function matchesWorkspacePattern(
  path: string,
  patterns: readonly string[],
): boolean {
  if (!Object.isFrozen(patterns))
    return compileWorkspacePatterns(patterns).matches(path);
  let compiled = compiledWorkspacePatterns.get(patterns);
  if (compiled === undefined) {
    compiled = compileWorkspacePatterns(patterns);
    compiledWorkspacePatterns.set(patterns, compiled);
  }
  return compiled.matches(path);
}

export function validateWorkspaceSearchLinks(
  registry: SnapshotRegistry,
  patterns: ReturnType<typeof compileWorkspacePatterns>,
  relativeRoot = ".",
): void {
  const { bases } = patterns;
  for (const [path, failure] of registry.unavailableSymlinks ?? []) {
    // An excluded file cannot be a workspace directory. Required source and
    // configuration paths are checked separately by repository inspection.
    if (failure.reason === "excluded-symlink" && failure.targetKind === "file")
      continue;
    const local = posix.relative(relativeRoot, path);
    if (local === ".." || local.startsWith("../")) continue;
    if (
      bases.some(
        (base) =>
          base === "" ||
          base === local ||
          local.startsWith(`${base}/`) ||
          base.startsWith(`${local}/`),
      )
    )
      throw failure;
  }
}

export type CompiledPatterns = ReturnType<typeof compileWorkspacePatterns>;
