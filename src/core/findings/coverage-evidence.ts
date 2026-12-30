import { LIMITS } from "../../shared/settings/limits.js";
import { normalizeRepositoryRelativePath } from "../../shared/repository-path.js";

/** Bound ephemeral presentation evidence before crossing the worker boundary. */
export function coverageEvidence(
  kind: "selected" | "trigger",
  paths: Iterable<string>,
): CoverageEvidence {
  const unique = [...new Set(paths)].sort();
  const safe = unique.filter((path) => {
    try {
      return normalizeRepositoryRelativePath(path) === path;
    } catch {
      return false;
    }
  });
  return {
    kind,
    paths: safe.slice(0, LIMITS.results.coverageSamples),
    total: unique.length,
  };
}

export interface CoverageEvidence {
  readonly kind: "selected" | "trigger" | "cached";
  readonly paths: readonly string[];
  readonly total: number;
}

export function sanitizeCoverageEvidence(
  value: CoverageEvidence,
): CoverageEvidence {
  if (
    !value ||
    !["selected", "trigger", "cached"].includes(value.kind) ||
    !Array.isArray(value.paths) ||
    !Number.isSafeInteger(value.total) ||
    value.total < 0
  )
    throw new TypeError("Invalid coverage evidence");
  if (
    value.kind === "cached" &&
    (value.paths.length !== 0 || value.total !== 0)
  )
    throw new TypeError("Invalid cached coverage evidence");
  const paths: string[] = [];
  for (const path of value.paths.slice(0, LIMITS.results.coverageSamples)) {
    try {
      if (typeof path !== "string" || path.includes("\\")) continue;
      const safe = normalizeRepositoryRelativePath(path);
      if (!paths.includes(safe)) paths.push(safe);
    } catch {
      /* Unsafe names remain counted but are not displayed. */
    }
  }
  if (paths.length > value.total)
    throw new TypeError("Invalid coverage evidence count");
  return Object.freeze({
    kind: value.kind,
    paths: Object.freeze(paths),
    total: value.total,
  });
}
