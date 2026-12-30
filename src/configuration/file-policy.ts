import { baselineRenameMap } from "../git/comparison/baseline-renames.js";
import ignore from "ignore";
import picomatch from "picomatch";
import { normalizeRepositoryRelativePath } from "../shared/repository-path.js";
import type { ChangeSet } from "../git/change-set.js";
import type { CheckId } from "./schema.js";
import type {
  PathExclusion,
  ResolvedCheckPolicies,
  ResolvedCheckPolicyPatch,
  ResolvedConfig,
  ResolvedPolicyOverride,
} from "./resolved-config.js";
import {
  assertEffectiveFormattingPolicy,
  mergePolicyPatch,
} from "./target-policy.js";

export type SnapshotSide = "baseline" | "target";

export interface FilePolicyResolver {
  <K extends CheckId>(
    checkId: K,
    repositoryPath: string,
    side: SnapshotSide,
  ): Readonly<ResolvedCheckPolicies[K]>;
  pathExclusionsForFile?: <K extends CheckId>(
    checkId: K,
    repositoryPath: string,
    side: SnapshotSide,
  ) => readonly PathExclusion[];
  pathExclusionsForPath?: (
    repositoryPath: string,
    side: SnapshotSide,
  ) => readonly PathExclusion[];
}

function toMatchers(
  patterns: readonly string[],
): readonly ((path: string) => boolean)[] {
  return patterns.map((pattern) => picomatch(pattern, { dot: true }));
}

function normalizeTargetPath(
  renames: ReadonlyMap<string, string>,
  repositoryPath: string,
  side: SnapshotSide,
): string {
  const normalizedPath = normalizeRepositoryRelativePath(repositoryPath);
  return side === "baseline"
    ? (renames.get(normalizedPath) ?? normalizedPath)
    : normalizedPath;
}

interface PathExclusionMatcher {
  readonly exclusion: PathExclusion;
  matches(path: string): boolean;
}

function exclusionMatcher(exclusion: PathExclusion): PathExclusionMatcher {
  if (exclusion.syntax === "gitignore") {
    const rules = ignore().add([...exclusion.files]);
    const prefix = exclusion.basePath === "." ? "" : `${exclusion.basePath}/`;
    return {
      exclusion,
      matches: (path) =>
        path.startsWith(prefix) &&
        path.length > prefix.length &&
        rules.ignores(path.slice(prefix.length)),
    };
  }
  const patterns = toMatchers(exclusion.files);
  return {
    exclusion,
    matches: (path) => patterns.some((match) => match(path)),
  };
}

/** Applies overrides and exclusions to one file at a time. */
class FilePolicies {
  private readonly renames: ReadonlyMap<string, string>;
  private readonly overrides: readonly {
    readonly checks: ResolvedPolicyOverride["checks"];
    readonly matches: ReturnType<typeof toMatchers>;
    readonly excludes: ReturnType<typeof toMatchers>;
  }[];
  private readonly exclusions: readonly PathExclusionMatcher[];

  constructor(
    private readonly config: ResolvedConfig,
    changeSet: ChangeSet,
    private readonly alternatePath:
      ((path: string, side: SnapshotSide) => string) | undefined,
  ) {
    this.renames = baselineRenameMap(changeSet);
    this.overrides = config.overrides.map((override) => ({
      checks: override.checks,
      matches: toMatchers(override.files),
      excludes: toMatchers(override.excludeFiles ?? []),
    }));
    this.exclusions = config.pathExclusions.map(exclusionMatcher);
  }

  resolve<K extends CheckId>(
    checkId: K,
    repositoryPath: string,
    side: SnapshotSide,
  ): Readonly<ResolvedCheckPolicies[K]> {
    const paths = this.candidatePaths(repositoryPath, side);
    const matched = this.matchingPatches(checkId, paths);
    if (checkId === "formatting")
      assertEffectiveFormattingPolicy(this.config, matched);
    let policy = mergePolicyPatch(this.config.checks[checkId], {}) as Readonly<
      ResolvedCheckPolicies[K]
    >;
    for (const patch of matched) policy = mergePolicyPatch(policy, patch);
    const excluded = this.exclusions.some(
      ({ exclusion, matches }) =>
        exclusion.checks.includes(checkId) && paths.some(matches),
    );
    return excluded ? { ...policy, severity: "off" } : policy;
  }

  exclusionsForPath(
    repositoryPath: string,
    side: SnapshotSide,
  ): readonly PathExclusion[] {
    const paths = this.candidatePaths(repositoryPath, side);
    return Object.freeze(
      this.exclusions
        .filter(({ matches }) => paths.some(matches))
        .map(({ exclusion }) => exclusion),
    );
  }

  private matchingPatches(
    checkId: CheckId,
    paths: readonly string[],
  ): readonly ResolvedCheckPolicyPatch[] {
    return this.overrides.flatMap(({ checks, matches, excludes }) => {
      const patch = checks[checkId];
      return patch !== undefined &&
        matches.some((match) => paths.some(match)) &&
        !excludes.some((match) => paths.some(match))
        ? [patch]
        : [];
    });
  }

  private candidatePaths(
    repositoryPath: string,
    side: SnapshotSide,
  ): readonly string[] {
    const targetPath = normalizeTargetPath(this.renames, repositoryPath, side);
    const alternate = this.alternatePath?.(targetPath, side);
    return alternate !== undefined && alternate !== targetPath
      ? [targetPath, alternate]
      : [targetPath];
  }
}

export function createFilePolicyResolver(
  config: ResolvedConfig,
  changeSet: ChangeSet,
  alternatePath?: (path: string, side: SnapshotSide) => string,
): FilePolicyResolver {
  const policies = new FilePolicies(config, changeSet, alternatePath);
  const resolve = <K extends CheckId>(
    checkId: K,
    repositoryPath: string,
    side: SnapshotSide,
  ): Readonly<ResolvedCheckPolicies[K]> =>
    policies.resolve(checkId, repositoryPath, side);
  resolve.pathExclusionsForPath = (
    repositoryPath: string,
    side: SnapshotSide,
  ): readonly PathExclusion[] =>
    policies.exclusionsForPath(repositoryPath, side);
  resolve.pathExclusionsForFile = <K extends CheckId>(
    checkId: K,
    repositoryPath: string,
    side: SnapshotSide,
  ): readonly PathExclusion[] =>
    Object.freeze(
      policies
        .exclusionsForPath(repositoryPath, side)
        .filter(({ checks }) => checks.includes(checkId)),
    );
  return Object.freeze(resolve);
}
