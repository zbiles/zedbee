import { isChangedSourceLintScope } from "./eslint/scope.js";
import { projectLintScopeIsNarrow } from "./eslint/project/scope.js";
import {
  MANAGED_SOURCE_PATH,
  MANAGED_TYPESCRIPT_PATH,
} from "../inspection/source-paths.js";
import { joinSnapshotReaders } from "../git/snapshot-work.js";
import { resolveWorkspaceLintPolicy } from "../config/target-policy.js";
import pLimit from "p-limit";
import type { CheckId } from "../config/schema.js";
import type {
  CheckApplicability,
  ExecutionClass,
  InspectionContext,
} from "./adapter.js";
import type { CheckTarget } from "../core/check-target.js";
import type { WorkspaceInspection } from "../inspection/types.js";
import { compareCodeUnits } from "../core/compare.js";
import { workspaceContainsFile } from "../inspection/workspace-owner.js";
import { isFormattingCandidate } from "./prettier/supported-path.js";
import { createFilePolicyResolver } from "../config/file-policy.js";
import {
  projectWorkspaceComparison,
  workspaceComparisonFilePolicy,
} from "./workspace-comparison.js";
import { IGNORED_DIRECTORY_NAMES } from "../inspection/snapshot-registry.js";
import {
  duplicationInputPaths,
  duplicationInputsMayHaveChanged,
} from "./duplication/input-paths.js";
import { projectInputsMayHaveChanged } from "./project-inputs.js";
import {
  compilerInputRelevance,
  hasTypeScriptInputs,
} from "./compiler-inputs.js";

const IGNORED_DIRECTORIES: ReadonlySet<string> = new Set(
  IGNORED_DIRECTORY_NAMES,
);
const ROOT: CheckTarget = Object.freeze({
  id: ".",
  kind: "repository",
  relativeRoot: ".",
});
export function executionClassFor(checkId: CheckId): ExecutionClass {
  if (checkId === "vulnerabilities") return "network";
  return [
    "lint",
    "types",
    "secrets",
    "duplication",
    "dependencyArchitecture",
    "deadCode",
  ].includes(checkId)
    ? "project-analysis"
    : "lightweight";
}
const targetFor = (workspace: WorkspaceInspection): CheckTarget => ({
  id: workspace.relativeRoot,
  kind: "workspace",
  relativeRoot: workspace.relativeRoot,
});

export function hasDependencyStateDelta(context: InspectionContext): boolean {
  const dependencyPaths = new Set([
    ...context.baselineInspection.lockfiles,
    ...context.targetInspection.lockfiles,
  ]);
  return [...context.changeSet.files.values()].some((file) =>
    dependencyPaths.has(file.path),
  );
}

async function selectProjectGraphWorkspaces(
  context: InspectionContext,
  workspaces: readonly WorkspaceInspection[],
  checkId: "dependencyArchitecture" | "deadCode",
  always: boolean,
): Promise<readonly WorkspaceInspection[]> {
  // Result policy belongs to surviving target workspaces; baseline-only
  // projects remain part of comparison inputs.
  const eligible = workspaces;
  const acquire = pLimit(4);
  const selected = await joinSnapshotReaders(
    eligible.map((workspace) =>
      acquire(async () => ({
        workspace,
        relevant: always
          ? workspace.sourceFiles.some((path) => MANAGED_SOURCE_PATH.test(path))
          : await projectInputsMayHaveChanged(
              context,
              targetFor(workspace),
              "all",
              checkId === "deadCode" ? "deadCode" : undefined,
            ),
      })),
    ),
  );
  return selected
    .filter(({ relevant }) => relevant)
    .map(({ workspace }) => workspace)
    .sort((a, b) => compareCodeUnits(a.relativeRoot, b.relativeRoot));
}

