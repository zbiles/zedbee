import { findWorkspace } from "../../project/workspace-owner.js";
import { snapshotEntryPoints } from "./entry-configuration.js";
import { join } from "node:path";
import { CheckIncompleteError } from "../results/incomplete-error.js";
import { loadSnapshotAliases } from "../typescript/aliases.js";
import { inspectManagedCheck } from "../contract/applicability.js";
import { projectInputsMayHaveChanged } from "../project/project-inputs.js";
import { compareCodeUnits } from "../../shared/compare.js";
import type { Observation } from "../../findings/types.js";
import { canonicalizeSnapshotRoot } from "../../project/snapshot-root.js";
import { captureSnapshotRegistry } from "../../project/capture-snapshot-registry.js";
import { type SnapshotRegistry } from "../../project/snapshot-registry.js";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../../project/types.js";
import type {
  CheckObservationSet,
  CheckRunContext,
  ObservationCheckAdapter,
} from "../contract/adapter.js";
import type { CheckTarget } from "../../catalog/check-target.js";
import {
  CapturedDependencies,
  type DependencyCaptureContext,
} from "../cache/captured-dependencies.js";
import {
  sanitizeDependencyInputManifest,
  type DependencyInputManifest,
} from "../cache/dependency-inputs.js";
import { exportCurrentAnalysisSourceCapture } from "../../project/source-transport.js";
import { runCapturedKnip } from "./executor.js";
import { createManagedKnipConfig } from "./managed-config.js";
import { parseKnipReport } from "./parse-report.js";
import {
  createKnipImportValidator,
  validateWorkspaceImports,
} from "./import-boundary.js";
import { INERT_TSCONFIG } from "./captured-filesystem.js";

async function validateSnapshotInputs(
  snapshotRoot: string,
  workspace: WorkspaceInspection,
  signal: AbortSignal,
  capture?: CapturedDependencies,
  suppliedRegistry?: SnapshotRegistry,
): Promise<void> {
  const registry =
    suppliedRegistry ?? (await captureSnapshotRegistry(snapshotRoot));
  const aliases = await loadSnapshotAliases(snapshotRoot, workspace, registry);
  const { validateImport, collectCommentImports } =
    await createKnipImportValidator(
      registry,
      capture === undefined
        ? undefined
        : async (path) => capture.assertMissing(path),
      (sourcePath, specifier) => aliases.resolve(sourcePath, specifier),
    );
  if (registry.resolve(INERT_TSCONFIG) !== undefined) {
    throw new TypeError("Reserved managed Knip path is present");
  }
  await validateWorkspaceImports(
    registry,
    workspace.sourceFiles,
    collectCommentImports,
    validateImport,
  );
}

async function collectSide(
  snapshotRoot: string,
  inspection: RepositoryInspection,
  target: CheckTarget,
  signal: AbortSignal,
  captureContext: DependencyCaptureContext,
  guards: CapturedDependencies,
  entryPoints: readonly string[],
  allowMissingExplicit = false,
): Promise<{
  observations: readonly Observation[];
  dependencyInputs?: DependencyInputManifest;
}> {
  signal.throwIfAborted();
  const canonicalRoot = await canonicalizeSnapshotRoot(snapshotRoot);
  if (canonicalRoot !== inspection.snapshotRoot) {
    throw new TypeError("Inspection does not match Knip snapshot");
  }
  const workspace = findWorkspace(inspection, target.relativeRoot);
  if (workspace === undefined)
    return {
      observations: Object.freeze([]),
      dependencyInputs: guards.manifest()!,
    };
  // One snapshot walk per side; the consumers below reuse this registry
  // instead of re-capturing it.
  const registry = await captureSnapshotRegistry(canonicalRoot);
  await validateSnapshotInputs(
    canonicalRoot,
    workspace,
    signal,
    guards,
    registry,
  );
  const sourceCapture = exportCurrentAnalysisSourceCapture();
  const result = await runCapturedKnip(
    {
      context: captureContext,
      snapshotRoot: canonicalRoot,
      workspace: workspace.relativeRoot,
      config: await createManagedKnipConfig(
        canonicalRoot,
        inspection,
        workspace,
        async (path) => guards.assertMissing(path),
        entryPoints,
        {
          registry,
          allowMissingExplicit,
          sourceCapture: (path) => {
            guards.fileExists(join(canonicalRoot, path));
          },
        },
      ),
      ...(sourceCapture === undefined ? {} : { sourceCapture }),
    },
    signal,
  );
  signal.throwIfAborted();
  await validateSnapshotInputs(canonicalRoot, workspace, signal);
  return {
    observations: parseKnipReport(
      result.report,
      new Set([...workspace.sourceFiles, workspace.manifestPath]),
    ),
    ...(result.dependencyInputs === undefined
      ? {}
      : { dependencyInputs: result.dependencyInputs }),
  };
}

