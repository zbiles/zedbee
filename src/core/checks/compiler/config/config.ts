import { defined } from "../../../../shared/defined.js";
import {
  canonicalWorkspaceConfig,
  referencedConfigPath,
} from "./config-candidates.js";
import { normalizeRepositoryPath } from "../../../../shared/repository-path.js";
import { posix, relative, resolve } from "node:path";
import type * as ts from "typescript";
import { hasIgnoredDirectorySegment } from "../../../files/ignored-directories.js";
import type { WorkspaceInspection } from "../../../project/types.js";
import { workspaceContainsFile } from "../../../project/workspace-owner.js";
import type { SnapshotProgramInput } from "../host/compiler-host.js";
import { strings } from "../reach/mentions.js";
import { record, SnapshotConfigurationError } from "./config-validation.js";
import { NEXT_ENVIRONMENT } from "../next-environment.js";
import {
  type PreparedSnapshotProgramFiles,
  PROJECT_SOURCE,
  prepareSnapshotProgramFiles,
  replaceConfigs,
} from "../program-files.js";
import { parsePreparedConfig } from "./config-graph.js";

function preferredConfig(workspace: WorkspaceInspection): string {
  const expected = canonicalWorkspaceConfig(workspace);
  return (
    workspace.tsconfigPaths.find((path) => path === expected) ??
    workspace.tsconfigPaths[0] ??
    expected
  );
}

export async function loadSnapshotProgramInput(
  snapshotRoot: string,
  repositoryRoot: string,
  workspace: WorkspaceInspection,
): Promise<SnapshotProgramInput> {
  const prepared = await prepareSnapshotProgramFiles(snapshotRoot, workspace);
  return programInputForConfig(
    prepared,
    repositoryRoot,
    workspace,
    preferredConfig(workspace),
  );
}

interface SnapshotProgramProject {
  readonly configPath: string;
  readonly input: SnapshotProgramInput;
}

/** The merged patterns, relative to the folder of the config itself. */
function includedPatterns(
  raw: unknown,
): Pick<SnapshotProgramInput, "include" | "exclude"> {
  const { include, exclude } = record(raw);
  const patterns = (value: unknown) =>
    value === undefined
      ? undefined
      : strings(value).map((pattern) => pattern.replace("${configDir}", "."));
  return defined({ include: patterns(include), exclude: patterns(exclude) });
}

async function programInputForConfig(
  prepared: PreparedSnapshotProgramFiles,
  repositoryRoot: string,
  workspace: WorkspaceInspection,
  configPath: string,
): Promise<SnapshotProgramInput> {
  const { canonicalRoot, registry } = prepared;
  if (registry.resolve(configPath)?.targetKind !== "file") {
    throw new SnapshotConfigurationError(configPath, "missing", [5083]);
  }
  let parsing = prepared.parsedConfigs.get(configPath);
  if (parsing === undefined) {
    parsing = parsePreparedConfig(prepared, configPath);
    prepared.parsedConfigs.set(configPath, parsing);
  }
  let parsed: ts.ParsedCommandLine;
  try {
    parsed = await parsing;
  } catch (error) {
    if (prepared.parsedConfigs.get(configPath) === parsing)
      prepared.parsedConfigs.delete(configPath);
    throw error;
  }
  const allowedRoots = new Set([
    ...workspace.sourceFiles.filter((path) => PROJECT_SOURCE.test(path)),
    // Present even when the commit does not have it.
    posix.join(workspace.relativeRoot, NEXT_ENVIRONMENT),
  ]);
  const { linkedFolders } = prepared;
  const isLinked = (path: string) => {
    const absolute = resolve(canonicalRoot, path);
    return linkedFolders.realPath(absolute) !== absolute;
  };
  const rootNames = parsed.fileNames
    .map((path) => normalizeRepositoryPath(relative(canonicalRoot, path)))
    .filter(
      (path) =>
        allowedRoots.has(path) ||
        // Nested workspaces have projects of their own, but a file elsewhere
        // is only here because this project lists it.
        !workspaceContainsFile(workspace.relativeRoot, path) ||
        hasIgnoredDirectorySegment(path) ||
        isLinked(path),
    );
  return {
    repositoryRoot,
    snapshotRoot: canonicalRoot,
    ...(workspace.canonicalRelativeRoot === undefined
      ? {}
      : {
          workspaceAlias: {
            relativeRoot: workspace.relativeRoot,
            canonicalRelativeRoot: workspace.canonicalRelativeRoot,
          },
        }),
    files: prepared.sources,
    linkedFolders,
    rootNames,
    ...includedPatterns(parsed.raw),
    options: parsed.options,
    ...defined({ projectReferences: parsed.projectReferences }),
  };
}

