import pLimit from "p-limit";
import {
  CHECK_DEFINITIONS,
  checkDefinition,
} from "#src/core/catalog/check-definitions.js";
import type { CheckTarget } from "#src/core/catalog/check-target.js";
import { createFilePolicyResolver } from "#src/core/configuration/file-policy.js";
import type { CheckId } from "#src/core/catalog/check-ids.js";
import { joinSnapshotReaders } from "#src/core/git/snapshot/work.js";
import { MANAGED_SOURCE_PATH } from "#src/core/project/source-paths.js";
import type { WorkspaceInspection } from "#src/core/project/types.js";
import { compareCodeUnits } from "#src/shared/compare.js";
import {
  duplicationInputPaths,
  duplicationInputsMayHaveChanged,
} from "./duplication-paths.js";
import { isFormattingCandidate } from "./formatting-paths.js";
import { projectInputsMayHaveChanged } from "./project-inputs.js";
import { projectWorkspaceComparison } from "../contract/workspace-comparison.js";
import type {
  CheckApplicability,
  ExecutionClass,
  InspectionContext,
} from "../contract/adapter.js";
import {
  hasOnlyChangedPythonFiles,
  PYTHON_SOURCE_SKIP_REASON,
} from "./changed-python.js";
import {
  selectCompilerWorkspaces,
  usesProjectEslint,
} from "./compiler-workspaces.js";
import {
  changedPathsInOutputFolders,
  uncoveredChanges,
} from "./uncovered-paths.js";
import {
  REPOSITORY_TARGET,
  workspaceTarget,
} from "../contract/workspace-target.js";

/** What every per-check inspection decides from. */
interface InspectionRequest<Id extends CheckId = CheckId> {
  readonly checkId: Id;
  readonly context: InspectionContext;
  /** Changed paths that still exist in the target snapshot. */
  readonly changed: ReadonlySet<string>;
  readonly always: boolean;
}

type Inspect<Id extends CheckId = CheckId> = (
  request: InspectionRequest<Id>,
) => CheckApplicability | Promise<CheckApplicability>;

export function executionClassFor(checkId: CheckId): ExecutionClass {
  return CHECK_DEFINITIONS[checkId].executionClass;
}

export function hasDependencyStateDelta(context: InspectionContext): boolean {
  const dependencyPaths = new Set([
    ...context.baselineInspection.lockfiles,
    ...context.targetInspection.lockfiles,
  ]);
  return [...context.changeSet.files.values()].some((file) =>
    dependencyPaths.has(file.path),
  );
}

const NO_CHANGED_SOURCE = "No supported changed source files";

function withOutputFolderPaths(
  applicability: CheckApplicability,
  { checkId, context }: InspectionRequest,
): CheckApplicability {
  const outputFolderPaths = changedPathsInOutputFolders(checkId, context);
  return outputFolderPaths.length === 0
    ? applicability
    : { ...applicability, outputFolderPaths };
}

function applicable(
  checkId: CheckId,
  targets: readonly CheckTarget[],
): CheckApplicability {
  return {
    applies: true,
    executionClass: executionClassFor(checkId),
    requiresBaseline: checkDefinition(checkId)?.output !== "attributed-result",
    targets,
  };
}

function applicableWorkspaces(
  checkId: CheckId,
  workspaces: readonly WorkspaceInspection[],
  skipReason: string,
): CheckApplicability {
  return workspaces.length > 0
    ? applicable(checkId, workspaces.map(workspaceTarget))
    : { applies: false, reason: skipReason };
}

const inspectFormatting: Inspect = ({ checkId, context, always }) => {
  const policyForFile = createFilePolicyResolver(
    context.filePolicyConfig ?? context.config,
    context.changeSet,
  );
  const applies =
    always ||
    [...context.changeSet.files.values()].some(
      (file) =>
        file.status !== "deleted" &&
        isFormattingCandidate(
          file.path,
          policyForFile("formatting", file.path, "target").engine,
        ),
    );
  if (applies) return applicable(checkId, [REPOSITORY_TARGET]);
  return {
    applies: false,
    reason: hasOnlyChangedPythonFiles(context)
      ? "The non-Python formatting check does not analyze Python files"
      : "No supported changed files",
  };
};

const inspectSecrets: Inspect = ({ checkId, changed }) =>
  changed.size > 0
    ? applicable(checkId, [REPOSITORY_TARGET])
    : { applies: false, reason: "No changed target files to scan" };

const inspectVulnerabilities: Inspect = ({ context, always }) => {
  if (!always && !hasDependencyStateDelta(context))
    return { applies: false, reason: "No dependency state changes" };
  return {
    applies: true,
    executionClass: "network",
    requiresBaseline: true,
    targets: [REPOSITORY_TARGET],
    networkDisclosure: {
      services: ["api.osv.dev"],
      metadata: ["package names", "exact versions", "ecosystem identifiers"],
    },
  };
};

/**
 * Result policy belongs to surviving target workspaces; baseline-only
 * projects remain part of comparison inputs.
 */
const inspectProjectGraph: Inspect<
  "dependencyArchitecture" | "deadCode"
