import { resolveWorkspaceLintPolicy } from "../../../../core/configuration/project-eslint.js";
import type { ResolvedConfig } from "../../../../core/configuration/resolved-config.js";
import type { WorkspaceInspection } from "../../../../core/project/types.js";
import { access } from "node:fs/promises";
import { resolve, join, dirname, relative } from "node:path";
import { joinSnapshotReaders } from "../../../../core/git/snapshot/work.js";
import {
  isContainedPath,
  normalizeRepositoryRelativePath,
} from "../../../../shared/repository-path.js";
import { ESLINT_CONFIG_FILE_NAMES } from "../../../../core/checks/applicability/eslint-config-files.js";
import { readBoundedJsonObject } from "./installation.js";
import { loadEarlierConfig } from "../../../../core/configuration/load-config.js";
import { resolveConfig } from "../../../../core/configuration/profiles.js";
import { CONFIG_FILENAME } from "../../../../core/configuration/selection-path.js";
import type { CheckRunContext } from "../../../../core/checks/contract/adapter.js";

function declaresEslintConfig(manifest: Record<string, unknown>): boolean {
  return Object.hasOwn(manifest, "eslintConfig");
}

/** Looks from the project up to the snapshot root for any ESLint configuration. */
async function hasConfiguration(
  root: string,
  project: string,
): Promise<boolean> {
  let directory = resolve(root, project);
  for (;;) {
    const present = await joinSnapshotReaders(
      ESLINT_CONFIG_FILE_NAMES.map((name) =>
        access(join(directory, name)).then(
          () => true,
          () => false,
        ),
      ),
    );
    if (present.includes(true)) return true;
    const manifest = await readBoundedJsonObject(
      join(directory, "package.json"),
    ).catch(() => undefined);
    if (manifest !== undefined && declaresEslintConfig(manifest)) return true;
    const parent = dirname(directory);
    if (!isContainedPath(root, parent)) return false;
    directory = parent;
  }
}

export async function loadBaselineConfig(
  context: CheckRunContext,
): Promise<ResolvedConfig> {
  const relativeConfig = normalizeRepositoryRelativePath(
    relative(
      resolve(context.repositoryRoot),
      resolve(
        context.config.configPath ??
          join(context.repositoryRoot, CONFIG_FILENAME),
      ),
    ),
  );
  const baselineConfigPath = join(
    context.snapshots.baselineDir,
    relativeConfig,
  );
  return access(baselineConfigPath).then(
    () => loadEarlierConfig(baselineConfigPath),
    () => resolveConfig(undefined),
  );
}

/** Whether a baseline workspace also selected project ESLint and had configuration. */
export async function baselineUsesProjectEslint(
  context: CheckRunContext,
  baselineConfig: ResolvedConfig,
  workspace: WorkspaceInspection,
): Promise<boolean> {
  const policy = resolveWorkspaceLintPolicy(baselineConfig, workspace);
  return (
    policy.engine === "project" &&
    policy.severity !== "off" &&
    (await hasConfiguration(
      context.snapshots.baselineDir,
      workspace.relativeRoot,
    ))
  );
}
