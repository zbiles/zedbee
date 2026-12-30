import { LIMITS } from "../../settings/limits.js";
import {
  acquireCompilerProof,
  compilerProofSlot,
  validCompilerProof,
  type ProofRecord,
  type Witness,
} from "./compiler-scope-witnesses.js";
export {
  releaseCompilerScopeProofs,
  validateCompilerScopeProofs,
} from "./compiler-scope-witnesses.js";
import { lstat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { InspectionContext } from "../contract/adapter.js";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../../project/types.js";
import { CapturedDependencies } from "../cache/captured-dependencies.js";
import { captureSnapshotRegistry } from "../../project/capture-snapshot-registry.js";
import { isContainedPath as within } from "../../shared/repository-path.js";
import { classifyCompilerChanges } from "../compiler/change-inputs.js";
import { loadCompilerScopeInputs } from "./compiler-scope-inputs.js";
import { proveProjectGraph } from "./compiler-scope-project.js";
import { createResolutionHosts } from "./compiler-scope-resolution.js";
import {
  isPackageSpecifier,
  ProofLimit,
  unknown,
  type ProofSession,
  type WorkspaceIndependenceProof,
} from "./compiler-scope-session.js";
import {
  createSnapshotScope,
  indexInventory,
  readWorkspaceInputs,
  separateLocksAreSelfContained,
  witnessAbsentNestedManifests,
  type SnapshotScope,
} from "./compiler-scope-snapshot.js";
export type { WorkspaceIndependenceProof } from "./compiler-scope-session.js";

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
async function captureWorkspaceSignature(
  inspection: RepositoryInspection,
  workspace: WorkspaceInspection,
  session: ProofSession,
): Promise<Map<string, string> | WorkspaceIndependenceProof> {
  const { signal } = session.context;
  signal?.throwIfAborted();
  if (inspection.workspaces.length > 32)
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
    await import("./aliases.js");
  for (const project of inputs.projects) {
    const failure = await proveProjectGraph(
      { scope, hosts, allowed, selectPathMapping },
      project,
    );
    if (failure !== undefined) return failure;
  }
  return scope.signature;
}

/** An installed merge can reuse ordinary observation-cache results. Only pay
 * for the extra merge proof if independent inputs could avoid a missing install. */
function mayNeedInstallation(
  repositoryRoot: string,
  workspace: WorkspaceInspection,
): boolean {
  const declarations = workspace.dependencyDeclarations;
  if (declarations.length === 0 || declarations.length > 128) return false;
  const dependencies = new CapturedDependencies({ repositoryRoot });
  return declarations.some(
    ({ name, section }) =>
      section !== "optionalDependencies" &&
      isPackageSpecifier(name) &&
      !dependencies.fileExists(
        resolve(
          repositoryRoot,
          workspace.relativeRoot,
          "node_modules",
          name,
          "package.json",
        ),
      ) &&
      !dependencies.fileExists(
        resolve(repositoryRoot, "node_modules", name, "package.json"),
      ) &&
      dependencies.failure() === undefined,
  );
}

/** Both sides hold the path as the same-mode regular file, never a link. */
async function sameRegularFileMode(
  context: InspectionContext,
  path: string,
): Promise<boolean> {
  const modes: number[] = [];
  for (const inspection of [
    context.baselineInspection,
    context.targetInspection,
  ]) {
    context.signal?.throwIfAborted();
    if (inspection.fileSymlinkTargets?.includes(path) !== false) return false;
    try {
      const registry = await captureSnapshotRegistry(inspection.snapshotRoot, [
        path,
      ]);
      if (
        registry.entries().some((entry) => entry.kind === "symlink") ||
        registry.exact(path)?.kind !== "file"
      )
        return false;
      const stat = await lstat(resolve(inspection.snapshotRoot, path));
      if (!stat.isFile()) return false;
      modes.push(stat.mode);
    } catch {
      context.signal?.throwIfAborted();
      return false;
    }
  }
  return modes[0] === modes[1];
}

async function ordinaryDataEdits(
  context: InspectionContext,
  paths: ReadonlySet<string>,
): Promise<boolean> {
  if (paths.size > 128) return false;
  const renamedFrom = new Set(
    [...context.changeSet.files.values()].map((change) => change.previousPath),
  );
  for (const path of paths) {
    if (
      context.changeSet.files.get(path)?.status !== "modified" ||
      renamedFrom.has(path)
    )
      return false;
    if (!(await sameRegularFileMode(context, path))) return false;
  }
  return true;
}

export async function proveCompilerWorkspaceIndependence(
  context: InspectionContext,
  workspace: WorkspaceInspection,
): Promise<WorkspaceIndependenceProof> {
  context.signal?.throwIfAborted();
  if (
    context.config.checks.lint.when === "always" ||
    context.config.checks.types.when === "always" ||
    context.config.checks.lint.engine === "project"
  )
    return unknown;
  const changes = await classifyCompilerChanges(context);
  const separateInstall = changes.separateNpmRoots.has(workspace.relativeRoot);
  const changedPaths = [...changes.sourcePaths, ...changes.localNpmInputs];
  // On each merge parent, only separately locked installations can omit
  // unchanged siblings. Unclassified paths still require a closed resolution
  // graph. A probe into a changed asset or its metadata leaves the check active.
  if (
    !changes.complete ||
    changes.requiresBroadComparison ||
    (context.mergeComparison && !separateInstall) ||
    (changes.unclassifiedPaths.size > 0 &&
      !context.mergeComparison &&
      (!separateInstall ||
        !(await ordinaryDataEdits(context, changes.unclassifiedPaths)))) ||
    changedPaths.length + changes.unclassifiedPaths.size === 0 ||
    (changes.localNpmInputs.size !== 0 && !separateInstall)
  )
    return unknown;
  const prefix =
    workspace.relativeRoot === "." ? "" : `${workspace.relativeRoot}/`;
  if (
    [...changedPaths, ...changes.unclassifiedPaths].some((path) =>
      path.startsWith(prefix),
    )
  )
    return { independent: false, reason: "changed-input" };
  if (
    context.mergeComparison &&
    !mayNeedInstallation(context.repositoryRoot, workspace)
  )
    return unknown;
  return acquireCompilerProof(context.signal, async () => {
    context.signal?.throwIfAborted();
    const slot = compilerProofSlot(context, workspace.relativeRoot);
    if (slot.previous !== undefined) {
      try {
        if (await validCompilerProof(slot.previous, context.signal))
          return { independent: true, reason: "disjoint-inputs" };
      } catch {
        context.signal?.throwIfAborted();
      }
      slot.invalidate(slot.previous);
    }
    try {
      const dependencyContext = { repositoryRoot: context.repositoryRoot };
      const dependencies = new CapturedDependencies(dependencyContext);
      const captured = <T>(operation: () => T): T => {
        if (dependencies.failure() !== undefined)
          throw Error("Incomplete proof capture");
        const value = operation();
        if (dependencies.failure() !== undefined)
          throw Error("Incomplete proof capture");
        return value;
      };
      const witnesses: Witness[] = [];
      const signatures: Map<string, string>[] = [];
      let edges = 0;
      const charge = (count = 1) => {
        edges += count;
        if (edges > LIMITS.compilerProof.edges) throw new ProofLimit();
      };
      const librarySeen = new Set<string>();
      const ts = await import("typescript");
      for (const inspection of [
        context.baselineInspection,
        context.targetInspection,
      ]) {
        const signature = await captureWorkspaceSignature(
          inspection,
          workspace,
          {
            context,
            changes,
            separateInstall,
            changedPaths,
            dependencies,
            captured,
            witnesses,
            charge,
            librarySeen,
            ts,
          },
        );
        if (!(signature instanceof Map)) return signature;
        signatures.push(signature);
      }
      if (
        signatures[0]!.size !== signatures[1]!.size ||
        [...signatures[0]!].some(
          ([path, digest]) => signatures[1]!.get(path) !== digest,
        )
      )
        return { independent: false, reason: "changed-input" };
      const manifest = dependencies.manifest();
      if (!manifest || !dependencies.validate(manifest)) return unknown;
      const changedInstallPrefixes = [...changes.localNpmInputs].map(
        (path) => `repository:${dirname(path)}/node_modules/`,
      );
      const changedSourceInstallPrefixes = [
        ...new Set(
          [...changes.sourcePaths].map(
            (path) => `repository:${path.split("/")[0]}/node_modules/`,
          ),
        ),
      ];
      if (
        separateInstall &&
        manifest.probes.some(
          (probe) =>
            (probe.kind === "entry" &&
              probe.entryType === "denied" &&
              probe.path.includes("node_modules/")) ||
            changedInstallPrefixes.some((prefix) =>
              probe.path.startsWith(prefix),
            ) ||
            (probe.kind === "file" &&
              [probe.path, probe.realPath].some((path) =>
                [
                  ...changedInstallPrefixes,
                  ...changedSourceInstallPrefixes,
                ].some((prefix) => path.startsWith(prefix)),
              )),
        )
      )
        return unknown;
      const record: ProofRecord = {
        key: slot.key,
        manifest,
        context: dependencyContext,
        witnesses,
      };
      if (!(await validCompilerProof(record, context.signal))) return unknown;
      if (!slot.retain(record)) return { independent: false, reason: "limit" };
      return { independent: true, reason: "disjoint-inputs" };
    } catch (error) {
      context.signal?.throwIfAborted();
      if (error instanceof ProofLimit)
        return { independent: false, reason: "limit" };
      return unknown;
    }
  });
}
