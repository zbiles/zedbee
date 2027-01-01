import { leavesFolder } from "../../shared/repository-path.js";
import { pathMatcher } from "../../shared/path-matcher.js";
import { posix } from "node:path";
import picomatch from "picomatch";
import { invalidData } from "./package-manifest.js";
import type { SnapshotRegistry } from "../files/snapshot-registry.js";

/** The pattern from the project root, or undefined when it points outside. */
function normalizeWorkspacePattern(pattern: string): string | undefined {
  const negated = pattern.startsWith("!");
  const rawPattern = (negated ? pattern.slice(1) : pattern).replaceAll(
    "\\",
    "/",
  );
  if (rawPattern === "" || /^[A-Za-z]:\//.test(rawPattern)) {
    throw invalidData("workspace configuration");
  }
  // npm reads a leading slash as the project root.
  const normalized = posix
    .normalize(rawPattern.replace(/^\/+/u, "./"))
    .replace(/(?<=.)\/+$/u, "");
  if (normalized === ".." || normalized.startsWith("../")) return undefined;
  return negated ? `!${normalized}` : normalized;
}

export function compileWorkspacePatterns(input: readonly string[]) {
  const normalized = input
    .map(normalizeWorkspacePattern)
    .filter((pattern) => pattern !== undefined);
  const positive = normalized.filter((pattern) => !pattern.startsWith("!"));
  const negative = normalized
    .filter((pattern) => pattern.startsWith("!"))
    .map((pattern) => pattern.slice(1));
  try {
    return {
      length: normalized.length,
      bases: positive.map((pattern) => picomatch.scan(pattern).base),
      matches: pathMatcher(positive, negative),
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
    if (leavesFolder(local)) continue;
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
