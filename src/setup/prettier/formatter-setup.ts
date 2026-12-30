import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import type {
  ExecutableEvaluatedConfig,
  EvaluatedExecutableImports,
  InitFormattingDetection,
  InitFormattingImport,
} from "../types.js";
import type { ImportableNativeConfig } from "../../checks/prettier/project-types.js";
import { readBoundedImportFile } from "../../checks/prettier/project-import-capture.js";
import {
  createProjectWorkspace,
  type ProjectWorkspace,
} from "../../checks/prettier/project-workspace.js";
import { discoverProjectPrettier } from "./discovery.js";
import { previewPrettierSettingsImport } from "./import.js";
import {
  readProjectPrettierTrust,
  requireProjectPrettierTrust,
  type ProjectPrettierPermit,
} from "../../checks/prettier/project-trust.js";
import {
  openProjectFormatter,
  resolveProjectPrettierInstallation,
} from "../../checks/prettier/project-engine.js";
import type { ProjectFormatterSession } from "../../checks/prettier/project-session.js";

export interface FormattingSetup {
  readonly imported: InitFormattingImport;
  readonly detection: readonly InitFormattingDetection[];
  /** Primary project used for messages and executable-config evaluation. */
  readonly projectRoot: string;
  /** Every discovered project root; project mode enables each of them. */
  readonly projectRoots: readonly string[];
  /** Roots that already hold a local executable-code grant. */
  readonly storedTrustRoots: readonly string[];
  readonly executableTargets: readonly ExecutableConfigTarget[];
}
export async function resolveFormattingSetup(
  repositoryRoot: string,
): Promise<FormattingSetup> {
  // Discovery failures are reported; they are never converted into an empty
  // setup that would misrepresent the project.
  const discoveries = await discoverProjectPrettier(repositoryRoot);
  const projectRoots = discoveries.map((entry) => entry.projectRoot);
  const storedTrust = await Promise.all(
    projectRoots.map((root) =>
      readProjectPrettierTrust(repositoryRoot, root).catch(() => undefined),
    ),
  );
  const storedTrustRoots = projectRoots.filter(
    (_root, index) => storedTrust[index] === "v1",
  );
  const projectRoot =
    discoveries.find((entry) => entry.projectRoot === ".")?.projectRoot ??
    discoveries[0]?.projectRoot ??
    ".";
  const preview = await previewPrettierSettingsImport(
    repositoryRoot,
    new Map(),
    discoveries,
  );
  const sharedConfigs = new Map(
    preview.sharedConfigs.map(
      (entry) => [entry.projectRoot, entry.specifier] as const,
    ),
  );
  const detection = Object.freeze(
    discoveries.map((entry) => {
      const sharedConfig = sharedConfigs.get(entry.projectRoot);
      return Object.freeze({
        projectRoot: entry.projectRoot,
        ...(entry.version === undefined ? {} : { version: entry.version }),
        status: entry.status,
        executableConfig: entry.executableConfig,
        configPaths: Object.freeze([...entry.configPaths]),
        ...(sharedConfig === undefined ? {} : { sharedConfig }),
      });
    }),
  );
  const limitations = [...preview.limitations];
  const executableTargets: ExecutableConfigTarget[] = [
    ...preview.executableConfigs.map(({ projectRoot, configPath }) => ({
      projectRoot,
      target: { configPath },
    })),
  ];
  for (const { projectRoot, configPath, specifier } of preview.sharedConfigs)
    executableTargets.push({
      projectRoot,
      target: { sharedConfig: specifier, configPath },
    });
  return Object.freeze({
    imported: Object.freeze({
      settings: preview.settings,
      overrides: preview.overrides,
      ...(preview.pathExclusions === undefined
        ? {}
        : { pathExclusions: preview.pathExclusions }),
      limitations: Object.freeze(limitations),
    }),
    detection,
    projectRoot,
    projectRoots: Object.freeze(projectRoots),
    storedTrustRoots: Object.freeze(storedTrustRoots),
    executableTargets: Object.freeze(executableTargets),
  });
}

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
      sha256: createHash("sha256").update(boundBytes).digest("hex"),
    }),
  });
}

interface ExecutableConfigTarget {
  readonly projectRoot: string;
  readonly target:
    | { readonly configPath: string }
    | { readonly sharedConfig: string; readonly configPath: string };
}

export async function evaluateExecutableProjectConfigs(
  repositoryRoot: string,
  base: InitFormattingImport,
  targets: readonly ExecutableConfigTarget[],
  signal: AbortSignal,
): Promise<EvaluatedExecutableImports> {
  const nativeConfigs = new Map<string, ImportableNativeConfig>();
  const evaluatedConfigs: ExecutableEvaluatedConfig[] = [];
  if (targets.length === 0)
    return Object.freeze({ imported: base, evaluatedConfigs: [] });
  const groups = new Map<string, ExecutableConfigTarget["target"][]>();
  for (const { projectRoot, target } of targets) {
    const group = groups.get(projectRoot) ?? [];
    group.push(target);
    groups.set(projectRoot, group);
  }
  // Establish every project grant before creating the single invocation capture.
  const permits = new Map<string, ProjectPrettierPermit>();
  for (const projectRoot of groups.keys()) {
    signal.throwIfAborted();
    permits.set(
      projectRoot,
      await requireProjectPrettierTrust(repositoryRoot, projectRoot, true),
    );
  }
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
    for (const [projectRoot, group] of groups) {
      signal.throwIfAborted();
      const permit = permits.get(projectRoot);
      if (permit === undefined) throw new Error("Missing Prettier permit.");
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
        for (const target of group) {
          const evaluated = await evaluateExecutableProjectConfig(
            target,
            signal,
            workspace,
            session,
          );
          nativeConfigs.set(
            evaluated.evaluatedConfig.path,
            evaluated.nativeConfig,
          );
          evaluatedConfigs.push(evaluated.evaluatedConfig);
        }
      } finally {
        await session.close();
      }
    }
    // Refuse source edits during capture/evaluation, never pair old values with
    // hashes of a newer live config or live installed dependency package.
    await workspace.verifyImportSources!();
  } finally {
    await workspace.dispose();
  }
  // Rebuild every inherited EditorConfig scope from its evaluated owner.
  // Real nested Prettier configs still reset inherited Prettier settings.
  const preview = await previewPrettierSettingsImport(
    repositoryRoot,
    nativeConfigs,
  );
  const imported: InitFormattingImport = {
    ...base,
    settings: preview.settings,
    overrides: preview.overrides,
    limitations: preview.limitations,
  };
  return Object.freeze({
    imported,
    evaluatedConfigs: Object.freeze(evaluatedConfigs),
  });
}

export class ProjectPrettierTrustRequiredError extends Error {
  readonly projectRoot: string;
  constructor(projectRoot: string) {
    super(
      `Using the project's Prettier in ${
        projectRoot === "." ? "the repository root" : projectRoot
      } requires explicit trust. Re-run with --trust-project-prettier or interactively.`,
    );
    this.name = "ProjectPrettierTrustRequiredError";
    this.projectRoot = projectRoot;
  }
}
