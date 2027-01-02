import { isInFolder } from "../../shared/repository-path.js";
import { checkDefinition, checksWhere } from "../catalog/check-definitions.js";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../project/types.js";
import type { CheckId } from "../catalog/check-ids.js";
import { mergePolicyPatch, overrideMatchesAny } from "./policy-overrides.js";
import { SettingsConflictError } from "./settings-conflict.js";
import type {
  ResolvedCheckPolicies,
  ResolvedCheckPolicyPatch,
  ResolvedConfig,
  ResolvedPolicyOverride,
} from "./resolved-config.js";

/** Reject inert managed configuration that project ESLint would otherwise ignore. */
function assertProjectOwnedPolicy(
  config: ResolvedConfig,
  lint: ResolvedCheckPolicies["lint"],
  patches: readonly ResolvedCheckPolicyPatch[],
  reactPatches: readonly ResolvedCheckPolicyPatch[],
): void {
  if (lint.engine !== "project") return;
  if (
    lint.severity === "off" ||
    patches.some((patch) => patch.severity === "off")
  ) {
    throw new SettingsConflictError(
      'Project ESLint checks a whole workspace, so lint cannot be off for it or for some of its files. Remove the setting that turns lint off there, or select engine "managed".',
    );
  }
  const origin = config.configurationOrigins;
  const explicit = (checkId: CheckId, predicate: (key: string) => boolean) =>
    Object.entries(origin[checkId]).some(
      ([key, value]) => value.kind !== "profile" && predicate(key),
    );
  if (
    explicit(
      "lint",
      (key) => key.startsWith("rules.") || key === "typeInformation",
    ) ||
    Object.keys(config.checks.lint.rules).length > 0 ||
    patches.some(
      (patch) =>
        patch.rules !== undefined || patch.typeInformation !== undefined,
    ) ||
    [
      ...checksWhere(
        (definition) => definition.replacedByProjectEslint === true,
      ),
    ].some((checkId) =>
      explicit(
        checkId,
        (key) =>
          key === "severity" ||
          key.startsWith("rules.") ||
          key.startsWith("settings."),
      ),
    ) ||
    reactPatches.some(
      (patch) =>
        patch.severity !== undefined ||
        patch.rules !== undefined ||
        patch.settings !== undefined,
    )
  ) {
    throw new SettingsConflictError(
      'Project ESLint replaces managed lint, React, and accessibility rules. Remove the rules, rule settings, and React or accessibility severities that reach that workspace, including those set for the whole repository, or select engine "managed".',
    );
  }
}

export function resolveWorkspaceLintPolicy(
  config: ResolvedConfig,
  workspace: WorkspaceInspection,
): ResolvedCheckPolicies["lint"] {
  let policy = config.checks.lint;
  for (const override of config.overrides) {
    if (override.checks.lint === undefined) continue;
    if (overrideMatchesAny(override, [workspace.manifestPath])) {
      policy = mergePolicyPatch<"lint">(policy, override.checks.lint);
    }
  }
  return policy;
}

/** A workspace that was deleted or renamed can leave its override behind. */
function matchesNoWorkspace(
  override: ResolvedPolicyOverride,
  inspection: RepositoryInspection,
): boolean {
  return !inspection.workspaces.some(({ manifestPath, sourceFiles }) =>
    overrideMatchesAny(override, [manifestPath, ...sourceFiles]),
  );
}

/** Conservative glob overlap: an unknown wildcard may reach any workspace below its literal prefix. */
function scopeMayReachWorkspace(
  patterns: readonly string[],
  workspace: WorkspaceInspection,
  inspection: RepositoryInspection,
): boolean {
  return patterns.some((pattern) => {
    const prefix = pattern.split(/[?*\[\]{}!()]/u)[0]!.replace(/\/$/u, "");
    const root = workspace.relativeRoot === "." ? "" : workspace.relativeRoot;
    const ownsPrefix = inspection.workspaces
      .filter(
        ({ relativeRoot }) =>
          relativeRoot !== "." && isInFolder(relativeRoot, prefix),
      )
      .sort(
        (left, right) => right.relativeRoot.length - left.relativeRoot.length,
      )[0];
    if (ownsPrefix !== undefined && !isInFolder(ownsPrefix.relativeRoot, root))
      return false;
    return (
      root === "" ||
      prefix === "" ||
      root === prefix ||
      root.startsWith(`${prefix}/`) ||
      isInFolder(root, prefix)
    );
  });
}

