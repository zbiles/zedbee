import { coverageEvidence } from "../../../core/findings/coverage-evidence.js";
import type { Observation } from "../../../core/findings/types.js";
import { classifyCompilerChanges } from "../../../core/checks/compiler/change-inputs.js";
import { inspectManagedCheck } from "../../../core/checks/applicability/inspect-check.js";
import type {
  CheckObservationSet,
  CheckRunContext,
  InspectionContext,
  ObservationCheckAdapter,
} from "../../../core/checks/contract/adapter.js";
import { settleSnapshotSides } from "../../../core/checks/results/settle-snapshot-sides.js";
import {
  planFixesWithWorkingText,
  type BatchFixPlanner,
  createManagedEslint,
  type ManagedEslintMode,
  managedReactCorrectnessConfig,
} from "../../managed-eslint/index.js";
import { changedFilePaths } from "../../../core/checks/project/changed-file-paths.js";
import type { ExactFileFixCandidate } from "../../../core/checks/contract/fix-candidate.js";
import {
  sourceMoves,
  workspaceOwns,
} from "../../../core/checks/results/source-moves.js";
import { isAnalyzerWorker } from "../../../core/checks/processes/analyzer-worker.js";
import { groupAnalysisFailure, type ReactCheckId } from "./analysis-failure.js";
import {
  ReactAnalysis,
  type PreparedReactSide,
  type ReactEngines,
} from "./analysis.js";
import { createReactVersionResolver } from "./version.js";

const MANAGED_ENGINES: ReactEngines = {
  correctnessConfig: managedReactCorrectnessConfig,
  createEngine: createManagedEslint,
  createVersionResolver: createReactVersionResolver,
};

async function planCorrectnessFixes(
  analysis: ReactAnalysis,
  context: CheckRunContext,
  planBatch: BatchFixPlanner,
): Promise<readonly ExactFileFixCandidate[]> {
  const prepared = await analysis.prepare(context, {
    target: context.target,
    side: "target",
  });
  if (prepared === undefined) return Object.freeze([]);
  const candidates: ExactFileFixCandidate[] = [];
  for (const group of prepared.groups) {
    context.signal.throwIfAborted();
    try {
      candidates.push(
        ...(await planBatch({
          context,
          checkId: "reactCorrectness",
          files: group.files,
          createEngine: () => analysis.createEngine(prepared, group),
        })),
      );
    } catch (error) {
      throw groupAnalysisFailure(
        error,
        context.signal,
        "reactCorrectness",
        group.files,
      );
    }
  }
  return Object.freeze(candidates);
}

/** Changed sources cannot affect other files, so only they need linting. */
async function changesAreLocal(context: CheckRunContext): Promise<boolean> {
  if (context.mergeComparison || context.policy.when === "always") return false;
  const changes = await classifyCompilerChanges(context);
  return (
    changes.complete &&
    !changes.requiresBroadComparison &&
    changes.unclassifiedPaths.size === 0
  );
}

function filesOf(side: PreparedReactSide | undefined): readonly string[] {
  return side?.groups.flatMap((group) => group.files) ?? [];
}

/** Baseline observations for code that moved in from another workspace. */
async function collectMovedBaselines(
  analysis: ReactAnalysis,
  context: CheckRunContext,
  evidence: string[] | undefined,
): Promise<readonly Observation[]> {
  const observations: Observation[] = [];
  const moves = await sourceMoves(context, analysis.id, {
    crossFileOnly: true,
  });
  const paths = new Set(
    moves.pairs
      .filter(
        (pair) =>
          pair.syntaxEqual &&
          workspaceOwns(context, "target", pair.target.entity.file) &&
          !workspaceOwns(context, "baseline", pair.baseline.entity.file),
      )
      .map((pair) => pair.baseline.entity.file),
  );
  for (const { relativeRoot, sourceFiles } of context.baselineInspection
    .workspaces) {
    const selectedPaths = new Set(
      sourceFiles.filter((file) => paths.has(file)),
    );
    if (selectedPaths.size === 0) continue;
    const prepared = await analysis.prepare(context, {
      target: { id: relativeRoot, kind: "workspace", relativeRoot },
      side: "baseline",
      selectedPaths,
    });
    if (evidence !== undefined)
      for (const file of filesOf(prepared)) evidence.push(file);
    observations.push(...(await analysis.observe(prepared, context.signal)));
  }
  return observations;
}

async function collectReact(
  analysis: ReactAnalysis,
  context: CheckRunContext,
): Promise<CheckObservationSet> {
  const local = await changesAreLocal(context);
  const prepare = (side: "baseline" | "target") =>
    analysis.prepare(context, {
      target: context.target,
      side,
      selectedPaths: local ? changedFilePaths(context, side) : undefined,
    });
  const baseline = await prepare("baseline");
  const target = await prepare("target");
  const [baselineObservations, targetObservations] = await settleSnapshotSides(
    () => analysis.observe(baseline, context.signal),
    () => analysis.observe(target, context.signal),
    context.signal,
    isAnalyzerWorker(),
  );
  const evidence =
    context.baseComparison === true
      ? [...filesOf(baseline), ...filesOf(target)]
      : undefined;
  const moved =
    analysis.id === "reactCorrectness"
      ? await collectMovedBaselines(analysis, context, evidence)
      : [];
  return {
    checkId: analysis.id,
    ...(evidence === undefined
      ? {}
      : { coverageEvidence: coverageEvidence("selected", evidence) }),
    target: context.target,
    baselineObservations: [...baselineObservations, ...moved],
    targetObservations,
  };
}

export function createReactAdapter(
  id: ReactCheckId,
  mode: ManagedEslintMode,
  engines: Partial<ReactEngines> = {},
): ObservationCheckAdapter {
  const analysis = new ReactAnalysis(id, mode, {
    ...MANAGED_ENGINES,
    ...engines,
  });
  return {
    id,
    output: "observations",
    inspect: (context: InspectionContext) => inspectManagedCheck(id, context),
    ...(id === "reactCorrectness"
      ? {
          planFixes: (context, findings) =>
            planFixesWithWorkingText(context, findings, (planBatch) =>
              planCorrectnessFixes(analysis, context, planBatch),
            ),
        }
      : {}),
    collect: (context) => collectReact(analysis, context),
  };
}
