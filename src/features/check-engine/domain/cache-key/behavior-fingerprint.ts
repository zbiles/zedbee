import { normalizeRepositoryRelativePath } from "../../../../shared/repository-path.js";
import { compareCodeUnits } from "../../../../shared/compare.js";
import type { CheckId } from "../../../../core/catalog/check-ids.js";
import type { ResolvedConfig } from "../../../../core/configuration/resolved-config.js";
import type { ChangeSet } from "../../../../core/git/change-set.js";
import { createFilePolicyResolver } from "../../../../core/configuration/file-policy.js";
import { baselineRenameMap } from "../../../../core/git/comparison/baseline-renames.js";
import { snapshotManagedPolicy } from "../../../../core/configuration/settings-registry.js";
import { immutableConfigurationSnapshot } from "../../../../core/configuration/immutable-configuration.js";

function targetPolicyPaths(
  paths: readonly string[],
  renames: ReadonlyMap<string, string>,
): readonly string[] {
  return Object.freeze(
    [
      ...new Set(
        paths.map((path) => {
          const normalized = normalizeRepositoryRelativePath(path);
          return renames.get(normalized) ?? normalized;
        }),
      ),
    ].sort(compareCodeUnits),
  );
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
  return (checkId, paths) => {
    const files = Object.freeze(
      targetPolicyPaths(paths, renames).map((path) =>
        Object.freeze({
          path,
          policy: snapshotManagedPolicy(
            checkId,
            policyForFile(checkId, path, "target"),
          ),
        }),
      ),
    );
    return immutableConfigurationSnapshot({
      repository: {
        profile: config.profile,
        policy: snapshotManagedPolicy(checkId, config.checks[checkId]),
      },
      files,
    });
  };
}

export function effectiveBehaviorFingerprint(
  config: ResolvedConfig,
  checkId: CheckId,
  paths: readonly string[],
  changeSet: ChangeSet,
): EffectiveBehaviorFingerprint {
  return createEffectiveBehaviorFingerprint(config, changeSet)(checkId, paths);
}