/** One manifest for both sides; undefined when a side is uncached or they disagree. */
function mergeDependencyInputs(
  manifests: (DependencyInputManifest | undefined)[],
): DependencyInputManifest | undefined {
  const complete = manifests.filter(
    (item): item is DependencyInputManifest => item !== undefined,
  );
  if (complete.length !== manifests.length) return undefined;
  const roots = complete[0]!.roots;
  const probes = new Map<string, DependencyInputManifest["probes"][number]>();
  for (const manifest of complete) {
    if (manifest.roots !== roots) return undefined;
    for (const probe of manifest.probes) {
      const key = `${probe.path}:${probe.kind === "directory" ? "listing" : "entry"}`;
      const previous = probes.get(key);
      if (
        previous !== undefined &&
        JSON.stringify(previous) !== JSON.stringify(probe)
      )
        return undefined;
      probes.set(key, probe);
    }
  }
  try {
    return sanitizeDependencyInputManifest({
      version: 1,
      roots,
      probes: [...probes.values()].sort((a, b) =>
        compareCodeUnits(`${a.path}:${a.kind}`, `${b.path}:${b.kind}`),
      ),
    });
  } catch {
    /* Bounded unsupported metadata remains uncached. */
    return undefined;
  }
}

export const deadCodeAdapter: ObservationCheckAdapter = {
  id: "deadCode",
  output: "observations",
  inspect: (context: import("../contract/adapter.js").InspectionContext) =>
    inspectManagedCheck("deadCode", context),
  async collect(context: CheckRunContext): Promise<CheckObservationSet> {
    try {
      const captureContext = {
        repositoryRoot: context.repositoryRoot,
        snapshots: {
          baselineDir: context.baselineInspection.snapshotRoot,
          targetDir: context.targetInspection.snapshotRoot,
        },
      };
      const guards = new CapturedDependencies(captureContext, "knip");
      const baseline = await collectSide(
        context.snapshots.baselineDir,
        context.baselineInspection,
        context.target,
        context.signal,
        captureContext,
        guards,
        await snapshotEntryPoints(
          context.baselineInspection,
          context.config,
          context.repositoryRoot,
          true,
          (path) => {
            guards.fileExists(
              join(context.baselineInspection.snapshotRoot, path),
            );
          },
        ),
        true,
      );
      const target = await collectSide(
        context.snapshots.targetDir,
        context.targetInspection,
        context.target,
        context.signal,
        captureContext,
        guards,
        await snapshotEntryPoints(
          context.targetInspection,
          context.config,
          context.repositoryRoot,
          false,
          (path) => {
            guards.fileExists(
              join(context.targetInspection.snapshotRoot, path),
            );
          },
        ),
      );
      const dependencyInputs = mergeDependencyInputs([
        guards.manifest(),
        baseline.dependencyInputs,
        target.dependencyInputs,
      ]);
      return {
        checkId: "deadCode",
        target: context.target,
        baselineObservations: baseline.observations,
        targetObservations: target.observations,
        ...(dependencyInputs === undefined ? {} : { dependencyInputs }),
        projectDelta: await projectInputsMayHaveChanged(
          context,
          context.target,
          "all",
          "deadCode",
        ),
      };
    } catch (error) {
      if (error instanceof CheckIncompleteError) throw error;
      throw new Error("Dead-code analysis failed.", { cause: error });
    }
  },
};
