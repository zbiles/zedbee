import {
  checkDefinition,
  usesCompiler,
} from "../../../../core/catalog/check-definitions.js";
import { defined } from "../../../../shared/defined.js";
import { sanitizeScopeReason } from "../../../../core/catalog/scope-reason.js";
import type { CheckId } from "../../../../core/catalog/check-ids.js";
import { compareObservationSets } from "../../../../core/findings/attribution/compare.js";
import type { SourceMoveMap } from "../../../../core/findings/attribution/source-moves.js";
import { sanitizeCoverageEvidence } from "../../../../core/findings/coverage-evidence.js";
import { compareFindings } from "../../../../core/findings/summarize.js";
import type {
  ChangedEntity,
  CheckResult,
  Finding,
} from "../../../../core/findings/types.js";
import type {
  CheckObservationSet,
  CheckRunContext,
} from "../../../../core/checks/contract/adapter.js";
import { sanitizeComparisonContext } from "../../../../core/checks/contract/comparison-context.js";
import {
  pairByLocation,
  pairMovableRules,
  pairMovedMetrics,
} from "./baseline-pairing.js";
import { changedEntities } from "./changed-entities.js";
import { CheckIncompleteError } from "../../../../core/checks/failures/incomplete-error.js";
import { effectiveMetricPolicy, metricFindings } from "./metric-findings.js";
import { captureObservationSources } from "./observation-paths.js";
import {
  assertUniqueMetricFingerprints,
  snapshotSet,
  type SnapshotSet,
} from "./observation-set.js";
import { sanitizeEslintAnalysis } from "../../../../core/checks/results/sanitize-eslint-analysis.js";
import { sourceMoves } from "../../../../core/checks/results/source-moves.js";

type ComparisonContext = ReturnType<typeof sanitizeComparisonContext>;

/** Type-aware checks only count once both snapshots used the same inputs. */
function requireComparableInputs(
  checkId: string,
  rawSet: CheckObservationSet,
  comparison: ComparisonContext | undefined,
): void {
  if (
    rawSet.projectDelta === true &&
    usesCompiler(checkId) &&
    rawSet.eslintAnalysis === undefined &&
    comparison === undefined
  )
    throw new CheckIncompleteError({
      code: "COMPARISON_INPUTS_UNVERIFIED",
      message:
        "Analysis did not provide validated snapshot comparison evidence.",
      remediation:
        "Rerun with an updated managed analyzer and a stable workspace installation.",
    });
  if (comparison !== undefined && comparison.status !== "comparable")
    throw new CheckIncompleteError({
      code: "COMPARISON_INPUTS_UNVERIFIED",
      message:
        "Analysis could not verify that the snapshot comparison used stable required inputs.",
      remediation:
        "Ensure dependencies are installed and unchanged while scanning, then rerun.",
    });
}

/** Finds moved source only for observations that a move can explain. */
async function movesFor(
  checkId: string,
  set: SnapshotSet,
  context: CheckRunContext,
): Promise<SourceMoveMap | undefined> {
  const definition = checkDefinition(checkId);
  const movableRules = definition?.movableRules;
  const supportsMoves = [...set.baseline, ...set.target].some(
    (observation) =>
      (definition?.metric === "complexity" &&
        observation.metric !== undefined) ||
      movableRules?.includes(observation.rule),
  );
  return supportsMoves
    ? await sourceMoves(context, checkId as CheckId, {
        crossFileOnly: movableRules === undefined,
      })
    : undefined;
}

function addedRanges(context: CheckRunContext) {
  return [...context.changeSet.files.values()].flatMap((file) =>
    file.status === "deleted"
      ? []
      : file.addedRanges.map((range) => ({ file: file.path, ...range })),
  );
}

interface PairingScope {
  readonly compareAllObservations: boolean;
  /** Every old problem was looked for in the new code, so the rest are new. */
  readonly followsOldProblems: boolean;
}

function identityFindings(
  set: SnapshotSet,
  entities: readonly ChangedEntity[],
  context: CheckRunContext,
  { compareAllObservations, followsOldProblems }: PairingScope,
): readonly Finding[] {
  return compareObservationSets(
    set.baseline.filter(
      (observation) =>
        compareAllObservations || observation.metric === undefined,
    ),
    set.target.filter(
      (observation) =>
        compareAllObservations || observation.metric === undefined,
    ),
    {
      changedPaths: [...context.changeSet.files.values()]
        .filter((file) => file.status !== "deleted")
        .map((file) => file.path),
      changedEntityIdentities: entities.map((entity) => entity.identity),
      repositoryDelta:
        context.target.kind === "repository" && !context.changeSet.isEmpty,
      projectDelta: context.mergeComparison === true || set.projectDelta,
      fileDelta: followsOldProblems,
      addedRanges: addedRanges(context),
      syntaxOwnership: true,
    },
  );
}