> = async ({ checkId, context, always }) => {
  const usesEntryPoints = checkDefinition(checkId)?.entryPoints === true;
  const acquire = pLimit(4);
  const selected = await joinSnapshotReaders(
    context.targetInspection.workspaces.map((workspace) =>
      acquire(async () => ({
        workspace,
        relevant: always
          ? workspace.sourceFiles.some((path) => MANAGED_SOURCE_PATH.test(path))
          : await projectInputsMayHaveChanged(
              context,
              workspaceTarget(workspace),
              "all",
              { entryPoints: usesEntryPoints },
            ),
      })),
    ),
  );
  return applicableWorkspaces(
    checkId,
    selected
      .filter(({ relevant }) => relevant)
      .map(({ workspace }) => workspace)
      .sort((a, b) => compareCodeUnits(a.relativeRoot, b.relativeRoot)),
    usesEntryPoints ? "No supported changed project files" : NO_CHANGED_SOURCE,
  );
};

const inspectDuplication: Inspect = async ({ checkId, context, always }) => {
  const selected = await joinSnapshotReaders(
    context.targetInspection.workspaces.map(async (workspace) => ({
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
  return applicableWorkspaces(
    checkId,
    selected
      .filter(({ relevant }) => relevant)
      .map(({ workspace }) => workspace),
    NO_CHANGED_SOURCE,
  );
};

const inspectCompilerCheck: Inspect<"lint" | "types"> = async (request) => {
  const { checkId, context } = request;
  const { workspaces, independentTargets, unchangedLintTargets } =
    await selectCompilerWorkspaces(request);
  return withOutputFolderPaths(
    {
      ...applicableWorkspaces(
        checkId,
        workspaces,
        checkDefinition(checkId)?.compiler === "program"
          ? "No supported changed TypeScript source files"
          : sourceSkipReason(context),
      ),
      independentTargets,
      unchangedLintTargets,
    },
    request,
  );
};

function sourceSkipReason(context: InspectionContext): string {
  return hasOnlyChangedPythonFiles(context)
    ? PYTHON_SOURCE_SKIP_REASON
    : NO_CHANGED_SOURCE;
}

function withChangedSource(
  workspaces: readonly WorkspaceInspection[],
  { always, changed }: InspectionRequest,
): readonly WorkspaceInspection[] {
  return workspaces.filter((workspace) =>
    workspace.sourceFiles.some(
      (path) => MANAGED_SOURCE_PATH.test(path) && (always || changed.has(path)),
    ),
  );
}

const inspectChangedSource: Inspect = (request) => {
  const { checkId, context } = request;
  return withOutputFolderPaths(
    applicableWorkspaces(
      checkId,
      withChangedSource(context.targetInspection.workspaces, request),
      sourceSkipReason(context),
    ),
    request,
  );
};

/** React checks run where a renderer is present and lint is Zedbee-managed. */
function inspectReact(
  renderers: readonly string[],
  missingRenderer: string,
): Inspect {
  return (request) => {
    const { checkId, context } = request;
    const { workspaces } = context.targetInspection;
    const managed = workspaces.filter(
      (workspace) => !usesProjectEslint(context, workspace),
    );
    if (managed.length === 0 && workspaces.length > 0)
      return {
        applies: false,
        reason:
          "Covered by the project ESLint configuration; accessibility coverage depends on its enabled rules.",
      };
    const rendering = managed.filter((workspace) =>
      workspace.environments.some((environment) =>
        renderers.includes(environment),
      ),
    );
    if (rendering.length === 0)
      return { applies: false, reason: missingRenderer };
    return withOutputFolderPaths(
      applicableWorkspaces(
        checkId,
        withChangedSource(rendering, request),
        NO_CHANGED_SOURCE,
      ),
      request,
    );
  };
}

/** Applicability is metadata only; it never opens an analyzer or executes config. */
const INSPECTIONS: { readonly [Id in CheckId]: Inspect<Id> } = {
  formatting: inspectFormatting,
  lint: inspectCompilerCheck,
  types: inspectCompilerCheck,
  cyclomaticComplexity: inspectChangedSource,
  readabilityComplexity: inspectChangedSource,
  structuralSecurity: inspectChangedSource,
  secrets: inspectSecrets,
  duplication: inspectDuplication,
  dependencyArchitecture: inspectProjectGraph,
  deadCode: inspectProjectGraph,
  reactCorrectness: inspectReact(
    ["react", "react-dom", "ink", "next", "remix"],
    "No React renderer detected",
  ),
  reactAccessibility: inspectReact(
    ["react-dom", "next", "remix"],
    "No browser DOM renderer detected",
  ),
  vulnerabilities: inspectVulnerabilities,
};

async function inspectManagedCheckTargets<Id extends CheckId>(
  checkId: Id,
  context: InspectionContext,
): Promise<CheckApplicability> {
  const inspect: Inspect<Id> = INSPECTIONS[checkId];
  return inspect({
    checkId,
    context,
    changed: new Set(
      [...context.changeSet.files.values()]
        .filter((file) => file.status !== "deleted")
        .map((file) => file.path),
    ),
    always: context.config.checks[checkId].when === "always",
  });
}

/** Keep uncovered changed inputs alongside the eligible targets, rather than
 * allowing an unrelated workspace to suppress incomplete coverage. */
export async function inspectManagedCheck(
  checkId: CheckId,
  context: InspectionContext,
): Promise<CheckApplicability> {
  context = projectWorkspaceComparison(context, checkId);
  const applicability = await inspectManagedCheckTargets(checkId, context);
  if (CHECK_DEFINITIONS[checkId].target === "repository") return applicability;
  return { ...applicability, ...uncoveredChanges(checkId, context) };
}
