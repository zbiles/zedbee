import { defined } from "../../../shared/defined.js";
import type { CheckFixCandidate } from "../../../core/checks/results/fix-candidate.js";
import type { Finding } from "../../../core/findings/types.js";
import type {
  InspectionContext,
  CheckObservationSet,
  CheckRunContext,
  ObservationCheckAdapter,
} from "../../../core/checks/contract/adapter.js";
import type { SnapshotSide } from "../../../core/configuration/file-policy.js";
import type { CheckTarget } from "../../../core/catalog/check-target.js";
import { collectLintSide } from "./collect-lint-side.js";
import { prepareLintSide } from "./prepare-lint-side.js";
import { selectedChangedPaths } from "../../../core/checks/project/changed-file-paths.js";
import { findWorkspace } from "../../../core/project/workspace-owner.js";
import { verifyComparisonInputs } from "../../../core/checks/project/comparison-inputs.js";
import { collectProjectEslint } from "./project/adapter.js";
import { inspectManagedCheck } from "../../../core/checks/applicability/inspect-check.js";
import { collectRenamedBaselines } from "../../../core/checks/results/renamed-baselines.js";
import { coverageEvidence } from "../../../core/findings/coverage-evidence.js";
import { isChangedSourceLintScope } from "../../../core/checks/applicability/lint-scope.js";
import { classifyCompilerChanges } from "../../../core/checks/compiler/change-inputs.js";
import { compilerInputRelevance } from "../../../core/checks/compiler/inputs.js";
import { pairLocationObservations } from "../../../core/findings/attribution/pair-locations.js";
import {
  createManagedEslint,
  planManagedEslintFixes,
} from "../../managed-eslint/index.js";
import { captureAnalysisDependencies } from "../../../core/checks/compiler/reuse-inputs.js";
import { createSnapshotProjectCoverage } from "../../../core/checks/compiler/project-coverage.js";
import { settleSnapshotSides } from "../../../core/checks/results/settle-snapshot-sides.js";
import { isAnalyzerWorker } from "../../../core/checks/contract/serialized-context.js";
import {
  type LintEslintEngineFactory,
  lintBatches,
  lintEngineOptions,
} from "./lint-batches.js";
import { type LintBatchScope, lintBatchFailure } from "./lint-failure.js";

type CompilerChanges = Awaited<ReturnType<typeof classifyCompilerChanges>>;

function usesProjectEngine(context: CheckRunContext): boolean {
  return "engine" in context.policy && context.policy.engine === "project";
}

async function planLintFixes(
  context: CheckRunContext,
  findings: readonly Finding[],
  engineFactory: LintEslintEngineFactory,
): Promise<readonly CheckFixCandidate[]> {
  const prepared = await prepareLintSide({
    context,
    coverage: createSnapshotProjectCoverage(
      context,
      "lint",
      undefined,
      "planFixes",
    ),
    target: context.target,
    side: "target",
    operation: "planFixes",
  });
  if (prepared === undefined) return Object.freeze([]);
  const scope: LintBatchScope = {
    side: "target",
    ref: context.snapshots.targetRef,
    projectPaths: prepared.projectPaths,
    operation: "planFixes",
  };
  const candidates: CheckFixCandidate[] = [];
  for (const group of prepared.groups) {
    context.signal.throwIfAborted();
    for (const batch of lintBatches(prepared, group.files)) {
      try {
        candidates.push(
          ...(await planManagedEslintFixes(
            {
              context,
              checkId: "lint",
              files: batch.files,
              createEngine: () =>
                engineFactory(lintEngineOptions(prepared, group, batch)),
            },
            findings,
          )),
        );
      } catch (error) {
        context.signal.throwIfAborted();
        throw lintBatchFailure(error, batch.files, scope, {
          reason: "execution",
          untypedMessage: "Managed lint fix planning failed.",
        });
      }
    }
  }
  return Object.freeze(candidates);
}

