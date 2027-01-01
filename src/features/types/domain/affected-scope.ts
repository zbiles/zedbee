import {
  leavesFolder,
  normalizeRepositoryPath,
} from "../../../shared/repository-path.js";
import { relative } from "node:path";
import * as ts from "typescript";
import { findWorkspace } from "../../../core/project/workspace-owner.js";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import { classifyCompilerChanges } from "../../../core/checks/compiler/change-inputs.js";
import { hasTypeScriptInputs } from "../../../core/checks/compiler/inputs.js";
import {
  programRealPath,
  programResolvedDependencies,
} from "../../../core/checks/compiler/host/compiler-host.js";
import { compilerNodeIdentity } from "../../../core/checks/compiler/host/compiler-host-state.js";
import type { SnapshotProjectCoverage } from "../../../core/checks/compiler/project-coverage.js";
import type { ScopeReason } from "../../../core/catalog/scope-reason.js";

function changesGlobalScope(source: ts.SourceFile): boolean {
  if (!ts.isExternalModule(source)) return true;
  const visit = (node: ts.Node): boolean => {
    if (
      ts.isModuleDeclaration(node) &&
      ((node.flags & ts.NodeFlags.GlobalAugmentation) !== 0 ||
        ts.isStringLiteral(node.name) ||
        node.modifiers?.some(
          (modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword,
        ))
    )
      return true;
    if (ts.isNamespaceExportDeclaration(node)) return true;
    return ts.forEachChild(node, visit) === true;
  };
  return visit(source);
}

type AffectedScope =
  | { kind: "affected"; paths: ReadonlySet<string> }
  | { kind: "broad"; reason: ScopeReason };

type SnapshotProject = Awaited<ReturnType<SnapshotProjectCoverage["load"]>>;

function broad(reason: ScopeReason): AffectedScope {
  return { kind: "broad", reason };
}

/** Changes that settle the scope before any program has to be loaded. */
async function scopeWithoutPrograms(
  context: CheckRunContext,
): Promise<AffectedScope | undefined> {
  if (context.policy.when === "always") return broad("policy");
  if (context.mergeComparison) return broad("merge");
  const classification = await classifyCompilerChanges(context);
  const inputsChanged =
    classification.requiresBroadComparison ||
    classification.localNpmInputs.size > 0 ||
    classification.unclassifiedPaths.size > 0;
  const sourcesChanged = classification.sourcePaths.size > 0;
  if (
    !classification.complete ||
    context.changeSet.isEmpty ||
    (!sourcesChanged && !inputsChanged)
  )
    return broad("unavailable");
  return inputsChanged || !sourcesChanged ? broad("inputs") : undefined;
}

function anySourceFile(
  projects: readonly SnapshotProject[],
  matches: (
    source: ts.SourceFile,
    canonicalRoot: string,
    program: ts.Program,
  ) => boolean,
): boolean {
  return projects.some(({ canonicalRoot, programs }) =>
    programs.some((program) =>
      program
        .getSourceFiles()
        .some((source) => matches(source, canonicalRoot, program)),
    ),
  );
}

function referencesFilesByPath(
  source: ts.SourceFile,
  canonicalRoot: string,
): boolean {
  const path = normalizeRepositoryPath(
    relative(canonicalRoot, source.fileName),
  );
  return !leavesFolder(path) && source.referencedFiles.length > 0;
}

/** Every file that imports each file, on either snapshot side. */
function reverseDependencies(
  projects: readonly SnapshotProject[],
): ReadonlyMap<string, ReadonlySet<string>> {
  const reverse = new Map<string, Set<string>>();
  for (const { programs } of projects)
    for (const program of programs)
      for (const [from, targets] of programResolvedDependencies(program)!)
        for (const to of targets) {
          const callers = reverse.get(to) ?? new Set<string>();
          callers.add(from);
          reverse.set(to, callers);
        }
  return reverse;
}

/** The changed files plus everything that reaches them through imports. */
function withDependents(
  changed: ReadonlySet<string>,
  reverse: ReadonlyMap<string, ReadonlySet<string>>,
): ReadonlySet<string> {
  const paths = new Set(changed);
  const queue = [...paths];
  for (let i = 0; i < queue.length; i++)
    for (const caller of reverse.get(queue[i]!) ?? []) {
      if (!paths.has(caller)) {
        paths.add(caller);
        queue.push(caller);
      }
    }
  return paths;
}

function affectedPaths(
  context: CheckRunContext,
  projects: readonly SnapshotProject[],
): AffectedScope {
  if (
    projects.some(({ programs }) =>
      programs.some(
        (program) => programResolvedDependencies(program) === undefined,
      ),
    )
  )
    return broad("unavailable");
  if (anySourceFile(projects, referencesFilesByPath)) return broad("global");
  const changed = new Set(
    [...context.changeSet.files.values()].flatMap(({ path, previousPath }) =>
      previousPath ? [path, previousPath] : [path],
    ),
  );
  const paths = withDependents(changed, reverseDependencies(projects));
  const globalEffect = anySourceFile(
    projects,
    (source, canonicalRoot, program) =>
      paths.has(
        compilerNodeIdentity(
          canonicalRoot,
          programRealPath(program, source.fileName),
        ),
      ) &&
      (changesGlobalScope(source) ||
        source.referencedFiles.length > 0 ||
        source.typeReferenceDirectives.length > 0),
  );
  return globalEffect ? broad("global") : { kind: "affected", paths };
}

export async function selectAffectedScope(
  context: CheckRunContext,
  coverage: SnapshotProjectCoverage,
): Promise<AffectedScope> {
  const decided = await scopeWithoutPrograms(context);
  if (decided !== undefined) return decided;
  const { relativeRoot } = context.target;
  const before = findWorkspace(context.baselineInspection, relativeRoot);
  const after = findWorkspace(context.targetInspection, relativeRoot);
  if (
    before === undefined ||
    after === undefined ||
    !hasTypeScriptInputs(before) ||
    !hasTypeScriptInputs(after)
  )
    return broad("unavailable");
  const baseline = await coverage.load(before, "baseline");
  const target = await coverage.load(after, "target");
  return affectedPaths(context, [baseline, target]);
}
