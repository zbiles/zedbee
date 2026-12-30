import { contextSnapshot } from "../../../core/checks/project/snapshot-side.js";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import type { WorkspaceInspection } from "../../../core/project/types.js";
import type { CheckTarget } from "../../../core/catalog/check-target.js";
import type { SnapshotSide } from "../../../core/configuration/file-policy.js";
import type { AnalyzerOperation } from "../../../core/findings/analyzer-diagnostic.js";
import { canonicalizeSnapshotRoot } from "../../../core/project/snapshot-root.js";
import {
  MANAGED_SOURCE_PATH,
  MANAGED_TYPESCRIPT_PATH,
} from "../../../core/project/source-paths.js";
import { findWorkspace } from "../../../core/project/workspace-owner.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import { analyzerDiagnostic } from "../../../core/checks/failures/analyzer-diagnostics.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import type { SnapshotProjectCoverage } from "../../../core/checks/compiler/project-coverage.js";
import type { PreparedLintSide } from "./lint-batches.js";
import { snapshotLabel } from "./lint-failure.js";
import { groupFilesByRules } from "../../managed-eslint/index.js";

export interface LintSideRequest {
  readonly context: CheckRunContext;
  readonly coverage: SnapshotProjectCoverage;
  readonly target: CheckTarget;
  readonly side: SnapshotSide;
  readonly operation: AnalyzerOperation;
  /** Limits analysis to these files; undefined checks the whole workspace. */
  readonly requestedPaths?: ReadonlySet<string> | undefined;
}

/** Files whose rules need types; they cannot fall back to basic lint. */
function requiringTypes(
  { context, side }: LintSideRequest,
  paths: readonly string[],
): string[] {
  return paths.filter(
    (path) =>
      context.policyForFile("lint", path, side).typeInformation === "required",
  );
}

function projectMismatch(
  blocking: readonly string[],
  side: SnapshotSide,
  projectPaths: readonly string[],
): CheckIncompleteError {
  return new CheckIncompleteError({
    code: "TYPED_LINT_PROJECT_MISMATCH",
    message:
      "Zedbee found TypeScript files that are not included in any loaded TypeScript project. Typed lint stopped because unrelated project settings could produce inaccurate results.",
    remediation:
      'Add these files to "files" or "include" in the correct tsconfig.json. If they belong to another project, ensure Zedbee can find that project\'s tsconfig.json. If they are intentionally outside a project, set checks.lint.typeInformation to "when-available" for those files to run basic lint instead.',
    path: blocking[0]!,
    paths: blocking,
    snapshot: side === "baseline" ? "last-commit" : "staged",
    projectPaths,
  });
}

function setupFailure(
  { context, side, operation }: LintSideRequest,
  typescriptFiles: readonly string[],
  workspace: WorkspaceInspection,
): CheckIncompleteError {
  const { ref } = contextSnapshot(context, side);
  return new CheckIncompleteError({
    code: "TYPED_LINT_SETUP_FAILED",
    message: `Typed lint could not build a usable project from this workspace's TypeScript configuration for the ${snapshotLabel(side, ref)}.`,
    remediation:
      "Verify that the failing snapshot contains a tsconfig.json covering its requested TypeScript files and all referenced configurations, then retry. For a commit comparison, check the configurations tracked in that commit.",
    paths: typescriptFiles,
    projectPaths: workspace.tsconfigPaths,
    diagnostic: {
      ...analyzerDiagnostic({
        checkId: "lint",
        operation,
        category: "startup",
      }),
      snapshot: side,
    },
  });
}

/** Attaches the TypeScript projects, dropping files no project may cover. */
async function withTypedProject(
  request: LintSideRequest,
  basic: Pick<PreparedLintSide, "canonicalRoot" | "groups">,
  workspace: WorkspaceInspection,
  typescriptFiles: readonly string[],
): Promise<PreparedLintSide> {
  const { context, coverage, side } = request;
  const { programs, covered, projectPaths, files } = await coverage.load(
    workspace,
    side,
  );
  context.signal.throwIfAborted();
  const uncovered = typescriptFiles
    .filter((path) => !covered.has(path))
    .sort(compareCodeUnits);
  const uncoveredSet = new Set(uncovered);
  const blocking = await coverage.required(
    requiringTypes(request, uncovered),
    workspace,
    side,
  );
  if (blocking.length > 0) throw projectMismatch(blocking, side, projectPaths);
  return {
    canonicalRoot: basic.canonicalRoot,
    groups: basic.groups
      .map((group) => ({
        ...group,
        files: group.files.filter(
          (path) =>
            !uncoveredSet.has(path) ||
            context.policyForFile("lint", path, side).typeInformation ===
              "when-available",
        ),
      }))
      .filter((group) => group.files.length > 0),
    typedProject: { programs },
    coveredTypeScript: covered,
    projectPaths,
    files,
  };
}

/** Selects one side's lintable files and the project that types them. */
export async function prepareLintSide(
  request: LintSideRequest,
): Promise<PreparedLintSide | undefined> {
  const { context, target, side, requestedPaths } = request;
  const { directory, inspection } = contextSnapshot(context, side);
  context.signal.throwIfAborted();
  const canonicalRoot = await canonicalizeSnapshotRoot(directory);
  if (canonicalRoot !== inspection.snapshotRoot) {
    throw new Error("Managed lint analysis failed.");
  }
  const workspace = findWorkspace(inspection, target.relativeRoot);
  if (workspace === undefined) return undefined;
  const files = workspace.sourceFiles
    .filter((path) => requestedPaths === undefined || requestedPaths.has(path))
    .filter((path) => MANAGED_SOURCE_PATH.test(path))
    .sort(compareCodeUnits);
  if (files.length === 0) return undefined;
  const groups = groupFilesByRules(files, side, context.policyForFile, "lint");
  if (groups.length === 0) return undefined;
  const typescriptFiles = groups
    .flatMap(({ files: groupFiles }) => groupFiles)
    .filter((path) => MANAGED_TYPESCRIPT_PATH.test(path));
  if (typescriptFiles.length === 0) return { canonicalRoot, groups };
  if (
    workspace.tsconfigPaths.length === 0 &&
    requiringTypes(request, typescriptFiles).length === 0
  )
    return { canonicalRoot, groups, coveredTypeScript: new Set<string>() };
  try {
    return await withTypedProject(
      request,
      { canonicalRoot, groups },
      workspace,
      typescriptFiles,
    );
  } catch (error) {
    if (error instanceof CheckIncompleteError) throw error;
    throw setupFailure(request, typescriptFiles, workspace);
  }
}
