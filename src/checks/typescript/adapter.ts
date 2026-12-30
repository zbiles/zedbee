import { coverageEvidence } from "../../findings/coverage-evidence.js";
import { classifyCompilerChanges } from "../compiler/change-inputs.js";
import { findWorkspace } from "../../project/workspace-owner.js";
import { verifyComparisonInputs } from "../project/comparison-context.js";
import { inspectManagedCheck } from "../contract/applicability.js";
import { collectRenamedBaselines } from "../results/renamed-baselines.js";
import {
  compilerInputRelevance,
  hasTypeScriptInputs,
} from "../compiler/inputs.js";
import { relative, resolve, sep } from "node:path";
import * as ts from "typescript";
import { settleSnapshotSides } from "../dispatch/settle-snapshot-sides.js";
import { compareCodeUnits } from "../../shared/compare.js";
import type { Observation } from "../../findings/types.js";
import type {
  CheckObservationSet,
  ObservationCheckAdapter,
} from "../contract/adapter.js";
import type { CheckTarget } from "../../catalog/check-target.js";
import type { RepositoryInspection } from "../../project/types.js";
import { createSnapshotProgram } from "./compiler-host.js";
import { selectAffectedScope } from "./affected-scope.js";
import {
  createSnapshotProjectCoverage,
  type SnapshotProjectCoverage,
} from "./project-coverage.js";
import { CheckIncompleteError } from "../results/incomplete-error.js";
import type {
  FilePolicyResolver,
  SnapshotSide,
} from "../../configuration/file-policy.js";
import { convertTypescriptDiagnostic } from "./convert-diagnostic.js";
import { captureAnalysisDependencies } from "./reuse-inputs.js";
import {
  pairTypescriptObservations,
  type TypescriptSnapshotObservations,
} from "./compare-diagnostics.js";
import { TYPESCRIPT_SOURCE } from "../compiler/paths.js";

export function scopedProgramDiagnostics(
  program: ts.Program,
  root: string,
  paths: ReadonlySet<string>,
  selected?: Set<string>,
): readonly ts.Diagnostic[] {
  const diagnostics: ts.Diagnostic[] = [
    ...program.getConfigFileParsingDiagnostics(),
    ...program.getOptionsDiagnostics(),
    ...program.getGlobalDiagnostics(),
  ];
  for (const source of program.getSourceFiles()) {
    const path = relative(root, source.fileName).split(sep).join("/");
    if (!paths.has(path)) continue;
    selected?.add(path);
    diagnostics.push(
      ...program.getSyntacticDiagnostics(source),
      ...program.getSemanticDiagnostics(source),
    );
    if (
      program.getCompilerOptions().declaration ||
      program.getCompilerOptions().composite
    )
      diagnostics.push(...program.getDeclarationDiagnostics(source));
  }
  return diagnostics;
}

function programObservations(
  programs: readonly ts.Program[],
  snapshotRoot: string,
  repositoryRoot: string,
  requestedPaths?: ReadonlySet<string>,
  selected?: Set<string>,
): Observation[] {
  return programs
    .flatMap((program) =>
      requestedPaths === undefined
        ? ts.getPreEmitDiagnostics(program)
        : scopedProgramDiagnostics(
            program,
            snapshotRoot,
            requestedPaths,
            selected,
          ),
    )
    .map((diagnostic) =>
      convertTypescriptDiagnostic(diagnostic, snapshotRoot, repositoryRoot),
    )
    .filter(
      (observation): observation is Observation => observation !== undefined,
    );
}

