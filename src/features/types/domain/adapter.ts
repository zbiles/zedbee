import * as ts from "typescript";
import { defined } from "../../../shared/defined.js";
import { coverageEvidence } from "../../../core/findings/coverage-evidence.js";
import { classifyCompilerChanges } from "../../../core/checks/compiler/change-inputs.js";
import { findWorkspace } from "../../../core/project/workspace-owner.js";
import { verifyComparisonInputs } from "../../../core/checks/cache/comparison-inputs.js";
import { inspectManagedCheck } from "../../../core/checks/applicability/inspect-check.js";
import { collectRenamedBaselines } from "../../../core/checks/results/renamed-baselines.js";
import { compilerInputRelevance } from "../../../core/checks/compiler/inputs.js";
import { needsOldSide } from "../../../core/checks/results/needs-old-side.js";
import type {
  CheckObservationSet,
  ObservationCheckAdapter,
  CheckRunContext,
  InspectionContext,
} from "../../../core/checks/contract/adapter.js";
import { selectAffectedScope } from "./affected-scope.js";
import { createSnapshotProjectCoverage } from "../../../core/checks/compiler/project-coverage.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import { CapturedDependencies } from "../../../core/checks/cache/captured-dependencies.js";
import { pairLocationObservations } from "../../../core/findings/attribution/pair-locations.js";

import { collectSide } from "./collect-side.js";

type AffectedScope = Awaited<ReturnType<typeof selectAffectedScope>>;

async function scopeCoverageEvidence(
  context: CheckRunContext,
  scope: AffectedScope,
  selected: ReadonlySet<string> | undefined,
): Promise<Pick<CheckObservationSet, "coverageEvidence">> {
  if (scope.kind === "affected")
    return context.baseComparison === true
      ? { coverageEvidence: coverageEvidence("selected", selected ?? []) }
      : {};
  if (scope.reason !== "inputs") return {};
  const { broadPaths } = await classifyCompilerChanges(context);
  return { coverageEvidence: coverageEvidence("trigger", broadPaths) };
}

/** A declaration edit can break references on otherwise unchanged lines. */
async function hasProjectDelta(context: CheckRunContext): Promise<boolean> {
  if (context.changeSet.isEmpty) return false;
  if (context.policy.when === "always") return true;
  const workspace = findWorkspace(
    context.targetInspection,
    context.target.relativeRoot,
  )!;
  return (await compilerInputRelevance(context, workspace)).relevant;
}

async function collectTypes(
  context: CheckRunContext,
): Promise<CheckObservationSet> {
  const dependencies = new CapturedDependencies(context);
  const coverage = createSnapshotProjectCoverage(context, "types", {
    dependencies,
    // As `tsc` does.
    jsDocParsingMode: ts.JSDocParsingMode.ParseForTypeErrors,
  });
  const scope = await selectAffectedScope(context, coverage);
  const affected = scope.kind === "affected" ? scope.paths : undefined;
  const selected =
    context.baseComparison && scope.kind === "affected"
      ? new Set<string>()
      : undefined;
  const shared = { context, coverage, selected };
  const target = await collectSide({
    ...shared,
    target: context.target,
    side: "target",
    requestedPaths: affected,
  });
  const baseline = needsOldSide(context, target.observations)
    ? await collectRenamedBaselines(context, (baselineTarget, paths) =>
        collectSide({
          ...shared,
          target: baselineTarget,
          side: "baseline",
          requestedPaths: paths ?? affected,
        }),
      )
    : { observations: [], files: {} };
  context.signal.throwIfAborted();
  const dependencyInputs = dependencies.manifest();
  return {
    comparisonContext: verifyComparisonInputs(
      dependencies,
      context.config.reporting.messages,
    ),
    checkId: "types",
    ...(await scopeCoverageEvidence(context, scope, selected)),
    ...(scope.kind === "broad" && !context.changeSet.isEmpty
      ? { scopeReason: scope.reason }
      : {}),
    target: context.target,
    ...pairLocationObservations(baseline, target, context.changeSet),
    projectDelta: await hasProjectDelta(context),
    ...defined({ dependencyInputs }),
  };
}

export const typescriptAdapter: ObservationCheckAdapter = {
  id: "types",
  output: "observations",

  inspect: (context: InspectionContext) =>
    inspectManagedCheck("types", context),

  async collect(context): Promise<CheckObservationSet> {
    try {
      return await collectTypes(context);
    } catch (error) {
      context.signal.throwIfAborted();
      if (error instanceof CheckIncompleteError) throw error;
      throw new Error("TypeScript analysis failed.", { cause: error });
    }
  },
};
