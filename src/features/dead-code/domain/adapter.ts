import {
  recordNewNamedMessages,
  type NamedMessageListener,
} from "../../../core/checks/results/diagnostic-capture.js";
import { defined } from "../../../shared/defined.js";
import { join } from "node:path";
import type { SnapshotSide } from "../../../core/configuration/file-policy.js";
import { currentPaths } from "../../../core/findings/attribution/current-path.js";
import type { Observation } from "../../../core/findings/types.js";
import { canonicalizeSnapshotRoot } from "../../../core/files/snapshot-root.js";
import type { SnapshotRegistry } from "../../../core/files/snapshot-registry.js";
import { captureImportableRegistry } from "../../../core/files/capture-snapshot-registry.js";
import { exportCurrentAnalysisSourceCapture } from "../../../core/files/source-transport.js";
import type { WorkspaceInspection } from "../../../core/project/types.js";
import { findWorkspace } from "../../../core/project/workspace-owner.js";
import { CapturedDependencies } from "../../../core/checks/cache/captured-dependencies.js";
import type { DependencyCaptureContext } from "../../../core/checks/cache/dependency-roots.js";
import type { DependencyInputManifest } from "../../../core/checks/contract/dependency-manifest.js";
import type {
  CheckObservationSet,
  CheckRunContext,
  InspectionContext,
  ObservationCheckAdapter,
} from "../../../core/checks/contract/adapter.js";
import { inspectManagedCheck } from "../../../core/checks/applicability/inspect-check.js";
import { projectInputsMayHaveChanged } from "../../../core/checks/applicability/project-inputs.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import {
  loadSnapshotAliases,
  type SnapshotAliases,
} from "../../../core/checks/compiler/aliases.js";
import { INERT_TSCONFIG } from "../data/captured-filesystem.js";
import { needsOldSide } from "../../../core/checks/results/needs-old-side.js";
import { snapshotEntryPoints } from "../../../core/checks/project/entry-configuration.js";
import { runCapturedKnip } from "../data/executor.js";
import {
  KnipImportValidator,
  validateWorkspaceImports,
} from "./import-boundary.js";
import { loadKnipHelpers } from "./knip-helpers.js";
import { createManagedKnipConfig } from "./managed-config.js";
import { mergeDependencyInputs } from "./merge-dependency-inputs.js";
import { hiddenExportProblems } from "./hidden-exports.js";
import { parseKnipReport } from "./parse-report.js";

async function validateSnapshotInputs(
  snapshotRoot: string,
  workspace: WorkspaceInspection,
  capture?: CapturedDependencies,
  suppliedRegistry?: SnapshotRegistry,
): Promise<SnapshotAliases> {
  const registry =
    suppliedRegistry ?? (await captureImportableRegistry(snapshotRoot));
  const aliases = await loadSnapshotAliases(snapshotRoot, workspace, registry);
  const helpers = await loadKnipHelpers();
  const validator = new KnipImportValidator({
    registry,
    sanitizeSpecifier: helpers.sanitizeSpecifier,
    probeMissing:
      capture === undefined
        ? undefined
        : async (path) => capture.assertMissing(path),
    resolveAlias: (sourcePath, specifier) =>
      aliases.resolve(sourcePath, specifier),
  });
  if (registry.resolve(INERT_TSCONFIG) !== undefined) {
    throw new TypeError("Reserved managed Knip path is present");
  }
  await validateWorkspaceImports(
    registry,
    workspace.sourceFiles,
    helpers.collectCommentImports,
    validator,
  );
  return aliases;
}

interface AnalyzedSide {
  readonly observations: readonly Observation[];
  readonly dependencyInputs?: DependencyInputManifest;
}

/** One check run, and the guards recording what both of its sides rely on. */
interface AnalysisRun {
  readonly context: CheckRunContext;
  readonly captureContext: DependencyCaptureContext;
  readonly guards: CapturedDependencies;
}

function inspectionFor(context: CheckRunContext, side: SnapshotSide) {
  return side === "baseline"
    ? context.baselineInspection
    : context.targetInspection;
}

async function runKnip(
  { context, captureContext, guards }: AnalysisRun,
  side: SnapshotSide,
  workspace: WorkspaceInspection,
  entryPoints: readonly string[],
) {
  const inspection = inspectionFor(context, side);
  const { snapshotRoot } = inspection;
  // One snapshot walk per side; the consumers below reuse this registry
  // instead of re-capturing it.
  const registry = await captureImportableRegistry(snapshotRoot);
  await validateSnapshotInputs(snapshotRoot, workspace, guards, registry);
  const sourceCapture = exportCurrentAnalysisSourceCapture();
  const config = await createManagedKnipConfig(snapshotRoot, inspection, {
    selectedWorkspace: workspace,
    probeMissing: async (path) => guards.assertMissing(path),
    entryPoints,
    registry,
    // The current policy may name entries the baseline did not have yet.
    allowMissingExplicit: side === "baseline",
    sourceCapture: (path) => {
      guards.fileExists(join(snapshotRoot, path));
    },
  });
  return runCapturedKnip(
    {
      context: captureContext,
      snapshotRoot,
      workspace: workspace.relativeRoot,
      config,
      ...defined({ sourceCapture }),
    },
    context.signal,
  );
}