async function selectCompilerWorkspaces(
  context: InspectionContext,
  workspaces: readonly WorkspaceInspection[],
  checkId: "lint" | "types",
  changed: ReadonlySet<string>,
  always: boolean,
  projectEngine: (workspace: WorkspaceInspection) => boolean,
) {
  const endpoints = new Set(
    [...context.changeSet.files.values()].flatMap(({ path, previousPath }) =>
      previousPath ? [path, previousPath] : [path],
    ),
  );
  const knownSources = new Set(
    [
      ...context.baselineInspection.workspaces,
      ...context.targetInspection.workspaces,
    ].flatMap(({ sourceFiles }) => sourceFiles),
  );
  const unknownSource = [...endpoints].some(
    (path) => MANAGED_SOURCE_PATH.test(path) && !knownSources.has(path),
  );
  return joinSnapshotReaders(
    workspaces.map(async (workspace) => {
      const supportsTypes = hasTypeScriptInputs(workspace);
      const baselineFiles =
        context.baselineInspection.workspaces.find(
          ({ relativeRoot }) => relativeRoot === workspace.relativeRoot,
        )?.sourceFiles ?? [];
      const ownsEndpoint = [...workspace.sourceFiles, ...baselineFiles].some(
        (path) => endpoints.has(path),
      );
      if (checkId === "lint" && !always && !ownsEndpoint && !unknownSource) {
        const policy = resolveWorkspaceLintPolicy(
          context.filePolicyConfig ?? context.config,
          workspace,
        );
        const scoped = { ...context, policy, target: targetFor(workspace) };
        const narrow = projectEngine(workspace)
          ? await projectLintScopeIsNarrow(scoped)
          : await isChangedSourceLintScope(scoped);
        if (narrow)
          return {
            workspace,
            relevant: false,
            independent: false,
            unchangedLint: true,
          };
      }
      const forced =
        always ||
        (checkId === "lint" &&
          projectEngine(workspace) &&
          !context.changeSet.isEmpty);
      const hasInputs =
        checkId === "types" ? supportsTypes : workspace.sourceFiles.length > 0;
      const changedSource =
        checkId === "lint" &&
        workspace.sourceFiles.some((path) => changed.has(path));
      const relevance =
        hasInputs && supportsTypes && !forced && !changedSource
          ? await compilerInputRelevance(context, workspace)
          : undefined;
      return {
        workspace,
        relevant:
          hasInputs &&
          (forced || changedSource || relevance?.relevant === true),
        independent: relevance?.reason === "independent",
        unchangedLint: false,
      };
    }),
  );
}

/** True when all selected endpoints are Python and at least one target remains. */
export function hasOnlyChangedPythonFiles(context: InspectionContext): boolean {
  const files = [...context.changeSet.files.values()];
  return (
    files.some(({ status }) => status !== "deleted") &&
    files.every(
      ({ path, previousPath }) =>
        /\.pyi?$/iu.test(path) &&
        (previousPath === undefined || /\.pyi?$/iu.test(previousPath)),
    )
  );
}

export const PYTHON_SOURCE_SKIP_REASON =
  "The JavaScript/TypeScript check does not analyze Python files";

/** Applicability is metadata only; it never opens an analyzer or executes config. */
async function inspectManagedCheckTargets(
  checkId: CheckId,
  context: InspectionContext,
): Promise<CheckApplicability> {
  const files = [...context.changeSet.files.values()];
  const changed = new Set(
    files.filter((file) => file.status !== "deleted").map((file) => file.path),
  );
  const always = context.config.checks[checkId].when === "always";
  let independentTargets: readonly CheckTarget[] | undefined;
  let unchangedLintTargets: readonly CheckTarget[] | undefined;
  const applicable = (targets: readonly CheckTarget[]): CheckApplicability => ({
    applies: true,
    executionClass: executionClassFor(checkId),
    requiresBaseline: checkId !== "formatting",
    targets,
    ...(independentTargets === undefined ? {} : { independentTargets }),
    ...(unchangedLintTargets === undefined ? {} : { unchangedLintTargets }),
  });
  if (checkId === "formatting") {
    const policyForFile = createFilePolicyResolver(
      context.filePolicyConfig ?? context.config,
      context.changeSet,
    );
    return always ||
      files.some(
        (file) =>
          file.status !== "deleted" &&
          isFormattingCandidate(
            file.path,
            policyForFile("formatting", file.path, "target").engine,
          ),
      )
      ? applicable([ROOT])
      : {
          applies: false,
          reason: hasOnlyChangedPythonFiles(context)
            ? "The non-Python formatting check does not analyze Python files"
            : "No supported changed files",
        };
  }
  if (checkId === "secrets")
    return changed.size > 0
      ? applicable([ROOT])
      : { applies: false, reason: "No changed target files to scan" };
  if (checkId === "vulnerabilities") {
    if (!always && !hasDependencyStateDelta(context))
      return { applies: false, reason: "No dependency state changes" };
    return {
      applies: true,
      executionClass: "network",
      requiresBaseline: true,
      targets: [ROOT],
      networkDisclosure: {
        services: ["api.osv.dev"],
        metadata: ["package names", "exact versions", "ecosystem identifiers"],
      },
    };
  }
  let workspaces = context.targetInspection.workspaces;
  const projectEngine = (workspace: WorkspaceInspection) =>
    resolveWorkspaceLintPolicy(
      context.filePolicyConfig ?? context.config,
      workspace,
    ).engine === "project";
  if (checkId === "reactCorrectness" || checkId === "reactAccessibility") {
    const managed = workspaces.filter((workspace) => !projectEngine(workspace));
    if (managed.length === 0 && workspaces.length > 0)
      return {
        applies: false,
        reason:
          "Covered by the project ESLint configuration; accessibility coverage depends on its enabled rules.",
      };
    workspaces = managed;
  }
  if (checkId === "dependencyArchitecture" || checkId === "deadCode") {
    workspaces = await selectProjectGraphWorkspaces(
      context,
      workspaces,
      checkId,
      always,
    );
  } else if (checkId === "duplication") {
    const selected = await joinSnapshotReaders(
      workspaces.map(async (workspace) => ({
        workspace,
        relevant: always
          ? (await duplicationInputPaths(context.targetInspection, workspace))
              .length > 0
          : await duplicationInputsMayHaveChanged(
              context,
              workspace.relativeRoot,
            ),
      })),
    );
    workspaces = selected
      .filter(({ relevant }) => relevant)
      .map(({ workspace }) => workspace);
  } else if (checkId === "lint" || checkId === "types") {
    const selected = await selectCompilerWorkspaces(
      context,
      workspaces,
      checkId,
      changed,
      always,
      projectEngine,
    );
    unchangedLintTargets = selected
      .filter(({ unchangedLint }) => unchangedLint)
      .map(({ workspace }) => targetFor(workspace));
    independentTargets = selected
      .filter(({ independent }) => independent)
      .map(({ workspace }) => targetFor(workspace));
    workspaces = selected
      .filter(({ relevant }) => relevant)
      .map(({ workspace }) => workspace);
  } else {
    if (checkId === "reactCorrectness" || checkId === "reactAccessibility") {
      const environments =
        checkId === "reactAccessibility"
          ? ["react-dom", "next", "remix"]
          : ["react", "react-dom", "ink", "next", "remix"];
      workspaces = workspaces.filter((workspace) =>
        workspace.environments.some((environment) =>
          environments.includes(environment),
        ),
      );
      if (workspaces.length === 0)
        return {
          applies: false,
          reason:
            checkId === "reactAccessibility"
              ? "No browser DOM renderer detected"
              : "No React renderer detected",
        };
    }
    workspaces = workspaces.filter((workspace) =>
      workspace.sourceFiles.some(
        (path) =>
          MANAGED_SOURCE_PATH.test(path) && (always || changed.has(path)),
      ),
    );
  }
  return workspaces.length > 0
    ? applicable(workspaces.map(targetFor))
    : {
        applies: false,
        ...(independentTargets === undefined ? {} : { independentTargets }),
        ...(unchangedLintTargets === undefined ? {} : { unchangedLintTargets }),
        reason:
          [
            "lint",
            "structuralSecurity",
            "cyclomaticComplexity",
            "readabilityComplexity",
          ].includes(checkId) && hasOnlyChangedPythonFiles(context)
            ? PYTHON_SOURCE_SKIP_REASON
            : checkId === "types"
              ? "No supported changed TypeScript source files"
              : checkId === "deadCode"
                ? "No supported changed project files"
                : "No supported changed source files",
      };
}