/** The folder a pattern selects in full, when it is written without wildcards. */
function literalFolder(pattern: string): string | undefined {
  if (!pattern.endsWith("/**")) return undefined;
  const folder = pattern.slice(0, -3);
  return /[?*\[\]{}!()]/u.test(folder) ? undefined : folder;
}

function patternCoversWorkspace(
  pattern: string,
  { relativeRoot }: WorkspaceInspection,
): boolean {
  if (pattern === "**" || pattern === "**/*") return true;
  const folder = literalFolder(pattern);
  return (
    folder !== undefined &&
    (relativeRoot === folder || relativeRoot.startsWith(`${folder}/`))
  );
}

function assertEngineOverridesSelectWorkspaces(
  config: ResolvedConfig,
  inspection: RepositoryInspection,
): void {
  const roots = new Set(
    inspection.workspaces.map(({ relativeRoot }) => relativeRoot),
  );
  const selectsWorkspace = (pattern: string) =>
    pattern === "**" ||
    (pattern.endsWith("/**") && roots.has(pattern.slice(0, -3)));
  for (const override of config.overrides) {
    const { checks, files, excludeFiles } = override;
    if (checks.lint?.engine === undefined) continue;
    if (
      (excludeFiles !== undefined || !files.every(selectsWorkspace)) &&
      !matchesNoWorkspace(override, inspection)
    )
      throw new SettingsConflictError(
        "ESLint engine overrides must select an entire inspected workspace using its literal path followed by /**.",
      );
  }
}

/** The settings patches that may apply somewhere in a workspace. */
function patchesReachingWorkspace(
  config: ResolvedConfig,
  workspace: WorkspaceInspection,
  inspection: RepositoryInspection,
) {
  return config.overrides
    .filter(
      ({ files, excludeFiles = [] }) =>
        scopeMayReachWorkspace(files, workspace, inspection) &&
        !excludeFiles.some((pattern) =>
          patternCoversWorkspace(pattern, workspace),
        ),
    )
    .map(({ checks }) => checks);
}

function assertNoManagedReactExclusions(
  config: ResolvedConfig,
  workspace: WorkspaceInspection,
  inspection: RepositoryInspection,
): void {
  const excludesManagedReact = config.exclusions.some(
    (exclusion) =>
      exclusion.checks.some(
        (id) => checkDefinition(id)?.replacedByProjectEslint,
      ) &&
      (exclusion.syntax === "gitignore" ||
        scopeMayReachWorkspace(exclusion.files, workspace, inspection)),
  );
  if (excludesManagedReact)
    throw new SettingsConflictError(
      "Project ESLint owns React and accessibility coverage; remove managed React/accessibility path exclusions from that workspace.",
    );
}

/** Run after workspace inspection; this validates ownership without executing project code. */
export function assertProjectEslintConfiguration(
  config: ResolvedConfig,
  inspection?: RepositoryInspection,
): void {
  if (inspection === undefined) {
    if (config.checks.lint.engine === "project")
      assertProjectOwnedPolicy(config, config.checks.lint, [], []);
    return;
  }
  assertEngineOverridesSelectWorkspaces(config, inspection);
  for (const workspace of inspection.workspaces) {
    const lint = resolveWorkspaceLintPolicy(config, workspace);
    if (lint.engine !== "project") continue;
    const patches = patchesReachingWorkspace(config, workspace, inspection);
    assertProjectOwnedPolicy(
      config,
      lint,
      patches.flatMap((checks) => checks.lint ?? []),
      patches.flatMap((checks) => [
        ...(checks.reactCorrectness ? [checks.reactCorrectness] : []),
        ...(checks.reactAccessibility ? [checks.reactAccessibility] : []),
      ]),
    );
    assertNoManagedReactExclusions(config, workspace, inspection);
  }
}
