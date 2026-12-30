import { sha256Hex } from "../../../../shared/sha256.js";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { openProjectFormatter } from "../../../../checks/prettier/project-engine.js";
import { resolveProjectPrettierInstallation } from "../../../../checks/prettier/project-installation.js";
import type { ProjectFormatterSession } from "../../../../checks/prettier/project-session.js";
import { readBoundedImportFile } from "../../../../checks/prettier/project-import-capture.js";
import {
  requireProjectPrettierTrust,
  type ProjectPrettierPermit,
} from "../../../../checks/prettier/project-trust.js";
import type { ImportableNativeConfig } from "../../../../checks/prettier/project-types.js";
import {
  createProjectWorkspace,
  type ProjectWorkspace,
} from "../../../../checks/prettier/project-workspace.js";
import type {
  ExecutableEvaluatedConfig,
  EvaluatedExecutableImports,
  InitFormattingImport,
} from "../types.js";
import { previewPrettierSettingsImport } from "./import.js";

interface EvaluatedExecutableImport {
  readonly nativeConfig: ImportableNativeConfig;
  /** Exact working-copy bytes the evaluation was bound to. */
  readonly evaluatedConfig: ExecutableEvaluatedConfig;
}

/**
 * Separately consented one-time evaluation of an executable or shared Prettier
 * configuration. Setup deliberately differs from scans: it evaluates the exact
 * working-copy bytes the preview showed — not a rebuilt Git snapshot — through
 * the same supervised project runner, and returns only supported plain values.
 * Anything not representable is reported as a limitation. The evaluated bytes
 * are recorded so apply can refuse if the configuration changed afterwards.
 */
async function evaluateExecutableProjectConfig(
  target:
    | { readonly configPath: string }
    | { readonly sharedConfig: string; readonly configPath: string },
  signal: AbortSignal,
  workspace: ProjectWorkspace,
  session: ProjectFormatterSession,
): Promise<EvaluatedExecutableImport> {
  signal.throwIfAborted();
  const boundPath = target.configPath;
  const boundBytes = await readBoundedImportFile(
    await realpath(join(workspace.treeRoot, boundPath)),
    workspace.treeRoot,
  );
  const imported =
    "sharedConfig" in target
      ? await session.readSharedConfigForImport(
          target.sharedConfig,
          target.configPath,
        )
      : await session.readConfigForImport(target.configPath);
  return Object.freeze({
    nativeConfig: imported,
    evaluatedConfig: Object.freeze({
      path: boundPath,
      capture: workspace.importProvenance!,
      sha256: sha256Hex(boundBytes),
    }),
  });
}

export interface ExecutableConfigTarget {
  readonly projectRoot: string;
  readonly target:
    | { readonly configPath: string }
    | { readonly sharedConfig: string; readonly configPath: string };
}

type ConfigTarget = ExecutableConfigTarget["target"];

interface EvaluationGroup {
  readonly permit: ProjectPrettierPermit;
  readonly targets: readonly ConfigTarget[];
}

/** Establishes every project grant before anything is captured or run. */
async function permittedGroups(
  repositoryRoot: string,
  targets: readonly ExecutableConfigTarget[],
  signal: AbortSignal,
): Promise<ReadonlyMap<string, EvaluationGroup>> {
  const grouped = new Map<string, ConfigTarget[]>();
  for (const { projectRoot, target } of targets) {
    const group = grouped.get(projectRoot) ?? [];
    group.push(target);
    grouped.set(projectRoot, group);
  }
  const groups = new Map<string, EvaluationGroup>();
  for (const [projectRoot, group] of grouped) {
    signal.throwIfAborted();
    groups.set(projectRoot, {
      permit: await requireProjectPrettierTrust(
        repositoryRoot,
        projectRoot,
        true,
      ),
      targets: group,
    });
  }
  return groups;
}

/** Evaluates one project's configurations in a single formatter session. */
async function evaluateProject({
  checkoutRoot,
  projectRoot,
  group: { permit, targets },
  workspace,
  signal,
}: {
  readonly checkoutRoot: string;
  readonly projectRoot: string;
  readonly group: EvaluationGroup;
  readonly workspace: ProjectWorkspace;
  readonly signal: AbortSignal;
}): Promise<EvaluatedExecutableImport[]> {
  const installation = await resolveProjectPrettierInstallation(
    workspace.treeRoot,
    projectRoot,
    workspace.treeRoot,
  );
  const session = await openProjectFormatter({
    checkoutRoot,
    snapshotRoot: workspace.treeRoot,
    projectRoot,
    installation,
    permit,
    signal,
    importWorkspace: workspace,
  });
  try {
    const evaluated: EvaluatedExecutableImport[] = [];
    for (const target of targets)
      evaluated.push(
        await evaluateExecutableProjectConfig(
          target,
          signal,
          workspace,
          session,
        ),
      );
    return evaluated;
  } finally {
    await session.close();
  }
}

/** Evaluates every target against one capture of the working copy. */
async function evaluateTargets(
  repositoryRoot: string,
  targets: readonly ExecutableConfigTarget[],
  signal: AbortSignal,
): Promise<readonly EvaluatedExecutableImport[]> {
  const groups = await permittedGroups(repositoryRoot, targets, signal);
  const checkoutRoot = await realpath(repositoryRoot);
  const workspace = await createProjectWorkspace(
    {
      repositoryRoot: checkoutRoot,
      snapshotRoot: repositoryRoot,
      projectRoot: ".",
      captureImportSources: true,
      importConfigPaths: targets.map(({ target }) => target.configPath),
    },
    signal,
  );
  try {
    const evaluated: EvaluatedExecutableImport[] = [];
    for (const [projectRoot, group] of groups) {
      signal.throwIfAborted();
      evaluated.push(
        ...(await evaluateProject({
          checkoutRoot,
          projectRoot,
          group,
          workspace,
          signal,
        })),
      );
    }
    // Refuse source edits during capture/evaluation, never pair old values with
    // hashes of a newer live config or live installed dependency package.
    await workspace.verifyImportSources!();
    return evaluated;
  } finally {
    await workspace.dispose();
  }
}

export async function evaluateExecutableProjectConfigs(
  repositoryRoot: string,
  base: InitFormattingImport,
  targets: readonly ExecutableConfigTarget[],
  signal: AbortSignal,
): Promise<EvaluatedExecutableImports> {
  if (targets.length === 0)
    return Object.freeze({ imported: base, evaluatedConfigs: [] });
  const evaluated = await evaluateTargets(repositoryRoot, targets, signal);
  // Rebuild every inherited EditorConfig scope from its evaluated owner.
  // Real nested Prettier configs still reset inherited Prettier settings.
  const preview = await previewPrettierSettingsImport(
    repositoryRoot,
    new Map(
      evaluated.map(({ evaluatedConfig, nativeConfig }) => [
        evaluatedConfig.path,
        nativeConfig,
      ]),
    ),
  );
  return Object.freeze({
    imported: {
      ...base,
      settings: preview.settings,
      overrides: preview.overrides,
      limitations: preview.limitations,
    },
    evaluatedConfigs: Object.freeze(
      evaluated.map(({ evaluatedConfig }) => evaluatedConfig),
    ),
  });
}