/** Keep uncovered changed inputs alongside the eligible targets, rather than
 * allowing an unrelated workspace to suppress incomplete coverage. */
export async function inspectManagedCheck(
  checkId: CheckId,
  context: InspectionContext,
): Promise<CheckApplicability> {
  context = projectWorkspaceComparison(context, checkId);
  const applicability = await inspectManagedCheckTargets(checkId, context);
  if (["formatting", "secrets", "vulnerabilities"].includes(checkId))
    return applicability;
  const policyForFile = workspaceComparisonFilePolicy(context);
  const inspection = context.targetInspection;
  const unowned = new Set(inspection.unownedSourceFiles ?? []);
  const uncoveredPaths = [...context.changeSet.files.values()]
    .filter(
      ({ path, status }) =>
        status !== "deleted" &&
        (inspection.workspaces.length === 0 || unowned.has(path)) &&
        (checkId === "types"
          ? MANAGED_TYPESCRIPT_PATH
          : MANAGED_SOURCE_PATH
        ).test(path) &&
        !path
          .split("/")
          .slice(0, -1)
          .some((part) => IGNORED_DIRECTORIES.has(part)) &&
        policyForFile(checkId, path, "target").severity !== "off",
    )
    .map(({ path }) => path)
    .sort(compareCodeUnits);
  const lostCoverage: string[] = [];
  const unownedPaths: string[] = [];
  for (const path of uncoveredPaths) {
    const change = context.changeSet.files.get(path);
    const previousPath = change?.previousPath ?? path;
    const hadOwner = context.baselineInspection.workspaces.some((workspace) =>
      [workspace.relativeRoot, workspace.canonicalRelativeRoot].some(
        (root) =>
          root !== undefined && workspaceContainsFile(root, previousPath),
      ),
    );
    const filePolicy = policyForFile(checkId, path, "target");
    const strictTypedLint =
      checkId === "lint" &&
      MANAGED_TYPESCRIPT_PATH.test(path) &&
      policyForFile("lint", path, "target").typeInformation === "required";
    if (
      inspection.workspaces.length === 0 ||
      hadOwner ||
      filePolicy.when === "always" ||
      strictTypedLint
    )
      lostCoverage.push(path);
    else unownedPaths.push(path);
  }
  return {
    ...applicability,
    ...(lostCoverage.length ? { uncoveredPaths: lostCoverage } : {}),
    ...(unownedPaths.length ? { unownedPaths } : {}),
  };
}
