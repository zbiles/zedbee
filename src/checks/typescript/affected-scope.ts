import { relative, sep } from "node:path";
import * as ts from "typescript";
import { findWorkspace } from "../../project/workspace-owner.js";
import type { CheckRunContext } from "../contract/adapter.js";
import { classifyCompilerChanges } from "../compiler/change-inputs.js";
import { hasTypeScriptInputs } from "../compiler/inputs.js";
import {
  compilerNodeIdentity,
  programResolvedDependencies,
} from "./compiler-host.js";
import type { SnapshotProjectCoverage } from "./project-coverage.js";
import type { ScopeReason } from "../../catalog/scope-reason.js";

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

export async function selectAffectedScope(
  context: CheckRunContext,
  coverage: SnapshotProjectCoverage,
): Promise<
  | { kind: "affected"; paths: ReadonlySet<string> }
  | { kind: "broad"; reason: ScopeReason }
> {
  if (context.policy.when === "always")
    return { kind: "broad", reason: "policy" };
  if (context.mergeComparison) return { kind: "broad", reason: "merge" };
  const classification = await classifyCompilerChanges(context);
  if (
    !classification.complete ||
    context.changeSet.isEmpty ||
    (classification.sourcePaths.size === 0 &&
      !classification.requiresBroadComparison &&
      classification.localNpmInputs.size === 0 &&
      classification.unclassifiedPaths.size === 0)
  )
    return { kind: "broad", reason: "unavailable" };
  if (
    classification.sourcePaths.size === 0 ||
    classification.requiresBroadComparison ||
    classification.localNpmInputs.size > 0 ||
    classification.unclassifiedPaths.size > 0
  )
    return { kind: "broad", reason: "inputs" };
  const beforeWorkspace = findWorkspace(
    context.baselineInspection,
    context.target.relativeRoot,
  );
  const afterWorkspace = findWorkspace(
    context.targetInspection,
    context.target.relativeRoot,
  );
  if (
    beforeWorkspace === undefined ||
    afterWorkspace === undefined ||
    !hasTypeScriptInputs(beforeWorkspace) ||
    !hasTypeScriptInputs(afterWorkspace)
  )
    return { kind: "broad", reason: "unavailable" };
  const beforeProject = await coverage.load(beforeWorkspace, "baseline");
  const afterProject = await coverage.load(afterWorkspace, "target");
  const changed = new Set(
    [...context.changeSet.files.values()].flatMap(({ path, previousPath }) =>
      previousPath ? [path, previousPath] : [path],
    ),
  );
  const projects = [beforeProject, afterProject];
  const missingGraph = projects.some(({ programs }) =>
    programs.some(
      (program) => programResolvedDependencies(program) === undefined,
    ),
  );
  const unsafe = projects.some(({ canonicalRoot, programs }) =>
    programs.some((program) =>
      program.getSourceFiles().some((source) => {
        const path = relative(canonicalRoot, source.fileName)
          .split(sep)
          .join("/");
        return !path.startsWith("../") && source.referencedFiles.length > 0;
      }),
    ),
  );
  if (missingGraph) return { kind: "broad", reason: "unavailable" };
  if (unsafe) return { kind: "broad", reason: "global" };
  const paths = new Set(changed);
  const reverse = new Map<string, Set<string>>();
  for (const { programs } of projects)
    for (const program of programs) {
      for (const [from, targets] of programResolvedDependencies(program)!)
        for (const to of targets) {
          const callers = reverse.get(to) ?? new Set<string>();
          callers.add(from);
          reverse.set(to, callers);
        }
    }
  const queue = [...paths];
  for (let i = 0; i < queue.length; i++)
    for (const caller of reverse.get(queue[i]!) ?? []) {
      if (!paths.has(caller)) {
        paths.add(caller);
        queue.push(caller);
      }
    }
  const globalEffect = projects.some(({ canonicalRoot, programs }) =>
    programs.some((program) =>
      program.getSourceFiles().some((source) => {
        const identity = compilerNodeIdentity(canonicalRoot, source.fileName);
        return (
          paths.has(identity) &&
          (changesGlobalScope(source) ||
            source.referencedFiles.length > 0 ||
            source.typeReferenceDirectives.length > 0)
        );
      }),
    ),
  );
  return globalEffect
    ? { kind: "broad", reason: "global" }
    : { kind: "affected", paths };
}
