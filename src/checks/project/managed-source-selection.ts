import type { CheckTarget } from "../../core/catalog/check-target.js";
import type {
  FilePolicyResolver,
  SnapshotSide,
} from "../../core/configuration/file-policy.js";
import type { CheckId } from "../../core/catalog/check-ids.js";
import type { ResolvedCheckPolicies } from "../../core/configuration/resolved-config.js";
import { MANAGED_SOURCE_PATH } from "../../core/project/source-paths.js";
import type { RepositoryInspection } from "../../core/project/types.js";
import { findWorkspace } from "../../core/project/workspace-owner.js";
import { compareCodeUnits } from "../../shared/compare.js";

interface ManagedSourceSelection<K extends CheckId> {
  readonly checkId: K;
  readonly inspection: RepositoryInspection;
  readonly target: CheckTarget;
  readonly side: SnapshotSide;
  readonly selectedPaths: ReadonlySet<string>;
  readonly policyForFile: FilePolicyResolver;
}

/**
 * Sources a file-local check analyzes on one side, in path order, with the
 * policy for each. A baseline file may have moved in from another workspace.
 */
export function selectManagedSources<K extends CheckId>(
  selection: ManagedSourceSelection<K>,
): ReadonlyMap<string, Readonly<ResolvedCheckPolicies[K]>> {
  const { checkId, inspection, side, selectedPaths } = selection;
  const workspace = findWorkspace(inspection, selection.target.relativeRoot);
  const candidates = new Set(workspace?.sourceFiles ?? []);
  if (side === "baseline") {
    for (const owner of inspection.workspaces) {
      for (const file of owner.sourceFiles) {
        if (selectedPaths.has(file)) candidates.add(file);
      }
    }
  }
  const selected: [string, Readonly<ResolvedCheckPolicies[K]>][] = [];
  for (const path of candidates) {
    if (!MANAGED_SOURCE_PATH.test(path)) continue;
    const policy = selection.policyForFile(checkId, path, side);
    if (
      policy.severity !== "off" &&
      (selectedPaths.has(path) || policy.when === "always")
    )
      selected.push([path, policy]);
  }
  return new Map(
    selected.sort(([left], [right]) => compareCodeUnits(left, right)),
  );
}
