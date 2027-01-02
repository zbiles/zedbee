import { posix } from "node:path";
import { defined } from "../../../shared/defined.js";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../../../core/project/types.js";
import { owningWorkspace } from "../../../core/project/workspace-owner.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import type { PreparedSnapshotAliases } from "../../../core/checks/compiler/prepare-aliases.js";
import { leadsToInstalledPackage } from "../../../core/checks/compiler/path-mapping.js";
import { isToolConfig } from "../../../core/checks/project/source-roles.js";
import type { ProgramInput } from "./graph.js";
import type { DependencyDeclarations } from "./declaration-rules.js";

export function workspacePackageNames(
  inspection: RepositoryInspection,
): readonly string[] {
  return inspection.workspaces.flatMap(({ name }) =>
    name === undefined ? [] : [name],
  );
}

/** What a workspace may import: its manifest, aliases and sibling packages. */
export function workspaceDeclarations(inputs: {
  readonly inspection: RepositoryInspection;
  readonly workspace: WorkspaceInspection;
  readonly aliases: PreparedSnapshotAliases;
  readonly programInput: ProgramInput | undefined;
  /** Packages that also count as local, such as ones the change removed. */
  readonly formerPackages: readonly string[];
}): DependencyDeclarations {
  const { inspection, workspace, aliases, programInput } = inputs;
  const root = workspace.relativeRoot;
  const aliasConfigPath = aliases.workspaces.get(root)?.configPath;
  const isLocal = (path: string): boolean =>
    owningWorkspace(inspection.workspaces, path)?.relativeRoot === root;
  const paths = programInput?.options.paths ?? {};
  return {
    ownName: workspace.name,
    toolConfigs: new Set(
      workspace.sourceFiles.filter((path) =>
        isToolConfig(posix.relative(root, path)),
      ),
    ),
    production: new Set(workspace.productionDependencies ?? []),
    development: new Set(workspace.developmentDependencies ?? []),
    // A lone "*" matches every import, so it says nothing about any of them.
    aliases: Object.keys(paths)
      .filter((alias) => alias !== "*")
      .sort(compareCodeUnits),
    ...defined({ aliasConfigPath }),
    isInstalledAlias: (specifier) => leadsToInstalledPackage(paths, specifier),
    localAliasSpecifiers: new Set(
      Object.entries(aliases.paths.get(root) ?? {})
        .filter(([, targets]) => targets.some(isLocal))
        .map(([specifier]) => specifier),
    ),
    workspacePackages: new Set([
      ...inputs.formerPackages,
      ...workspacePackageNames(inspection),
    ]),
  };
}