/** Loads every contained TypeScript project without inventing file coverage. */
export async function loadSnapshotProgramProjects(
  snapshotRoot: string,
  repositoryRoot: string,
  workspace: WorkspaceInspection,
): Promise<readonly SnapshotProgramProject[]> {
  return projectsFromPreparedFiles(
    await prepareSnapshotProgramFiles(snapshotRoot, workspace),
    repositoryRoot,
    workspace,
  );
}

export interface WorkspaceSnapshot {
  readonly snapshotRoot: string;
  readonly workspace: WorkspaceInspection;
}

/** Loads one snapshot's sources under another snapshot's configuration. */
export async function loadProjectsWithConfigsFrom(
  configs: WorkspaceSnapshot,
  sources: WorkspaceSnapshot,
  repositoryRoot: string,
): Promise<readonly SnapshotProgramProject[]> {
  const configured = await prepareSnapshotProgramFiles(
    configs.snapshotRoot,
    configs.workspace,
  );
  // Loading them first finds every config they reach, or says what is wrong.
  await projectsFromPreparedFiles(
    configured,
    repositoryRoot,
    configs.workspace,
  );
  return projectsFromPreparedFiles(
    replaceConfigs(
      await prepareSnapshotProgramFiles(
        sources.snapshotRoot,
        sources.workspace,
      ),
      configured,
    ),
    repositoryRoot,
    { ...sources.workspace, tsconfigPaths: configs.workspace.tsconfigPaths },
  );
}

async function projectsFromPreparedFiles(
  prepared: PreparedSnapshotProgramFiles,
  repositoryRoot: string,
  workspace: WorkspaceInspection,
): Promise<readonly SnapshotProgramProject[]> {
  const preferred = canonicalWorkspaceConfig(workspace);
  const configPaths = workspace.tsconfigPaths.includes(preferred)
    ? [
        preferred,
        ...workspace.tsconfigPaths.filter((path) => path !== preferred),
      ]
    : [...workspace.tsconfigPaths];
  if (configPaths.length === 0)
    throw new SnapshotConfigurationError(preferred, "missing", [5083]);
  // First discover graph roles, including a base reached from a later sibling.
  // Only the canonical config or an explicit project declaration can promote
  // an inherited helper into an independent root. Sorted fallback order cannot
  // turn a compiler-options-only base's implicit include into file coverage.
  const inputs = new Map<string, SnapshotProgramInput>();
  for (const configPath of configPaths) {
    inputs.set(
      configPath,
      await programInputForConfig(
        prepared,
        repositoryRoot,
        workspace,
        configPath,
      ),
    );
  }
  const projects: SnapshotProgramProject[] = [];
  const referencedConfigs = new Set<string>();
  for (const configPath of configPaths) {
    if (
      configPath !== preferred &&
      prepared.extendedConfigs.has(configPath) &&
      !prepared.explicitProjects.has(configPath) &&
      !prepared.referencedConfigs.has(configPath)
    )
      continue;
    if (referencedConfigs.has(configPath)) continue;
    const input = inputs.get(configPath)!;
    projects.push({ configPath, input });
    for (const reference of input.projectReferences ?? []) {
      const path = normalizeRepositoryPath(
        relative(prepared.canonicalRoot, reference.path),
      );
      referencedConfigs.add(referencedConfigPath(path));
    }
  }
  if (projects.length === 0) throw new TypeError("No TypeScript projects");
  return Object.freeze(projects);
}