/** Says on each staged finding why source moves could not be ruled out. */
function withMoveDiagnostics(
  findings: readonly Finding[],
  moves: SourceMoveMap | undefined,
): readonly Finding[] {
  if (moves === undefined || moves.diagnostics.length === 0) return findings;
  const evidence = moves.diagnostics.map((code) => `source-move:${code}`);
  return findings.map((finding) =>
    finding.attribution.staged
      ? {
          ...finding,
          attribution: {
            ...finding.attribution,
            evidence: [...finding.attribution.evidence, ...evidence],
          },
        }
      : finding,
  );
}

function completedResult(
  checkId: string,
  rawSet: CheckObservationSet,
  outcome: {
    readonly comparison: ComparisonContext | undefined;
    readonly target: string;
    readonly findings: readonly Finding[];
  },
): CheckResult {
  const { comparison, target, findings } = outcome;
  const eslintAnalysis =
    rawSet.eslintAnalysis === undefined
      ? undefined
      : sanitizeEslintAnalysis(rawSet.eslintAnalysis);
  const checkedNothing = eslintAnalysis?.checkedFiles === 0;
  return {
    ...(rawSet.coverageEvidence === undefined
      ? {}
      : {
          coverageEvidence: sanitizeCoverageEvidence(rawSet.coverageEvidence),
        }),
    ...defined({ comparisonContext: comparison, eslintAnalysis }),
    ...(rawSet.scopeReason === undefined
      ? {}
      : { scopeReason: sanitizeScopeReason(rawSet.scopeReason) }),
    ...(checkedNothing
      ? {
          skipReason:
            "Project ESLint did not check any files; all candidate files were ignored or excluded.",
        }
      : {}),
    checkId,
    target,
    status: checkedNothing ? "skipped" : "completed",
    durationMs: 0,
    findings,
  };
}

/** Compares a check's baseline and target observations into its findings. */
export async function observationCheckResult(
  checkId: string,
  rawSet: CheckObservationSet,
  context: CheckRunContext,
  requiresBaseline: boolean,
): Promise<CheckResult> {
  const comparison =
    rawSet.comparisonContext === undefined
      ? undefined
      : sanitizeComparisonContext(rawSet.comparisonContext);
  requireComparableInputs(checkId, rawSet, comparison);
  let set = snapshotSet(rawSet, checkId, context.target, requiresBaseline);
  const hasMetrics = [...set.baseline, ...set.target].some(
    (observation) => observation.metric !== undefined,
  );
  const metricPolicy = hasMetrics
    ? effectiveMetricPolicy(checkId, context.policy)
    : undefined;
  assertUniqueMetricFingerprints("baseline", set.baseline);
  assertUniqueMetricFingerprints("target", set.target);
  const moves = await movesFor(checkId, set, context);
  const sources = await captureObservationSources(checkId, context, set, moves);
  const pairedByLocation =
    context.mergeComparison === true ||
    checkDefinition(checkId)?.pairsByLocation === true;
  if (pairedByLocation)
    set = await pairByLocation(set, sources, context.changeSet);
  if (moves !== undefined)
    set =
      checkDefinition(checkId)?.movableRules === undefined
        ? pairMovedMetrics(set, moves)
        : await pairMovableRules(set, moves, sources, context);
  const entities = await changedEntities(
    context,
    set.target,
    sources.targetRegistry,
  );
  const nonMetricFindings = identityFindings(set, entities, context, {
    compareAllObservations:
      checkDefinition(checkId)?.metric === "severity" &&
      metricPolicy === undefined,
    followsOldProblems:
      pairedByLocation || checkDefinition(checkId)?.pairsByValue === true,
  });
  const metrics = metricFindings(checkId, set, entities, context);
  return completedResult(checkId, rawSet, {
    comparison,
    target: context.target.id,
    findings: [
      ...withMoveDiagnostics([...nonMetricFindings, ...metrics], moves),
    ].sort(compareFindings),
  });
}
