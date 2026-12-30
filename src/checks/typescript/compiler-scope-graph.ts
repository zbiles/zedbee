import { dirname } from "node:path";
import type { WorkspaceInspection } from "../../core/project/types.js";
import { LIMITS } from "../../shared/settings/limits.js";
import { CapturedDependencies } from "../cache/captured-dependencies.js";
import type { DependencyInputManifest } from "../cache/dependency-inputs.js";
import type { InspectionContext } from "../contract/adapter.js";
import {
  independenceCandidate,
  type ProofCandidate,
} from "./compiler-scope-eligibility.js";
import {
  ProofLimit,
  unknown,
  type CompilerChangeInputs,
  type ProofSession,
  type WorkspaceIndependenceProof,
} from "./compiler-scope-session.js";
import { captureWorkspaceSignature } from "./compiler-scope-signature.js";
import {
  acquireCompilerProof,
  compilerProofSlot,
  validCompilerProof,
  type ProofRecord,
} from "./compiler-scope-witnesses.js";

const independent: WorkspaceIndependenceProof = {
  independent: true,
  reason: "disjoint-inputs",
};

async function createProofSession(
  context: InspectionContext,
  candidate: ProofCandidate,
  dependencies: CapturedDependencies,
): Promise<ProofSession> {
  let edges = 0;
  return {
    context,
    ...candidate,
    dependencies,
    captured: (operation) => {
      if (dependencies.failure() !== undefined)
        throw Error("Incomplete proof capture");
      const value = operation();
      if (dependencies.failure() !== undefined)
        throw Error("Incomplete proof capture");
      return value;
    },
    witnesses: [],
    charge: (count = 1) => {
      edges += count;
      if (edges > LIMITS.compilerProof.edges) throw new ProofLimit();
    },
    librarySeen: new Set<string>(),
    ts: await import("typescript"),
  };
}

/** Undefined when both snapshot sides give the workspace the same inputs. */
async function compareSignatures(
  session: ProofSession,
  workspace: WorkspaceInspection,
): Promise<WorkspaceIndependenceProof | undefined> {
  const { baselineInspection, targetInspection } = session.context;
  const baseline = await captureWorkspaceSignature(
    baselineInspection,
    workspace,
    session,
  );
  if (!(baseline instanceof Map)) return baseline;
  const target = await captureWorkspaceSignature(
    targetInspection,
    workspace,
    session,
  );
  if (!(target instanceof Map)) return target;
  return baseline.size !== target.size ||
    [...baseline].some(([path, digest]) => target.get(path) !== digest)
    ? { independent: false, reason: "changed-input" }
    : undefined;
}

/** Whether resolution touched an installation that the changes could alter. */
function probesChangedInstallation(
  manifest: DependencyInputManifest,
  changes: CompilerChangeInputs,
): boolean {
  const installPrefixes = [...changes.localNpmInputs].map(
    (path) => `repository:${dirname(path)}/node_modules/`,
  );
  const allPrefixes = [
    ...installPrefixes,
    ...new Set(
      [...changes.sourcePaths].map(
        (path) => `repository:${path.split("/")[0]}/node_modules/`,
      ),
    ),
  ];
  return manifest.probes.some(
    (probe) =>
      (probe.kind === "entry" &&
        probe.entryType === "denied" &&
        probe.path.includes("node_modules/")) ||
      installPrefixes.some((prefix) => probe.path.startsWith(prefix)) ||
      (probe.kind === "file" &&
        [probe.path, probe.realPath].some((path) =>
          allPrefixes.some((prefix) => path.startsWith(prefix)),
        )),
  );
}

async function proveDisjointInputs(
  context: InspectionContext,
  workspace: WorkspaceInspection,
  candidate: ProofCandidate,
  slot: ReturnType<typeof compilerProofSlot>,
): Promise<WorkspaceIndependenceProof> {
  const dependencyContext = { repositoryRoot: context.repositoryRoot };
  const dependencies = new CapturedDependencies(dependencyContext);
  const session = await createProofSession(context, candidate, dependencies);
  const difference = await compareSignatures(session, workspace);
  if (difference !== undefined) return difference;
  const manifest = dependencies.manifest();
  if (!manifest || !dependencies.validate(manifest)) return unknown;
  if (
    candidate.separateInstall &&
    probesChangedInstallation(manifest, candidate.changes)
  )
    return unknown;
  const record: ProofRecord = {
    key: slot.key,
    manifest,
    context: dependencyContext,
    witnesses: session.witnesses,
  };
  if (!(await validCompilerProof(record, context.signal))) return unknown;
  if (!slot.retain(record)) return { independent: false, reason: "limit" };
  return independent;
}

export async function proveCompilerWorkspaceIndependence(
  context: InspectionContext,
  workspace: WorkspaceInspection,
): Promise<WorkspaceIndependenceProof> {
  context.signal?.throwIfAborted();
  const candidate = await independenceCandidate(context, workspace);
  if ("independent" in candidate) return candidate;
  return acquireCompilerProof(context.signal, async () => {
    context.signal?.throwIfAborted();
    const slot = compilerProofSlot(context, workspace.relativeRoot);
    if (slot.previous !== undefined) {
      try {
        if (await validCompilerProof(slot.previous, context.signal))
          return independent;
      } catch {
        context.signal?.throwIfAborted();
      }
      slot.invalidate(slot.previous);
    }
    try {
      return await proveDisjointInputs(context, workspace, candidate, slot);
    } catch (error) {
      context.signal?.throwIfAborted();
      if (error instanceof ProofLimit)
        return { independent: false, reason: "limit" };
      return unknown;
    }
  });
}
