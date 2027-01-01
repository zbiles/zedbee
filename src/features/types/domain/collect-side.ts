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
import {
  findWorkspace,
  owningWorkspace,
} from "../../../core/project/workspace-owner.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import { hasTypeScriptInputs } from "../../../core/checks/compiler/inputs.js";
import { TYPESCRIPT_SOURCE } from "../../../core/checks/compiler/paths.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import { programRealPath } from "../../../core/checks/compiler/host/compiler-host.js";
import { convertTypescriptDiagnostic } from "./convert-diagnostic.js";
import type { SnapshotProjectCoverage } from "../../../core/checks/compiler/project-coverage.js";

type OwnsPath = (path: string) => boolean;

/** Diagnostics for the repository files that `owns` accepts. */
export function scopedProgramDiagnostics(
  program: ts.Program,
  root: string,
  owns: OwnsPath,
  selected?: Set<string>,
): readonly ts.Diagnostic[] {
  const diagnostics: ts.Diagnostic[] = [
    ...program.getConfigFileParsingDiagnostics(),
    ...program.getOptionsDiagnostics(),
    ...program.getGlobalDiagnostics(),
  ];
  for (const source of program.getSourceFiles()) {
    const path = pathBelowRoot(root, programRealPath(program, source.fileName));
    if (path === undefined || !owns(path) || hasIgnoredDirectorySegment(path))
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

/** All that `tsc` reports, except in source files that `owns` rejects. */
function ownedPreEmitDiagnostics(
  program: ts.Program,
  root: string,
  owns: OwnsPath,
): readonly ts.Diagnostic[] {
  return ts.getPreEmitDiagnostics(program).filter(({ file }) => {
    if (file === undefined || !program.getSourceFile(file.fileName))
      return true;
    const path = pathBelowRoot(root, programRealPath(program, file.fileName));
    return path === undefined || owns(path);
  });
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

interface ObservationScope {
  /** Whether problems in this repository file belong to the result. */
  readonly owns?: (path: string, program: ts.Program) => boolean;
  readonly requestedPaths?: ReadonlySet<string> | undefined;
  readonly selected?: Set<string> | undefined;
}

export function programObservations(
  programs: readonly ts.Program[],
  snapshotRoot: string,
  repositoryRoot: string,
  { owns = () => true, requestedPaths, selected }: ObservationScope = {},
): Observation[] {
  return programs
    .flatMap((program) =>
      (requestedPaths === undefined && checksInstalledTypes(program)
        ? ownedPreEmitDiagnostics(program, snapshotRoot, (path) =>
            owns(path, program),
          )
        : scopedProgramDiagnostics(
            program,
            snapshotRoot,
            (path) =>
              owns(path, program) && requestedPaths?.has(path) !== false,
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
        "No TypeScript project includes the changed files below, so their types could not be checked.",
      remediation:
        'Add them to "files" or "include" in the right tsconfig.json. If they belong to no project on purpose, turn off the types check for them.',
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
      {
        // A program also holds the source it imports from other workspaces.
        // Their own run reports that, with their own TypeScript settings.
        owns: (path, program) =>
          owningWorkspace(inspection.workspaces, path)?.relativeRoot ===
            target.relativeRoot && projectSet.decides(program, path),
        requestedPaths,
        selected,
      },
    ),
  ).toSorted(compareObservations);
  return { observations: Object.freeze(observations), files };
}
