import { changedCompilerPaths } from "../../compiler/paths.js";
import { posix } from "node:path";
import { MANAGED_SOURCE_PATH } from "../../../core/project/source-paths.js";
import type { SnapshotRegistry } from "../../../core/project/snapshot-registry.js";
import { captureSnapshotRegistry } from "../../../core/project/capture-snapshot-registry.js";
import type { InspectionContext } from "../../contract/adapter.js";
import type { CheckTarget } from "../../../core/catalog/check-target.js";
import type { ResolvedCheckPolicy } from "../../../core/configuration/resolved-config.js";
import { isChangedSourceLintScope } from "../scope.js";
import { SUPPORTED_ESLINT_CONFIG_FILE_NAMES } from "./config-files.js";
import { ConfigImportWalk } from "./config-imports.js";

/** The nearest supported config, from the project up to the snapshot root. */
function nearestConfig(
  registry: SnapshotRegistry,
  projectRoot: string,
): string | undefined {
  let directory = projectRoot;
  for (;;) {
    const config = SUPPORTED_ESLINT_CONFIG_FILE_NAMES.map((name) =>
      directory === "." ? name : `${directory}/${name}`,
    ).find((path) => registry.exact(path) !== undefined);
    if (config !== undefined || directory === ".") return config;
    directory = posix.dirname(directory);
  }
}

/** Follow statically named local config imports in each captured snapshot. */
export async function projectLintScopeIsNarrow(
  context: InspectionContext & {
    readonly target: CheckTarget;
    readonly policy: Readonly<ResolvedCheckPolicy>;
  },
): Promise<boolean> {
  if (!(await isChangedSourceLintScope(context))) return false;
  const changed = changedCompilerPaths(context.changeSet);
  if ([...changed].some((path) => !MANAGED_SOURCE_PATH.test(path)))
    return false;
  for (const inspection of [
    context.baselineInspection,
    context.targetInspection,
  ]) {
    context.signal?.throwIfAborted();
    const registry = await captureSnapshotRegistry(inspection.snapshotRoot);
    const config = nearestConfig(registry, context.target.relativeRoot);
    if (config === undefined) return false;
    const walk = new ConfigImportWalk({
      context,
      inspection,
      registry,
      changed,
      config,
    });
    if (!(await walk.isUnchanged())) return false;
  }
  return true;
}
