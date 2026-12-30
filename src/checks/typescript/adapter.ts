import { defined } from "../../shared/defined.js";
import { coverageEvidence } from "../../findings/coverage-evidence.js";
import { classifyCompilerChanges } from "../compiler/change-inputs.js";
import { findWorkspace } from "../../project/workspace-owner.js";
import { verifyComparisonInputs } from "../project/comparison-inputs.js";
import { inspectManagedCheck } from "../contract/applicability.js";
import { collectRenamedBaselines } from "../results/renamed-baselines.js";
import { compilerInputRelevance } from "../compiler/inputs.js";
import { settleSnapshotSides } from "../dispatch/settle-snapshot-sides.js";
import type { Observation } from "../../findings/types.js";
import type {
  CheckObservationSet,
  ObservationCheckAdapter,
  CheckRunContext,
  InspectionContext,
} from "../contract/adapter.js";
import { createSnapshotProgram } from "./compiler-host.js";
import { selectAffectedScope } from "./affected-scope.js";
import { createSnapshotProjectCoverage } from "./project-coverage.js";
import { CheckIncompleteError } from "../results/incomplete-error.js";
import { captureAnalysisDependencies } from "./reuse-inputs.js";
import { pairTypescriptObservations } from "./compare-diagnostics.js";
import { TYPESCRIPT_SOURCE } from "../compiler/paths.js";
import { collectSide, programObservations } from "./collect-side.js";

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
  const dependencies = captureAnalysisDependencies(context);
  const coverage = createSnapshotProjectCoverage(
    context,
    "types",
    dependencies,
  );
  const scope = await selectAffectedScope(context, coverage);
  const affected = scope.kind === "affected" ? scope.paths : undefined;
  const selected =
    context.baseComparison && scope.kind === "affected"
      ? new Set<string>()
      : undefined;
  const shared = { context, coverage, selected };
  const [baseline, target] = await settleSnapshotSides(
    () =>
      collectRenamedBaselines(context, (baselineTarget, paths) =>
        collectSide({
          ...shared,
          target: baselineTarget,
          side: "baseline",
          requestedPaths: paths ?? affected,
        }),
      ),
    () =>
      collectSide({
        ...shared,
        target: context.target,
        side: "target",
        requestedPaths: affected,
      }),
    context.signal,
  );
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
    ...pairTypescriptObservations(baseline, target, context.changeSet),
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

export interface InMemoryTypescriptSnapshots {
  readonly baseline: Readonly<Record<string, string>>;
  readonly target: Readonly<Record<string, string>>;
  readonly live?: Readonly<Record<string, string>>;
}

/** Focused pure harness used to verify baseline comparison without filesystem fixtures. */
export async function analyzeTypescriptSnapshots(
  snapshots: InMemoryTypescriptSnapshots,
): Promise<readonly Observation[]> {
  const analyze = (
    files: Readonly<Record<string, string>>,
  ): readonly Observation[] => {
    const rootNames = Object.keys(files).filter((path) =>
      TYPESCRIPT_SOURCE.test(path),
    );
    const { programs } = createSnapshotProgram({
      repositoryRoot: process.cwd(),
      files,
      rootNames,
      options: { strict: true },
    });
    return programObservations(programs, process.cwd(), process.cwd());
  };
  const baseline = new Map(
    analyze(snapshots.baseline).map((item) => [item.identity, item]),
  );
  return Object.freeze(
    analyze(snapshots.target).filter((item) => !baseline.has(item.identity)),
  );
}
