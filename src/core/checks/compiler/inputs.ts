import { LIMITS } from "../../../shared/settings/limits.js";
import { SOURCE_PATH } from "../../project/source-paths.js";
import { memoizeCompilerDecision } from "./decision-cache.js";
import {
  TYPESCRIPT_SOURCE,
  COMPILER_DEPENDENCY,
  COMPILER_CONFIGURATION,
  isOrdinaryCompilerPath,
  ordinaryOpenApiEdits,
  changedCompilerPaths,
} from "./paths.js";
import { compilerPolicyInputPaths } from "./change-inputs.js";
import { recordChangeCategory } from "../../performance/scan-performance.js";
import { proveCompilerWorkspaceIndependence } from "./scope/graph.js";
import { posix } from "node:path";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../../project/types.js";
import type { InspectionContext } from "../contract/adapter.js";
import { compilerConfigurationInputsForInspection } from "./config/configuration-paths.js";

const DATA = /\.jsonc?$/iu;

export function hasTypeScriptInputs(workspace: WorkspaceInspection): boolean {
  return workspace.sourceFiles.some((path) => TYPESCRIPT_SOURCE.test(path));
}

type CompilerInputRelevance = Readonly<{
  relevant: boolean;
  reason:
    | "source"
    | "configuration"
    | "dependency"
    | "data"
    | "unknown"
    | "unrelated"
    | "independent";
}>;

type ScopedDecisions = WeakMap<
  Promise<CompilerInputRelevance>,
  WeakMap<WorkspaceInspection, Promise<CompilerInputRelevance>>
>;

const scopedDecisions: ScopedDecisions = new WeakMap();
const scopedMergeDecisions: ScopedDecisions = new WeakMap();
const scopedBaseDecisions: ScopedDecisions = new WeakMap();

async function workspaceInputRelevance(
  inspection: RepositoryInspection,
  workspace: WorkspaceInspection,
  paths: ReadonlySet<string>,
  signal: InspectionContext["signal"],
): Promise<CompilerInputRelevance | undefined> {
  if (workspace.sourceFiles.some((path) => paths.has(path)))
    return { relevant: true, reason: "source" };
  if (paths.has(workspace.manifestPath))
    return { relevant: true, reason: "dependency" };
  const inputs = await compilerConfigurationInputsForInspection(
    inspection,
    workspace,
    signal,
  );
  if ([...inputs.paths].some((path) => paths.has(path)))
    return { relevant: true, reason: "configuration" };
  return inputs.complete ? undefined : { relevant: true, reason: "unknown" };
}

async function workspaceRelevance(
  context: InspectionContext,
  paths: ReadonlySet<string>,
): Promise<CompilerInputRelevance | undefined> {
  for (const inspection of new Set([
    context.baselineInspection,
    context.targetInspection,
  ])) {
    context.signal?.throwIfAborted();
    if (
      inspection.workspaces.length > LIMITS.compilerProof.classifiedWorkspaces
    )
      return { relevant: true, reason: "unknown" };
    if (inspection.lockfiles.some((path) => paths.has(path)))
      return { relevant: true, reason: "dependency" };
    for (const workspace of inspection.workspaces) {
      const relevance = await workspaceInputRelevance(
        inspection,
        workspace,
        paths,
        context.signal,
      );
      if (relevance !== undefined) return relevance;
    }
  }
  return undefined;
}

function pathRelevance(
  path: string,
  ordinaryDocs: ReadonlySet<string>,
): CompilerInputRelevance | undefined {
  const name = posix.basename(path);
  if (SOURCE_PATH.test(path)) return { relevant: true, reason: "source" };
  if (COMPILER_DEPENDENCY.test(name))
    return { relevant: true, reason: "dependency" };
  if (COMPILER_CONFIGURATION.test(name))
    return { relevant: true, reason: "configuration" };
  if (DATA.test(path)) return { relevant: true, reason: "data" };
  if (!isOrdinaryCompilerPath(path) && !ordinaryDocs.has(path))
    return { relevant: true, reason: "unknown" };
  return undefined;
}

/** Metadata only. Known source/configuration membership takes precedence over
 * ordinary extensions. A possible input selects every compiler consumer: sibling
 * imports and configuration effects need no incomplete reverse import graph. */
async function resolveRelevance(
  context: InspectionContext,
): Promise<CompilerInputRelevance> {
  const paths = changedCompilerPaths(context.changeSet);
  if (paths.size === 0) return { relevant: false, reason: "unrelated" };
  if ([...compilerPolicyInputPaths(context)].some((path) => paths.has(path)))
    return { relevant: true, reason: "configuration" };
  const workspace = await workspaceRelevance(context, paths);
  if (workspace !== undefined) return workspace;
  const ordinaryDocs = await ordinaryOpenApiEdits(context);
  for (const path of paths) {
    const relevance = pathRelevance(path, ordinaryDocs);
    if (relevance !== undefined) return relevance;
  }
  return { relevant: false, reason: "unrelated" };
}

const memoizedRelevance = memoizeCompilerDecision(resolveRelevance);

export function compilerInputRelevance(
  context: InspectionContext,
  workspace: WorkspaceInspection,
): Promise<CompilerInputRelevance> {
  if (context.signal?.aborted) return Promise.reject(context.signal.reason);
  const decision = memoizedRelevance(context);
  void decision
    .then((value) => {
      recordChangeCategory(value.reason);
    })
    .catch(() => {});
  const decisions = context.mergeComparison
    ? scopedMergeDecisions
    : context.baseComparison
      ? scopedBaseDecisions
      : scopedDecisions;
  let scoped = decisions.get(decision);
  if (scoped === undefined) {
    scoped = new WeakMap();
    decisions.set(decision, scoped);
  }
  const previous = scoped.get(workspace);
  if (
    previous !== undefined &&
    !context.mergeComparison &&
    !context.baseComparison &&
    [...changedCompilerPaths(context.changeSet)].every(
      (path) =>
        isOrdinaryCompilerPath(path) &&
        !SOURCE_PATH.test(path) &&
        !COMPILER_DEPENDENCY.test(posix.basename(path)) &&
        !COMPILER_CONFIGURATION.test(posix.basename(path)),
    )
  )
    return previous;
  if (previous !== undefined)
    return previous.then(async (result) => {
      if (result.reason === "independent") {
        if (
          !(await proveCompilerWorkspaceIndependence(context, workspace))
            .independent
        )
          return await decision!;
      }
      return result;
    });
  const narrowed = decision.then(
    async (result): Promise<CompilerInputRelevance> => {
      if (!result.relevant || result.reason === "configuration") return result;
      if (
        !(await proveCompilerWorkspaceIndependence(context, workspace))
          .independent
      )
        return result;
      return { relevant: false, reason: "independent" };
    },
  );
  scoped.set(workspace, narrowed);
  void narrowed.catch(() => scoped!.delete(workspace));
  return narrowed;
}
