import { defined } from "../../../../shared/defined.js";
import {
  changeSetFromMap,
  type ChangeSet,
  type ChangedFile,
} from "../../../../core/git/change-set.js";
import { CHECK_IDS } from "../../../../core/catalog/check-ids.js";
import type {
  ResolvedCheckPolicy,
  ResolvedCheckPolicyPatch,
  ResolvedPolicyOverride,
  ResolvedConfig,
} from "../../../../core/configuration/resolved-config.js";
import { isCheckId } from "../../../../core/catalog/check-ids.js";
import type { FilePolicyResolver } from "../../../../core/configuration/file-policy.js";
import { snapshotManagedPolicy } from "../../../../core/configuration/settings-registry.js";
import { immutableConfigurationSnapshot } from "../../../../core/configuration/immutable-configuration.js";
import { readonlyMap } from "../../../../shared/immutable-map.js";
import type { RepositoryInspection } from "../../../../core/project/types.js";
import type {
  InspectionContext,
  CheckRunContext,
} from "../../../../core/checks/contract/adapter.js";
import type { CheckTarget } from "../../../../core/catalog/check-target.js";

export type DispatchContext = InspectionContext &
  Pick<CheckRunContext, "snapshots" | "signal"> & {
    readonly policyForFile: FilePolicyResolver;
  };

export function immutablePolicy<
  T extends ResolvedCheckPolicy | ResolvedCheckPolicyPatch,
>(checkId: string, policy: Readonly<T>): Readonly<T> {
  return isCheckId(checkId)
    ? snapshotManagedPolicy(checkId, policy)
    : immutableConfigurationSnapshot(policy);
}

function snapshotChangedFile(file: ChangedFile): Readonly<ChangedFile> {
  return Object.freeze({
    path: file.path,
    ...defined({ previousPath: file.previousPath }),
    status: file.status,
    addedRanges: Object.freeze(
      file.addedRanges.map((range) =>
        Object.freeze({ start: range.start, end: range.end }),
      ),
    ),
  });
}

function snapshotChangeSet(changeSet: ChangeSet): ChangeSet {
  const files = readonlyMap(
    [...changeSet.files].map(
      ([path, file]) => [path, snapshotChangedFile(file)] as const,
    ),
  );
  return Object.freeze(changeSetFromMap(files, changeSet.isEmpty));
}

function snapshotOverride(
  override: ResolvedPolicyOverride,
): ResolvedPolicyOverride {
  return Object.freeze({
    files: Object.freeze([...override.files]),
    ...(override.excludeFiles === undefined
      ? {}
      : { excludeFiles: Object.freeze([...override.excludeFiles]) }),
    checks: Object.freeze(
      Object.fromEntries(
        Object.entries(override.checks).map(([id, patch]) => [
          id,
          patch === undefined ? undefined : immutablePolicy(id, patch),
        ]),
      ),
    ),
    configurationOrigins: snapshotConfigurationOrigins(
      override.configurationOrigins,
    ),
    ...defined({ generated: override.generated }),
  });
}

function snapshotConfigurationOrigins(
  origins: ResolvedConfig["configurationOrigins"] | undefined,
): ResolvedConfig["configurationOrigins"] {
  return immutableConfigurationSnapshot(
    Object.fromEntries(
      CHECK_IDS.map((checkId) => [checkId, origins?.[checkId] ?? {}]),
    ),
  ) as ResolvedConfig["configurationOrigins"];
}

function snapshotConfig(config: ResolvedConfig): ResolvedConfig {
  return Object.freeze({
    schemaVersion: config.schemaVersion,
    profile: config.profile,
    exclusions: immutableConfigurationSnapshot(
      config.exclusions,
    ) as ResolvedConfig["exclusions"],
    checks: Object.freeze(
      Object.fromEntries(
        Object.entries(config.checks).map(([id, policy]) => [
          id,
          immutablePolicy(id, policy),
        ]),
      ),
    ) as ResolvedConfig["checks"],
    overrides: Object.freeze(config.overrides.map(snapshotOverride)),
    reporting: immutableConfigurationSnapshot(config.reporting),
    git: immutableConfigurationSnapshot(config.git),
    configurationOrigins: snapshotConfigurationOrigins(
      config.configurationOrigins,
    ),
    failOnIncomplete: config.failOnIncomplete,
    ...defined({ configPath: config.configPath }),
  });
}