async function collectSide(
  repositoryRoot: string,
  inspection: RepositoryInspection,
  target: CheckTarget,
  coverage: SnapshotProjectCoverage,
  side: SnapshotSide,
  policyForFile: FilePolicyResolver,
  signal: AbortSignal,
  requestedPaths?: ReadonlySet<string>,
  selected?: Set<string>,
): Promise<TypescriptSnapshotObservations> {
  const workspace = findWorkspace(inspection, target.relativeRoot);
  if (workspace === undefined || !hasTypeScriptInputs(workspace)) {
    return { observations: Object.freeze([]), files: {} };
  }
  signal.throwIfAborted();
  const requested = workspace.sourceFiles.filter(
    (path) =>
      (requestedPaths === undefined || requestedPaths.has(path)) &&
      TYPESCRIPT_SOURCE.test(path) &&
      policyForFile("types", path, side).severity !== "off",
  );
  if (requested.length === 0 && requestedPaths === undefined)
    return { observations: Object.freeze([]), files: {} };
  const projectSet = await coverage.load(workspace, side);
  signal.throwIfAborted();
  const { programs, covered, projectPaths, files, canonicalRoot } = projectSet;
  const uncovered = await coverage.required(
    requested.filter((path) => !covered.has(path)).sort(compareCodeUnits),
    workspace,
    side,
  );
  if (uncovered.length > 0)
    throw new CheckIncompleteError({
      code: "TYPESCRIPT_PROJECT_MISMATCH",
      message:
        "TypeScript analysis could not cover requested files with the loaded TypeScript projects.",
      remediation:
        'Add the requested files to "files" or "include" in the appropriate contained TypeScript configuration, or disable the types check for files intentionally outside a project.',
      path: uncovered[0]!,
      paths: uncovered,
      projectPaths,
      snapshot: side === "baseline" ? "last-commit" : "staged",
    });
  const observations = programObservations(
    programs,
    resolve(canonicalRoot),
    resolve(repositoryRoot),
    requestedPaths,
    selected,
  ).sort(
    (left, right) =>
      compareCodeUnits(left.identity, right.identity) ||
      compareCodeUnits(left.message, right.message),
  );
  return { observations: Object.freeze(observations), files };
}

export const typescriptAdapter: ObservationCheckAdapter = {
  id: "types",
  output: "observations",

  inspect: (context: import("../contract/adapter.js").InspectionContext) =>
    inspectManagedCheck("types", context),

  async collect(context): Promise<CheckObservationSet> {
    try {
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
      const [baseline, target] = await settleSnapshotSides(
        () =>
          collectRenamedBaselines(context, (baselineTarget, paths) =>
            collectSide(
              context.repositoryRoot,
              context.baselineInspection,
              baselineTarget,
              coverage,
              "baseline",
              context.policyForFile,
              context.signal,
              paths ?? affected,
              selected,
            ),
          ),
        () =>
          collectSide(
            context.repositoryRoot,
            context.targetInspection,
            context.target,
            coverage,
            "target",
            context.policyForFile,
            context.signal,
            affected,
            selected,
          ),
        context.signal,
      );
      const dependencyInputs = dependencies.manifest();
      return {
        comparisonContext: verifyComparisonInputs(
          dependencies,
          context.config.reporting.diagnosticMessages,
        ),
        checkId: "types",
        ...(context.baseComparison !== true && scope.kind === "affected"
          ? {}
          : scope.kind === "affected"
            ? {
                coverageEvidence: coverageEvidence("selected", selected ?? []),
              }
            : scope.reason === "inputs"
              ? {
                  coverageEvidence: coverageEvidence(
                    "trigger",
                    (await classifyCompilerChanges(context)).broadPaths,
                  ),
                }
              : {}),
        ...(scope.kind === "broad" && !context.changeSet.isEmpty
          ? { scopeReason: scope.reason }
          : {}),
        target: context.target,
        ...pairTypescriptObservations(baseline, target, context.changeSet),
        // A declaration edit can break references on otherwise unchanged lines.
        projectDelta:
          !context.changeSet.isEmpty &&
          (context.policy.when === "always" ||
            (
              await compilerInputRelevance(
                context,
                findWorkspace(
                  context.targetInspection,
                  context.target.relativeRoot,
                )!,
              )
            ).relevant),
        ...(dependencyInputs === undefined ? {} : { dependencyInputs }),
      };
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