/** The starting files that one side's own settings name. */
async function ownEntryPoints(
  { context, guards }: AnalysisRun,
  side: SnapshotSide,
): Promise<readonly string[]> {
  const inspection = inspectionFor(context, side);
  return snapshotEntryPoints({
    inspection,
    config: context.config,
    repositoryRoot: context.repositoryRoot,
    baseline: side === "baseline",
    capture: (path) => {
      guards.fileExists(join(inspection.snapshotRoot, path));
    },
  });
}

async function analyzeSide(
  run: AnalysisRun,
  side: SnapshotSide,
  entryPoints: readonly string[],
  onNamed?: NamedMessageListener,
): Promise<AnalyzedSide> {
  const { context, guards } = run;
  const inspection = inspectionFor(context, side);
  context.signal.throwIfAborted();
  const canonicalRoot = await canonicalizeSnapshotRoot(
    side === "baseline"
      ? context.snapshots.baselineDir
      : context.snapshots.targetDir,
  );
  if (canonicalRoot !== inspection.snapshotRoot) {
    throw new TypeError("Inspection does not match Knip snapshot");
  }
  const workspace = findWorkspace(inspection, context.target.relativeRoot);
  if (workspace === undefined)
    return {
      observations: Object.freeze([]),
      dependencyInputs: guards.manifest()!,
    };
  const result = await runKnip(run, side, workspace, entryPoints);
  context.signal.throwIfAborted();
  const aliases = await validateSnapshotInputs(canonicalRoot, workspace);
  return {
    observations: parseKnipReport(
      result.report,
      new Set([...workspace.sourceFiles, workspace.manifestPath]),
      {
        shortcutPatterns: aliases.patterns,
        installedPatterns: aliases.installed.patterns,
        currentPath: currentPaths(context.changeSet.files)?.[side],
        onNamed,
      },
    ),
    ...defined({ dependencyInputs: result.dependencyInputs }),
  };
}

/** Codes for starting files that settings or HTML do not make clear. */
const ENTRY_POINT_PROBLEMS: ReadonlySet<string> = new Set([
  "DEAD_CODE_ENTRYPOINT_UNSUPPORTED",
  "DEAD_CODE_ENTRY_CONFIGURATION_UNSUPPORTED",
]);

function isEntryPointProblem(error: unknown): error is CheckIncompleteError {
  return (
    error instanceof CheckIncompleteError &&
    ENTRY_POINT_PROBLEMS.has(error.code)
  );
}

interface OldSide extends AnalyzedSide {
  /** Why there is nothing to compare with. */
  readonly failure?: CheckIncompleteError;
}

/**
 * Analyzes the old code with its own starting files. When those are not clear,
 * the change may be what fixes them, so the new ones are tried as well.
 */
async function analyzeOldSide(run: AnalysisRun): Promise<OldSide> {
  try {
    const own = await ownEntryPoints(run, "baseline");
    return await analyzeSide(run, "baseline", own);
  } catch (error) {
    if (!isEntryPointProblem(error)) throw error;
  }
  try {
    const current = await ownEntryPoints(run, "target");
    return await analyzeSide(run, "baseline", current);
  } catch (error) {
    if (!isEntryPointProblem(error)) throw error;
    return { observations: [], failure: error };
  }
}

async function collectDeadCode(
  context: CheckRunContext,
): Promise<CheckObservationSet> {
  const captureContext = {
    repositoryRoot: context.repositoryRoot,
    snapshots: {
      baselineDir: context.baselineInspection.snapshotRoot,
      targetDir: context.targetInspection.snapshotRoot,
    },
  };
  const guards = new CapturedDependencies(captureContext, "knip");
  const run: AnalysisRun = { context, captureContext, guards };
  const baseline = await analyzeOldSide(run);
  const target = await analyzeSide(
    run,
    "target",
    await ownEntryPoints(run, "target"),
    recordNewNamedMessages(baseline.observations, context.snapshots.targetDir),
  );
  if (
    baseline.failure !== undefined &&
    needsOldSide(context, target.observations)
  )
    throw baseline.failure;
  const dependencyInputs = mergeDependencyInputs([
    guards.manifest(),
    baseline.dependencyInputs,
    target.dependencyInputs,
  ]);
  return {
    checkId: "deadCode",
    target: context.target,
    baselineObservations: [
      ...baseline.observations,
      ...hiddenExportProblems(
        baseline.observations,
        target.observations,
        context.changeSet,
      ),
    ],
    targetObservations: target.observations,
    ...defined({ dependencyInputs }),
    projectDelta: await projectInputsMayHaveChanged(
      context,
      context.target,
      "all",
      { entryPoints: true },
    ),
  };
}

export const deadCodeAdapter: ObservationCheckAdapter = {
  id: "deadCode",
  output: "observations",
  inspect: (context: InspectionContext) =>
    inspectManagedCheck("deadCode", context),
  async collect(context: CheckRunContext): Promise<CheckObservationSet> {
    try {
      return await collectDeadCode(context);
    } catch (error) {
      if (error instanceof CheckIncompleteError) throw error;
      throw new Error("Dead-code analysis failed.", { cause: error });
    }
  },
};
