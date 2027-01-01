import { pathBelowRoot } from "../../../shared/repository-path.js";
import { compareObservations } from "../../../core/findings/observation-order.js";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import { resolve } from "node:path";
import * as ts from "typescript";
import type { CheckTarget } from "../../../core/catalog/check-target.js";
import type { SnapshotSide } from "../../../core/configuration/file-policy.js";
import type { SnapshotLocationObservations as TypescriptSnapshotObservations } from "../../../core/findings/attribution/pair-locations.js";
import type { Observation } from "../../../core/findings/types.js";
import { hasIgnoredDirectorySegment } from "../../../core/files/ignored-directories.js";
import { findWorkspace } from "../../../core/project/workspace-owner.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import { hasTypeScriptInputs } from "../../../core/checks/compiler/inputs.js";
import { TYPESCRIPT_SOURCE } from "../../../core/checks/compiler/paths.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import { programRealPath } from "../../../core/checks/compiler/host/compiler-host.js";
import { convertTypescriptDiagnostic } from "./convert-diagnostic.js";
import type { SnapshotProjectCoverage } from "../../../core/checks/compiler/project-coverage.js";

/** Diagnostics for repository files, or only for some of them. */
export function scopedProgramDiagnostics(
  program: ts.Program,
  root: string,
  paths: ReadonlySet<string> | undefined,
  selected?: Set<string>,
): readonly ts.Diagnostic[] {
  const diagnostics: ts.Diagnostic[] = [
    ...program.getConfigFileParsingDiagnostics(),
    ...program.getOptionsDiagnostics(),
    ...program.getGlobalDiagnostics(),
  ];
  for (const source of program.getSourceFiles()) {
    const path = pathBelowRoot(root, programRealPath(program, source.fileName));
    if (
      path === undefined ||
      paths?.has(path) === false ||
      hasIgnoredDirectorySegment(path)
    )
      continue;
    selected?.add(path);
    diagnostics.push(
      ...program.getSyntacticDiagnostics(source),
      ...program.getSemanticDiagnostics(source),
    );
    if (program.getCompilerOptions().declaration)
      diagnostics.push(...program.getDeclarationDiagnostics(source));
  }
  return diagnostics;
}

/**
 * TypeScript checks installed declaration files unless told to skip them. That
 * can double a scan, so it happens only when a project asks for it.
 */
function checksInstalledTypes(program: ts.Program): boolean {
  return program.getCompilerOptions().skipLibCheck === false;
}

/** Folders like dist are read for their types, but their code is not checked. */
function isInIgnoredDirectory({ location }: Observation): boolean {
  return location !== undefined && hasIgnoredDirectorySegment(location.file);
}

/** Two projects that include the same file both report its problems. */
function withoutRepeats(
  observations: readonly Observation[],
): readonly Observation[] {
  const byProblem = new Map<string, Observation>();
  for (const observation of observations) {
    const { identity, comparisonIdentity, location } = observation;
    const problem = JSON.stringify([identity, comparisonIdentity, location]);
    if (!byProblem.has(problem)) byProblem.set(problem, observation);
  }
  return [...byProblem.values()];
}

export function programObservations(
  programs: readonly ts.Program[],
  snapshotRoot: string,
  repositoryRoot: string,
  scope: Partial<Pick<TypesSideRequest, "requestedPaths" | "selected">> = {},
): Observation[] {
  const { requestedPaths, selected } = scope;
  return programs
    .flatMap((program) =>
      (requestedPaths === undefined && checksInstalledTypes(program)
        ? ts.getPreEmitDiagnostics(program)
        : scopedProgramDiagnostics(
            program,
            snapshotRoot,
            requestedPaths,
            selected,
          )
      ).map((diagnostic) =>
        convertTypescriptDiagnostic(
          diagnostic,
          snapshotRoot,
          repositoryRoot,
          diagnostic.file && programRealPath(program, diagnostic.file.fileName),
        ),
      ),
    )
    .filter(
      (observation): observation is Observation =>
        observation !== undefined && !isInIgnoredDirectory(observation),
    );
}

interface TypesSideRequest {
  readonly context: CheckRunContext;
  readonly coverage: SnapshotProjectCoverage;
  readonly target: CheckTarget;
  readonly side: SnapshotSide;
  /** Limits analysis to these files; undefined checks the whole project. */
  readonly requestedPaths: ReadonlySet<string> | undefined;
  /** Collects every file whose diagnostics were read. */
  readonly selected: Set<string> | undefined;
}

export async function collectSide({
  context,
  coverage,
  target,
  side,
  requestedPaths,
  selected,
}: TypesSideRequest): Promise<TypescriptSnapshotObservations> {
  const { repositoryRoot, policyForFile, signal } = context;
  const inspection =
    side === "baseline" ? context.baselineInspection : context.targetInspection;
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
  const observations = withoutRepeats(
    programObservations(
      programs,
      resolve(canonicalRoot),
      resolve(repositoryRoot),
      { requestedPaths, selected },
    ),
  ).toSorted(compareObservations);
  return { observations: Object.freeze(observations), files };
}
