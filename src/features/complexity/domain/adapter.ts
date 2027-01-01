import { ANALYSIS_FAILED } from "./metric-observations.js";
import { coverageEvidence } from "../../../core/findings/coverage-evidence.js";
import type {
  CheckObservationSet,
  CheckRunContext,
  InspectionContext,
  ObservationCheckAdapter,
} from "../../../core/checks/contract/adapter.js";
import type { Observation } from "../../../core/findings/types.js";
import { needsOldSide } from "../../../core/checks/results/needs-old-side.js";
import { inspectManagedCheck } from "../../../core/checks/applicability/inspect-check.js";
import { selectedChangedPaths } from "../../../core/checks/project/changed-file-paths.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import {
  sourceMoves,
  workspaceOwns,
} from "../../../core/checks/results/source-moves.js";
import {
  pairClassMetricObservations,
  type ComplexitySnapshot,
} from "./pair-class-metrics.js";
import { pairUnnamedFunctions } from "./pair-unnamed-functions.js";
import { pairRenamedFunctions } from "./pair-renamed-functions.js";
import {
  collectSnapshotMetrics,
  type ComplexityMetric,
} from "./snapshot-metrics.js";

type SourceMoves = Awaited<ReturnType<typeof sourceMoves>>;

/** Changed baseline files, plus those whose code moved into this workspace. */
function baselinePaths(
  context: CheckRunContext,
  { checkId }: ComplexityMetric,
  moves: SourceMoves,
): ReadonlySet<string> {
  const paths = new Set(selectedChangedPaths(context, checkId, "baseline"));
  for (const pair of moves.pairs) {
    if (workspaceOwns(context, "target", pair.target.entity.file))
      paths.add(pair.baseline.entity.file);
  }
  return paths;
}

function exceedsLimit({ metric }: Observation): boolean {
  return metric !== undefined && metric.value > (metric.limit ?? 0);
}

/**
 * Old code that cannot be parsed only matters once new code is over its limit,
 * so a commit that repairs broken syntax still completes.
 */
function withoutUnreadableBaseline(
  context: CheckRunContext,
  target: ComplexitySnapshot,
  error: unknown,
): ComplexitySnapshot {
  if (
    !(error instanceof CheckIncompleteError) ||
    needsOldSide(context, target.observations.filter(exceedsLimit))
  )
    throw error;
  return { observations: [], files: {} };
}

async function measureSides(
  context: CheckRunContext,
  metric: ComplexityMetric,
  moves: SourceMoves,
  evidence: string[] | undefined,
): Promise<{ baseline: ComplexitySnapshot; target: ComplexitySnapshot }> {
  const [baseline, target] = await Promise.allSettled([
    collectSnapshotMetrics(context, {
      side: "baseline",
      metric,
      selectedPaths: baselinePaths(context, metric, moves),
      evidence,
    }),
    collectSnapshotMetrics(context, {
      side: "target",
      metric,
      selectedPaths: selectedChangedPaths(context, metric.checkId, "target"),
      evidence,
    }),
  ]);
  if (target.status === "rejected") throw target.reason;
  return {
    baseline:
      baseline.status === "fulfilled"
        ? baseline.value
        : withoutUnreadableBaseline(context, target.value, baseline.reason),
    target: target.value,
  };
}

/** Pair class members, leaving code that moved between files to its own pairing. */
function pairObservations(
  context: CheckRunContext,
  moves: SourceMoves,
  baseline: ComplexitySnapshot,
  target: ComplexitySnapshot,
) {
  const movedIdentities = new Set(
    moves.pairs
      .filter((pair) => pair.baseline.entity.file !== pair.target.entity.file)
      .map((pair) => pair.baseline.entity.identity),
  );
  const paired = pairClassMetricObservations(
    {
      ...baseline,
      observations: baseline.observations.filter(
        ({ identity }) => !movedIdentities.has(identity),
      ),
    },
    target,
    context.changeSet,
  );
  return {
    ...paired,
    baselineObservations: [
      ...pairRenamedFunctions(
        baseline,
        pairUnnamedFunctions(
          baseline,
          paired.baselineObservations,
          target,
          exceedsLimit,
        ),
        target,
        exceedsLimit,
      ),
      ...baseline.observations.filter(({ identity }) =>
        movedIdentities.has(identity),
      ),
    ],
  };
}

async function collectComplexity(
  context: CheckRunContext,
  metric: ComplexityMetric,
): Promise<CheckObservationSet> {
  context.signal.throwIfAborted();
  const { checkId } = metric;
  const moves = await sourceMoves(context, checkId, { crossFileOnly: true });
  const evidence: string[] | undefined =
    context.baseComparison === true ? [] : undefined;
  const { baseline, target } = await measureSides(
    context,
    metric,
    moves,
    evidence,
  );
  return {
    checkId,
    ...(evidence === undefined
      ? {}
      : { coverageEvidence: coverageEvidence("selected", evidence) }),
    target: context.target,
    ...pairObservations(context, moves, baseline, target),
  };
}

function createComplexityAdapter(
  metric: ComplexityMetric,
): ObservationCheckAdapter {
  return {
    id: metric.checkId,
    output: "observations",
    inspect: (context: InspectionContext) =>
      inspectManagedCheck(metric.checkId, context),
    async collect(context: CheckRunContext): Promise<CheckObservationSet> {
      try {
        return await collectComplexity(context, metric);
      } catch (error) {
        if (error instanceof CheckIncompleteError) throw error;
        throw new Error(ANALYSIS_FAILED, { cause: error });
      }
    },
  };
}

export const cyclomaticComplexityAdapter = createComplexityAdapter({
  checkId: "cyclomaticComplexity",
  name: "cyclomatic-complexity",
});

export const readabilityComplexityAdapter = createComplexityAdapter({
  checkId: "readabilityComplexity",
  name: "readability-complexity",
});

export const complexityAdapters = Object.freeze([
  cyclomaticComplexityAdapter,
  readabilityComplexityAdapter,
]);
