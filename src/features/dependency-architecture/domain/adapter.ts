import {
  recordNewNamedMessages,
  type NamedMessageListener,
} from "../../../core/checks/results/diagnostic-capture.js";
import { SOURCE_PATH } from "../../../core/project/source-paths.js";
import type { SnapshotSide } from "../../../core/configuration/file-policy.js";
import { currentPaths } from "../../../core/findings/attribution/current-path.js";
import type { Observation } from "../../../core/findings/types.js";
import { canonicalizeSnapshotRoot } from "../../../core/files/snapshot-root.js";
import { captureImportableRegistry } from "../../../core/files/capture-snapshot-registry.js";
import { findWorkspace } from "../../../core/project/workspace-owner.js";
import { compareCodeUnits } from "../../../shared/compare.js";

import type {
  CheckObservationSet,
  CheckRunContext,
  InspectionContext,
  ObservationCheckAdapter,
} from "../../../core/checks/contract/adapter.js";
import { collectOldSide } from "../../../core/checks/results/old-side.js";
import { inspectManagedCheck } from "../../../core/checks/applicability/inspect-check.js";
import { projectInputsMayHaveChanged } from "../../../core/checks/applicability/project-inputs.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import { analyzeSide } from "../../../core/checks/compiler/analyze-side.js";
import { prepareSnapshotAliases } from "../../../core/checks/compiler/prepare-aliases.js";
import { loadSnapshotProgramInput } from "../../../core/checks/compiler/config/config.js";
import { validateContainedRegistry, validateSpecifier } from "./containment.js";
import {
  workspaceDeclarations,
  workspacePackageNames,
} from "./declarations.js";
import { buildDependencyGraph } from "./graph.js";
import { normalizeDependencyViolations } from "./normalize-graph.js";

async function collectSide(
  context: CheckRunContext,
  side: SnapshotSide,
  onNamed?: NamedMessageListener,
): Promise<readonly Observation[]> {
  const { signal, snapshots } = context;
  const baseline = side === "baseline";
  const inspection = baseline
    ? context.baselineInspection
    : context.targetInspection;
  signal.throwIfAborted();
  const canonicalRoot = await canonicalizeSnapshotRoot(
    baseline ? snapshots.baselineDir : snapshots.targetDir,
  );
  if (canonicalRoot !== inspection.snapshotRoot) {
    throw new Error("Dependency architecture analysis failed.", {
      cause: new Error(
        "Snapshot root does not match the inspected repository root.",
      ),
    });
  }
  const workspace = findWorkspace(inspection, context.target.relativeRoot);
  if (workspace === undefined) return Object.freeze([]);
  const sourceFiles = workspace.sourceFiles
    .filter((path) => SOURCE_PATH.test(path))
    .sort(compareCodeUnits);
  if (sourceFiles.length === 0) return Object.freeze([]);
  const registry = await captureImportableRegistry(canonicalRoot);
  validateContainedRegistry(registry);
  const aliases = await prepareSnapshotAliases(
    canonicalRoot,
    inspection,
    workspace,
    { registry, onSpecifier: validateSpecifier },
  );
  const programInput =
    workspace.tsconfigPaths.length === 0
      ? undefined
      : await loadSnapshotProgramInput(canonicalRoot, canonicalRoot, workspace);
  const graph = await buildDependencyGraph({
    inspection,
    registry,
    sourceFiles,
    aliases,
    programInput,
    signal,
  });
  return normalizeDependencyViolations(graph, {
    snapshotRoot: canonicalRoot,
    allowedSources: new Set(sourceFiles),
    currentPath: currentPaths(context.changeSet.files)?.[side],
    onNamed,
    declarations: workspaceDeclarations({
      inspection,
      workspace,
      aliases,
      programInput,
      formerPackages: baseline
        ? []
        : workspacePackageNames(context.baselineInspection),
    }),
  });
}

export const dependencyArchitectureAdapter: ObservationCheckAdapter = {
  id: "dependencyArchitecture",
  output: "observations",
  inspect: (context: InspectionContext) =>
    inspectManagedCheck("dependencyArchitecture", context),
  async collect(context: CheckRunContext): Promise<CheckObservationSet> {
    try {
      const old = await collectOldSide(context, () =>
        analyzeSide("dependencyArchitecture", "baseline", () =>
          collectSide(context, "baseline"),
        ),
      );
      const baselineObservations = old.side ?? [];
      const targetObservations = await analyzeSide(
        "dependencyArchitecture",
        "target",
        () =>
          collectSide(
            context,
            "target",
            recordNewNamedMessages(
              baselineObservations,
              context.snapshots.targetDir,
            ),
          ),
      );
      old.compareWith(targetObservations);
      return {
        checkId: "dependencyArchitecture",
        target: context.target,
        baselineObservations,
        targetObservations,
        projectDelta: await projectInputsMayHaveChanged(
          context,
          context.target,
          "deletions",
        ),
      };
    } catch (error) {
      if (error instanceof CheckIncompleteError) throw error;
      throw new Error("Dependency architecture analysis failed.", {
        cause: error,
      });
    }
  },
};