function lintCoverageEvidence(
  context: CheckRunContext,
  narrow: boolean,
  selected: ReadonlySet<string> | undefined,
  changes: CompilerChanges | undefined,
): Pick<CheckObservationSet, "coverageEvidence"> {
  if (narrow)
    return context.baseComparison === true
      ? { coverageEvidence: coverageEvidence("selected", selected ?? []) }
      : {};
  return changes?.complete && changes.broadPaths.size > 0
    ? { coverageEvidence: coverageEvidence("trigger", changes.broadPaths) }
    : {};
}

/** Why the whole workspace was linted rather than only the changed files. */
function broadScopeReason(
  context: CheckRunContext,
  changes: CompilerChanges | undefined,
): NonNullable<CheckObservationSet["scopeReason"]> {
  if (context.policy.when === "always") return "policy";
  if (context.mergeComparison) return "merge";
  return changes?.complete &&
    (changes.requiresBroadComparison ||
      changes.localNpmInputs.size > 0 ||
      changes.unclassifiedPaths.size > 0)
    ? "inputs"
    : "unavailable";
}

async function hasProjectDelta(context: CheckRunContext): Promise<boolean> {
  if (context.changeSet.isEmpty) return false;
  const workspace = findWorkspace(
    context.targetInspection,
    context.target.relativeRoot,
  );
  return (
    workspace !== undefined &&
    ((await compilerInputRelevance(context, workspace)).relevant ||
      context.policy.when === "always")
  );
}

async function collectManagedLint(
  context: CheckRunContext,
  engineFactory: LintEslintEngineFactory,
): Promise<CheckObservationSet> {
  const dependencies = captureAnalysisDependencies(context);
  const coverage = createSnapshotProjectCoverage(context, "lint", dependencies);
  const narrow = await isChangedSourceLintScope(context);
  const selected =
    context.baseComparison && narrow ? new Set<string>() : undefined;
  const changes =
    narrow ||
    context.changeSet.isEmpty ||
    context.mergeComparison ||
    context.policy.when === "always"
      ? undefined
      : await classifyCompilerChanges(context);
  const collectSide = (
    side: SnapshotSide,
    target: CheckTarget,
    paths?: ReadonlySet<string>,
  ) =>
    collectLintSide(
      {
        context,
        coverage,
        target,
        side,
        requestedPaths:
          paths ??
          (narrow ? selectedChangedPaths(context, "lint", side) : undefined),
      },
      engineFactory,
      selected,
    );
  const [baseline, target] = await settleSnapshotSides(
    () =>
      collectRenamedBaselines(context, (baselineTarget, paths) =>
        collectSide("baseline", baselineTarget, paths),
      ),
    () => collectSide("target", context.target),
    context.signal,
    isAnalyzerWorker(),
  );
  const dependencyInputs = dependencies.manifest();
  return {
    comparisonContext: verifyComparisonInputs(
      dependencies,
      context.config.reporting.messages,
    ),
    checkId: "lint",
    ...lintCoverageEvidence(context, narrow, selected, changes),
    ...(!narrow && !context.changeSet.isEmpty
      ? { scopeReason: broadScopeReason(context, changes) }
      : {}),
    target: context.target,
    ...pairLocationObservations(baseline, target, context.changeSet),
    projectDelta: await hasProjectDelta(context),
    ...defined({ dependencyInputs }),
  };
}

export function createLintAdapter(
  engineFactory: LintEslintEngineFactory = createManagedEslint,
): ObservationCheckAdapter {
  return {
    id: "lint",
    output: "observations",

    inspect: (context: InspectionContext) =>
      inspectManagedCheck("lint", context),

    planFixes: async (context, findings) =>
      usesProjectEngine(context)
        ? []
        : planLintFixes(context, findings, engineFactory),

    collect: async (context) =>
      usesProjectEngine(context)
        ? collectProjectEslint(context)
        : collectManagedLint(context, engineFactory),
  };
}

export const lintAdapter: ObservationCheckAdapter = createLintAdapter();