function snapshotInspection(
  inspection: RepositoryInspection,
): RepositoryInspection {
  return Object.freeze({
    snapshotRoot: inspection.snapshotRoot,
    ...(inspection.fileSymlinkTargets === undefined
      ? {}
      : {
          fileSymlinkTargets: Object.freeze([...inspection.fileSymlinkTargets]),
        }),
    ...(inspection.unownedSourceFiles === undefined
      ? {}
      : {
          unownedSourceFiles: Object.freeze([...inspection.unownedSourceFiles]),
        }),
    packageManager: inspection.packageManager,
    lockfiles: Object.freeze([...inspection.lockfiles]),
    workspaces: Object.freeze(
      inspection.workspaces.map((workspace) =>
        Object.freeze({
          ...defined({ name: workspace.name }),
          relativeRoot: workspace.relativeRoot,
          ...defined({
            canonicalRelativeRoot: workspace.canonicalRelativeRoot,
          }),
          manifestPath: workspace.manifestPath,
          sourceFiles: Object.freeze([...workspace.sourceFiles]),
          tsconfigPaths: Object.freeze([...workspace.tsconfigPaths]),
          environments: Object.freeze([...workspace.environments]),
          ...(workspace.productionDependencies === undefined
            ? {}
            : {
                productionDependencies: Object.freeze([
                  ...workspace.productionDependencies,
                ]),
              }),
          ...(workspace.developmentDependencies === undefined
            ? {}
            : {
                developmentDependencies: Object.freeze([
                  ...workspace.developmentDependencies,
                ]),
              }),
          dependencyDeclarations: Object.freeze(
            workspace.dependencyDeclarations.map((declaration) =>
              Object.freeze({
                name: declaration.name,
                specifier: declaration.specifier,
                section: declaration.section,
              }),
            ),
          ),
        }),
      ),
    ),
  });
}

export function adapterBaseContext(context: DispatchContext): DispatchContext {
  const config = snapshotConfig(context.config);
  return Object.freeze({
    repositoryRoot: context.repositoryRoot,
    ...(context.mergeComparison === true ? { mergeComparison: true } : {}),
    ...(context.baseComparison === true ? { baseComparison: true } : {}),
    changeSet: snapshotChangeSet(context.changeSet),
    config,
    snapshots: Object.freeze({
      baselineDir: context.snapshots.baselineDir,
      targetDir: context.snapshots.targetDir,
      baselineRef: context.snapshots.baselineRef,
      targetRef: context.snapshots.targetRef,
      baselineUnsupportedEntries: Object.freeze(
        (context.snapshots.baselineUnsupportedEntries ?? []).map((entry) =>
          Object.freeze({ ...entry }),
        ),
      ),
      symlinkPaths: Object.freeze([...(context.snapshots.symlinkPaths ?? [])]),
      baselineSymlinkPaths: Object.freeze([
        ...(context.snapshots.baselineSymlinkPaths ?? []),
      ]),
      unsupportedEntries: Object.freeze(
        context.snapshots.unsupportedEntries.map((entry) =>
          Object.freeze({ ...entry }),
        ),
      ),
    }),
    baselineInspection: snapshotInspection(context.baselineInspection),
    targetInspection: snapshotInspection(context.targetInspection),
    signal: context.signal,
    policyForFile: context.policyForFile,
    filePolicyConfig: config,
    ...(context.projectPrettierTrust === true
      ? { projectPrettierTrust: true }
      : {}),
  });
}

export function inspectionContext(
  context: InspectionContext,
  checkId: string,
  policy: ResolvedCheckPolicy,
): InspectionContext {
  return Object.freeze({
    repositoryRoot: context.repositoryRoot,
    changeSet: context.changeSet,
    config: snapshotConfig({
      ...context.config,
      checks: { ...context.config.checks, [checkId]: policy },
    }),
    ...defined({ signal: context.signal }),
    filePolicyConfig: context.filePolicyConfig ?? context.config,
    baselineInspection: context.baselineInspection,
    targetInspection: context.targetInspection,
    ...(context.mergeComparison === true ? { mergeComparison: true } : {}),
    ...(context.baseComparison === true ? { baseComparison: true } : {}),
  });
}

export function scopedContext(
  context: DispatchContext,
  checkId: string,
  target: CheckTarget,
  policy: ResolvedCheckPolicy,
): CheckRunContext {
  const config = snapshotConfig({
    ...context.config,
    checks: { ...context.config.checks, [checkId]: policy },
  });
  return Object.freeze({
    ...context,
    config,
    target: Object.freeze({ ...target }),
    // Keep the adapter snapshot detached from the authoritative execution
    // envelope while preserving the same deeply immutable behavior.
    policy: Object.freeze({ ...policy }),
  });
}
