import { LIMITS } from "../../../../shared/settings/limits.js";
import { resolve, dirname } from "node:path";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../../../project/types.js";
import { isContainedPath as within } from "../../../../shared/repository-path.js";
import { loadCompilerScopeInputs } from "./inputs.js";
import { proveProjectGraph } from "./project.js";
import { createResolutionHosts } from "./resolution.js";
import {
  type ProofSession,
  type WorkspaceIndependenceProof,
  unknown,
} from "./session.js";
import {
  type SnapshotScope,
  createSnapshotScope,
  readWorkspaceInputs,
  separateLocksAreSelfContained,
  witnessAbsentNestedManifests,
  indexInventory,
} from "./snapshot.js";

/** Separately locked projects can prove their captured graph disjoint
 * even if a package is absent. Shared installation layouts still
 * require positive witnesses for all declared packages. */
function declaredPackagesInstalled(scope: SnapshotScope): boolean {
  const { inspection, side } = scope;
  const { context, captured, charge, dependencies, separateInstall } =
    scope.session;
  for (const w of separateInstall
    ? []
    : inspection.workspaces.filter(
        (w) =>
          w.relativeRoot === "." ||
          w.relativeRoot === side.relativeRoot ||
          side.relativeRoot.startsWith(`${w.relativeRoot}/`),
      ))
    for (const declaration of w.dependencyDeclarations) {
      let directory = resolve(context.repositoryRoot, side.relativeRoot),
        found = false;
      while (within(context.repositoryRoot, directory)) {
        charge();
        if (
          captured(() =>
            dependencies.fileExists(
              resolve(
                directory,
                "node_modules",
                declaration.name,
                "package.json",
              ),
            ),
          )
        ) {
          found = true;
          break;
        }
        if (directory === resolve(context.repositoryRoot)) break;
        directory = dirname(directory);
      }
      if (!found) return false;
    }
  return true;
}

/** Digests every input that can affect the workspace on one snapshot side, or
 * explains why its compiler graph cannot be proven closed. */
export async function captureWorkspaceSignature(
  inspection: RepositoryInspection,
  workspace: WorkspaceInspection,
  session: ProofSession,
): Promise<Map<string, string> | WorkspaceIndependenceProof> {
  const { signal } = session.context;
  signal?.throwIfAborted();
  if (inspection.workspaces.length > LIMITS.compilerProof.workspaces)
    return { independent: false, reason: "limit" };
  const side = inspection.workspaces.find(
    (w) => w.relativeRoot === workspace.relativeRoot,
  );
  if (side === undefined) return unknown;
  const inputs = await loadCompilerScopeInputs(inspection, side, signal);
  if (!inputs.complete)
    return {
      independent: false,
      reason: inputs.reason === "limit" ? "limit" : "unknown",
    };
  const scope = createSnapshotScope(session, inspection, side);
  await readWorkspaceInputs(scope, inputs.inputPaths);
  if (session.separateInstall && !(await separateLocksAreSelfContained(scope)))
    return unknown;
  if (!(await witnessAbsentNestedManifests(scope))) return unknown;
  indexInventory(scope);
  const hosts = createResolutionHosts(scope);
  if (!declaredPackagesInstalled(scope)) return unknown;
  const allowed = new Set(
    side.sourceFiles.map((p) => resolve(inspection.snapshotRoot, p)),
  );
  const { selectedTypeScriptPathMapping: selectPathMapping } =
    await import("../aliases.js");
  for (const project of inputs.projects) {
    const failure = await proveProjectGraph(
      { scope, hosts, allowed, selectPathMapping },
      project,
    );
    if (failure !== undefined) return failure;
  }
  return scope.signature;
}
