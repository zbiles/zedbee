import { normalizeRepositoryRelativePath } from "#src/shared/repository-path.js";
import { compareCodeUnits } from "#src/shared/compare.js";
import type { CheckId } from "#src/core/catalog/check-ids.js";
import type { ResolvedConfig } from "#src/core/configuration/resolved-config.js";
import type { ChangeSet } from "#src/core/git/change-set.js";
import { createFilePolicyResolver } from "#src/core/configuration/file-policy.js";
import { baselineRenameMap } from "#src/core/git/comparison/baseline-renames.js";

function targetPolicyPaths(
  paths: readonly string[],
  renames: ReadonlyMap<string, string>,
): readonly string[] {
  return [
    ...new Set(
      paths.map((path) => {
        const normalized = normalizeRepositoryRelativePath(path);
        return renames.get(normalized) ?? normalized;
      }),
    ),
  ].sort(compareCodeUnits);
}

type EffectiveBehaviorFingerprint = Readonly<{
  repository: unknown;
  files: readonly Readonly<{ path: string; policy: unknown }>[];
}>;

/** Build once for an immutable dispatch, and only when a cache key is needed. */
export function createEffectiveBehaviorFingerprint(
  config: ResolvedConfig,
  changeSet: ChangeSet,
): (
  checkId: CheckId,
  paths: readonly string[],
) => EffectiveBehaviorFingerprint {
  const policyForFile = createFilePolicyResolver(config, changeSet);
  const renames = baselineRenameMap(changeSet);
  return (checkId, paths) => ({
    repository: { profile: config.profile, policy: config.checks[checkId] },
    files: targetPolicyPaths(paths, renames).map((path) => ({
      path,
      policy: policyForFile(checkId, path, "target"),
    })),
  });
}
