import { SOURCE_PATH } from "../../../../core/project/source-paths.js";
import { hasPythonChange, PYTHON_TARGET_ID } from "../../../python/index.js";
import { usesProjectEngine } from "../../../../core/configuration/project-engine.js";
import {
  checksWhere,
  checkDefinition,
  CHECK_DEFINITIONS,
  type CheckDefinition,
} from "../../../../core/catalog/check-definitions.js";
import { normalizeRepositoryRelativePath } from "../../../../shared/repository-path.js";
import type { FilePolicyResolver } from "../../../../core/configuration/file-policy.js";
import type { CheckId } from "../../../../core/catalog/check-ids.js";
import type {
  ResolvedCheckPolicy,
  ResolvedConfig,
} from "../../../../core/configuration/resolved-config.js";
import { snapshotManagedPolicy } from "../../../../core/configuration/settings-registry.js";
import { resolveTargetPolicy } from "../../../../core/configuration/target-policy.js";
import type { ChangeSet } from "../../../../core/git/change-set.js";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../../../../core/project/types.js";
import type { InspectionContext } from "../../../../core/checks/contract/adapter.js";
import type { CheckTarget } from "../../../../core/catalog/check-target.js";
import { selectedChangedPaths } from "../../../../core/checks/project/changed-file-paths.js";
import { isFormattingCandidate } from "../../../../core/checks/applicability/formatting-paths.js";
import {
  compilerInputRelevance,
  hasTypeScriptInputs,
} from "../../../../core/checks/compiler/inputs.js";
import { TYPESCRIPT_SOURCE } from "../../../../core/checks/compiler/paths.js";

const FILE_SCOPED_CHECKS = checksWhere(({ unit }) => unit !== "project");

export function resolveInspectionPolicy(
  config: ResolvedConfig,
  checkId: CheckId,
): Readonly<ResolvedCheckPolicy> {
  const root = config.checks[checkId];
  const patches = config.overrides
    .map((override) => override.checks[checkId])
    .filter((patch) => patch !== undefined);
  if (patches.some((patch) => patch.onUnavailable !== undefined)) {
    throw new TypeError(
      "Vulnerability availability policy cannot be overridden by file scope",
    );
  }
  const severities = [
    root.severity,
    ...patches.map((patch) => patch.severity),
  ].filter((severity) => severity !== undefined && severity !== "off");
  const severity = severities.includes("error")
    ? "error"
    : severities.includes("warn")
      ? "warn"
      : root.severity;
  const when =
    root.when === "always" || patches.some((patch) => patch.when === "always")
      ? "always"
      : "relevant";
  return snapshotManagedPolicy(checkId, { ...root, severity, when });
}

export function targetWorkspaces(
  target: CheckTarget,
  inspection: RepositoryInspection,
): readonly WorkspaceInspection[] {
  if (target.kind === "repository") return inspection.workspaces;
  return inspection.workspaces.filter(
    ({ relativeRoot }) => relativeRoot === target.relativeRoot,
  );
}

function workspacePaths(
  checkId: CheckId,
  { manifestPath, tsconfigPaths, sourceFiles }: WorkspaceInspection,
): readonly string[] {
  const paths = {
    manifest: () => [manifestPath],
    tsconfig: () => tsconfigPaths,
    source: () => sourceFiles,
    javascript: () => sourceFiles.filter((path) => SOURCE_PATH.test(path)),
    typescript: () =>
      sourceFiles.filter((path) => TYPESCRIPT_SOURCE.test(path)),
  };
  return CHECK_DEFINITIONS[checkId].workspaceFiles.flatMap((kind) =>
    paths[kind](),
  );
}

function ownsPath(target: CheckTarget, path: string): boolean {
  return (
    target.kind === "repository" ||
    target.relativeRoot === "." ||
    path.startsWith(`${target.relativeRoot}/`)
  );
}

function actualRelevantPaths(
  checkId: CheckId,
  target: CheckTarget,
  inspection: RepositoryInspection,
  changeSet: ChangeSet,
): readonly string[] {
  const files = checkDefinition(checkId)?.files;
  const paths = targetWorkspaces(target, inspection).flatMap((workspace) =>
    workspacePaths(checkId, workspace),
  );
  if (files === "lockfiles" && target.kind === "repository") {
    paths.push(...inspection.lockfiles);
  }
  if (files === "any") {
    paths.push(
      ...[...changeSet.files.values()]
        .filter((file) => file.status !== "deleted")
        .map(({ path }) => path),
    );
  }
  return Object.freeze(
    [...new Set(paths.map(normalizeRepositoryRelativePath))].filter((path) =>
      ownsPath(target, path),
    ),
  );
}

interface ScheduledTarget {
  readonly checkId: CheckId;
  readonly target: CheckTarget;
  readonly targetPolicy: Readonly<ResolvedCheckPolicy>;
  readonly context: InspectionContext;
  readonly policyForFile: FilePolicyResolver;
}

export async function shouldScheduleTarget({
  checkId,
  target,
  targetPolicy,
  context,
  policyForFile,
}: ScheduledTarget): Promise<boolean> {
  if (target.kind === "repository" && target.id === PYTHON_TARGET_ID) {
    return hasPythonChange(context.changeSet, checkId, policyForFile);
  }
  const inspection = context.targetInspection;
  const changeSet = context.changeSet;
  if (!FILE_SCOPED_CHECKS.has(checkId)) {
    return targetPolicy.severity !== "off";
  }

  const { compiler, projectEngine } = CHECK_DEFINITIONS[
    checkId
  ] as CheckDefinition;
  if (projectEngine === "eslint" && usesProjectEngine(targetPolicy)) {
    return (
      !changeSet.isEmpty &&
      actualRelevantPaths(checkId, target, inspection, changeSet).some(
        (path) => policyForFile(checkId, path, "target").severity !== "off",
      )
    );
  }
  const changed = selectedChangedPaths(
    { ...context, target, policyForFile },
    checkId,
    "target",
  );
  const compilerInputChange =
    compiler === "typed-rules" &&
    (
      await Promise.all(
        targetWorkspaces(target, inspection).map(
          async (workspace) =>
            hasTypeScriptInputs(workspace) &&
            (await compilerInputRelevance(context, workspace)).relevant,
        ),
      )
    ).some(Boolean);
  return actualRelevantPaths(checkId, target, inspection, changeSet).some(
    (path) => {
      if (
        projectEngine === "prettier" &&
        !isFormattingCandidate(
          path,
          policyForFile("formatting", path, "target").engine,
        )
      )
        return false;
      const policy = policyForFile(checkId, path, "target");
      return (
        policy.severity !== "off" &&
        (policy.when === "always" ||
          changed.has(path) ||
          (compilerInputChange && TYPESCRIPT_SOURCE.test(path)))
      );
    },
  );
}

export async function resolveScheduledTargetPolicy(
  config: ResolvedConfig,
  {
    checkId,
    target,
    context,
    policyForFile,
  }: {
    readonly checkId: CheckId;
    readonly target: CheckTarget;
    readonly context: InspectionContext;
    readonly policyForFile: FilePolicyResolver;
  },
): Promise<Readonly<ResolvedCheckPolicy> | undefined> {
  const policy = resolveTargetPolicy(
    config,
    checkId,
    target,
    context.targetInspection,
  );
  return (await shouldScheduleTarget({
    checkId,
    target,
    targetPolicy: policy,
    context,
    policyForFile,
  }))
    ? policy
    : undefined;
}
