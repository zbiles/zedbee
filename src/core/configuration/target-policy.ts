import type { CheckTarget } from "../catalog/check-target.js";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../project/types.js";
import { workspaceContainsFile } from "../project/workspace-owner.js";
import type { CheckId } from "../catalog/check-ids.js";
import type {
  ResolvedCheckPolicy,
  ResolvedConfig,
  ResolvedCheckPolicyPatch,
} from "./resolved-config.js";
import { mergePolicyPatch, overrideMatchesAny } from "./policy-overrides.js";
import { assertProjectEslintConfiguration } from "./project-eslint.js";
import { SettingsConflictError } from "./settings-conflict.js";
import { checkDefinition } from "../catalog/check-definitions.js";

function policyCandidates(
  target: CheckTarget,
  inspection: RepositoryInspection,
): readonly string[] {
  if (target.kind === "repository" && target.relativeRoot !== ".") {
    throw new Error(
      "Repository targets must use the inspected repository root",
    );
  }
  if (target.kind === "repository") {
    return inspection.workspaces.length === 0
      ? ["."]
      : inspection.workspaces.flatMap(workspaceCandidates);
  }
  const workspace = inspection.workspaces.find(
    ({ relativeRoot }) => relativeRoot === target.relativeRoot,
  );
  if (workspace === undefined) {
    throw new Error(`Target ${target.id} is not an inspected workspace`);
  }
  return workspaceCandidates(workspace);
}

function workspaceCandidates(
  workspace: WorkspaceInspection,
): readonly string[] {
  const paths = [
    workspace.relativeRoot,
    workspace.manifestPath,
    ...workspace.sourceFiles,
    ...workspace.tsconfigPaths,
  ];
  return workspace.canonicalRelativeRoot === undefined
    ? paths
    : [
        ...paths,
        ...paths
          .filter((path) => workspaceContainsFile(workspace.relativeRoot, path))
          .map(
            (path) =>
              workspace.canonicalRelativeRoot +
              path.slice(workspace.relativeRoot.length),
          ),
      ];
}

const policyCandidateCache = new WeakMap<
  RepositoryInspection,
  Map<string, readonly string[]>
>();

function cachedPolicyCandidates(
  target: CheckTarget,
  inspection: RepositoryInspection,
): readonly string[] {
  let byTarget = policyCandidateCache.get(inspection);
  if (byTarget === undefined) {
    byTarget = new Map();
    policyCandidateCache.set(inspection, byTarget);
  }
  const key = `${target.kind}\0${target.relativeRoot}`;
  const cached = byTarget.get(key);
  if (cached !== undefined) return cached;
  const candidates = policyCandidates(target, inspection);
  byTarget.set(key, candidates);
  return candidates;
}

/**
 * Validates the effective formatting engine/settings combination after ordered
 * per-file override merging. Root-level and same-object conflicts are rejected
 * at parse time; this closes ordered override combinations in which one
 * matching override selects the project engine and a later one reintroduces
 * managed settings (or vice versa).
 */
export function assertEffectiveFormattingPolicy(
  config: ResolvedConfig,
  patches: readonly ResolvedCheckPolicyPatch[],
): void {
  const root = config.checks.formatting;
  let engine = root.engine;
  let explicitSettings = Object.entries(
    config.configurationOrigins.formatting,
  ).some(
    ([key, origin]) => key.startsWith("settings.") && origin.kind !== "profile",
  );
  for (const patch of patches) {
    if (patch.settings !== undefined) explicitSettings = true;
    if (patch.engine !== undefined) engine = patch.engine;
  }
  if (engine === "project" && explicitSettings) {
    throw new SettingsConflictError(
      'The effective formatting policy selects engine "project" while managed formatting settings still apply. Remove the managed settings from the repository policy or matching overrides.',
    );
  }
}

const validatedProjectEslintConfigurations = new WeakMap<
  ResolvedConfig,
  WeakSet<RepositoryInspection>
>();

function assertProjectEslintConfigurationOnce(
  config: ResolvedConfig,
  inspection: RepositoryInspection,
): void {
  const validated = validatedProjectEslintConfigurations.get(config);
  if (validated?.has(inspection) === true) return;
  assertProjectEslintConfiguration(config, inspection);
  if (validated === undefined) {
    validatedProjectEslintConfigurations.set(config, new WeakSet([inspection]));
  } else {
    validated.add(inspection);
  }
}

/** Whether a project's own ESLint can take over what this check does. */
function dependsOnProjectEslint(checkId: CheckId): boolean {
  const definition = checkDefinition(checkId);
  return (
    definition?.projectEngine === "eslint" ||
    definition?.replacedByProjectEslint === true
  );
}

export function resolveTargetPolicy(
  config: ResolvedConfig,
  checkId: CheckId,
  target: CheckTarget,
  inspection: RepositoryInspection,
): ResolvedCheckPolicy {
  if (dependsOnProjectEslint(checkId))
    assertProjectEslintConfigurationOnce(config, inspection);
  let policy: ResolvedCheckPolicy = { ...config.checks[checkId] };
  const candidates = cachedPolicyCandidates(target, inspection);

  const matched: ResolvedCheckPolicyPatch[] = [];
  for (const override of config.overrides) {
    const patch = override.checks[checkId];
    if (patch === undefined) continue;
    if (patch.onUnavailable !== undefined) {
      throw new TypeError(
        "Vulnerability availability policy cannot be overridden by file scope",
      );
    }
    if (overrideMatchesAny(override, candidates)) matched.push(patch);
  }
  for (const patch of matched) {
    if (checkId === "formatting") {
      // A repository target can contain disjoint engine/settings scopes.
      // Preserve root behavior here; validate and merge behavior per file.
      const { engine: _engine, settings: _settings, ...targetPatch } = patch;
      policy = mergePolicyPatch(policy, targetPatch);
    } else {
      policy = mergePolicyPatch(policy, patch);
    }
  }

  return policy;
}
