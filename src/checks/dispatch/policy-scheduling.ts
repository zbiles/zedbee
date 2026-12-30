import { checksWhere } from "../../catalog/check-definitions.js";
import { PYTHON_TARGET_ID } from "../python/adapters.js";
import { normalizeRepositoryRelativePath } from "../../shared/repository-path.js";
import type { FilePolicyResolver } from "../../configuration/file-policy.js";
import type { CheckId } from "../../configuration/schema.js";
import type {
  ResolvedCheckPolicy,
  ResolvedConfig,
} from "../../configuration/resolved-config.js";
import { snapshotManagedPolicy } from "../../configuration/settings-registry.js";
import { resolveTargetPolicy } from "../../configuration/target-policy.js";
import type { ChangeSet } from "../../git/change-set.js";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../../project/types.js";
import type { InspectionContext } from "../contract/adapter.js";
import type { CheckTarget } from "../../catalog/check-target.js";
import { selectedChangedPaths } from "../project/changed-file-paths.js";
import { isFormattingCandidate } from "../prettier/supported-path.js";
import {
  compilerInputRelevance,
  hasTypeScriptInputs,
} from "../compiler/inputs.js";
import {
  COMPILER_SOURCE as JAVASCRIPT_SOURCE,
  TYPESCRIPT_SOURCE,
} from "../compiler/paths.js";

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
  workspace: WorkspaceInspection,
): readonly string[] {
  switch (checkId) {
    case "types":
      return workspace.sourceFiles.filter((path) =>
        TYPESCRIPT_SOURCE.test(path),
      );
    case "lint":
    case "cyclomaticComplexity":
    case "readabilityComplexity":
    case "structuralSecurity":
    case "reactCorrectness":
    case "reactAccessibility":
      return workspace.sourceFiles.filter((path) =>
        JAVASCRIPT_SOURCE.test(path),
      );
    case "deadCode":
      return [
        workspace.manifestPath,
        ...workspace.sourceFiles.filter((path) => JAVASCRIPT_SOURCE.test(path)),
      ];
    case "dependencyArchitecture":
      return [
        workspace.manifestPath,
        ...workspace.tsconfigPaths,
        ...workspace.sourceFiles.filter((path) => JAVASCRIPT_SOURCE.test(path)),
      ];
    case "vulnerabilities":
      return [workspace.manifestPath];
    case "formatting":
      return [
        workspace.manifestPath,
        ...workspace.sourceFiles,
        ...workspace.tsconfigPaths,
      ];
    case "secrets":
    case "duplication":
      return [];
  }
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
  const paths = targetWorkspaces(target, inspection).flatMap((workspace) =>
    workspacePaths(checkId, workspace),
  );
  if (checkId === "vulnerabilities" && target.kind === "repository") {
    paths.push(...inspection.lockfiles);
  }
  if (checkId === "formatting" || checkId === "secrets") {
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

export async function shouldScheduleTarget(
  checkId: CheckId,
  target: CheckTarget,
  targetPolicy: Readonly<ResolvedCheckPolicy>,
  context: InspectionContext,
  policyForFile: FilePolicyResolver,
): Promise<boolean> {
  if (target.kind === "repository" && target.id === PYTHON_TARGET_ID) {
    return [...context.changeSet.files.values()].some(
      (file) =>
        file.status !== "deleted" &&
        /\.pyi?$/u.test(file.path) &&
        policyForFile(checkId, file.path, "target").severity !== "off" &&
        (checkId !== "formatting" ||
          policyForFile("formatting", file.path, "target").engine !==
            "project"),
    );
  }
  const inspection = context.targetInspection;
  const changeSet = context.changeSet;
  if (!FILE_SCOPED_CHECKS.has(checkId)) {
    return targetPolicy.severity !== "off";
  }

  if (
    checkId === "lint" &&
    "engine" in targetPolicy &&
    targetPolicy.engine === "project"
  ) {
    return (
      !changeSet.isEmpty &&
      actualRelevantPaths(checkId, target, inspection, changeSet).some(
        (path) => policyForFile("lint", path, "target").severity !== "off",
      )
    );
  }
  const changed = selectedChangedPaths(
    { ...context, target, policyForFile },
    checkId,
    "target",
  );
  const compilerInputChange =
    checkId === "lint" &&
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
        checkId === "formatting" &&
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
  checkId: CheckId,
  target: CheckTarget,
  context: InspectionContext,
  policyForFile: FilePolicyResolver,
): Promise<Readonly<ResolvedCheckPolicy> | undefined> {
  const policy = resolveTargetPolicy(
    config,
    checkId,
    target,
    context.targetInspection,
  );
  return (await shouldScheduleTarget(
    checkId,
    target,
    policy,
    context,
    policyForFile,
  ))
    ? policy
    : undefined;
}
