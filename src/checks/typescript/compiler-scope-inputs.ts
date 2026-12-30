import type * as ts from "typescript";
import { relative, resolve } from "node:path";
import { ContainedFileSizeError } from "../../project/read-json.js";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../../project/types.js";
import { LIMITS } from "../../settings/limits.js";
import { normalizeRepositoryPath } from "../../shared/repository-path.js";
import {
  MAX_SCOPE_CONFIGS,
  ScopeConfigGraph,
  ScopeInputLimit,
  ScopeInputReader,
  UnsupportedScopeInput,
} from "./compiler-scope-configs.js";
import { canonicalWorkspaceConfig } from "./config-candidates.js";

const MAX_SCOPE_SOURCES = 500;
const MAX_SCOPE_PROJECTS = 32;

export interface ScopeProject {
  readonly configPath: string;
  readonly options: ts.CompilerOptions;
  readonly rootPaths: readonly string[];
  readonly sourcePaths: readonly string[];
}

export type CompilerScopeInputs =
  | Readonly<{
      complete: true;
      projects: readonly ScopeProject[];
      inputPaths: ReadonlySet<string>;
    }>
  | Readonly<{
      complete: false;
      reason: "unsupported" | "unreadable" | "limit";
    }>;

/** Root discovery uses the full captured names, without loading foreign
 * source text. A reference/include outside our bounded source view cannot
 * silently become an empty, supposedly covered project. */
function nameInventory(
  inspection: RepositoryInspection,
  files: ReadonlyMap<string, string>,
): Map<string, string> {
  const inventory = new Map(files);
  let bytes = 0;
  for (const side of inspection.workspaces)
    for (const path of side.sourceFiles) {
      bytes += path.length * 2 + 128;
      if (
        inventory.size >= LIMITS.compilerProof.inventoryFiles ||
        bytes > LIMITS.compilerProof.inventoryBytes
      )
        throw new ScopeInputLimit();
      const absolute = resolve(inspection.snapshotRoot, path);
      if (!inventory.has(absolute)) inventory.set(absolute, "");
    }
  return inventory;
}

function parseScopeProject(options: {
  readonly typescript: typeof ts;
  readonly host: ts.ParseConfigHost;
  readonly snapshotRoot: string;
  readonly configPath: string;
  readonly config: Record<string, unknown>;
}): ScopeProject {
  const { typescript, host, snapshotRoot, configPath, config } = options;
  const absolute = resolve(snapshotRoot, configPath);
  const parsed = typescript.parseJsonConfigFileContent(
    config,
    host,
    resolve(absolute, ".."),
    undefined,
    absolute,
  );
  if (parsed.errors.some((e) => e.code !== 18002 && e.code !== 18003))
    throw new UnsupportedScopeInput();
  const rootPaths = parsed.fileNames.map((path) =>
    normalizeRepositoryPath(relative(snapshotRoot, path)),
  );
  return {
    configPath,
    options: parsed.options,
    rootPaths,
    sourcePaths: rootPaths,
  };
}

/** Sources no project claims are still checked, through the first project. */
function assignUncoveredSources(
  projects: readonly ScopeProject[],
  sources: readonly string[],
): readonly ScopeProject[] {
  const [first, ...others] = projects;
  if (first === undefined) return projects;
  const covered = new Set(projects.flatMap((project) => project.rootPaths));
  return [
    {
      ...first,
      sourcePaths: [
        ...first.sourcePaths,
        ...sources.filter((path) => !covered.has(path)),
      ],
    },
    ...others,
  ];
}

async function readScope(
  inspection: RepositoryInspection,
  workspace: WorkspaceInspection,
  signal: AbortSignal | undefined,
): Promise<CompilerScopeInputs> {
  const sources = [...new Set(workspace.sourceFiles)];
  if (
    sources.length > MAX_SCOPE_SOURCES ||
    workspace.tsconfigPaths.length > MAX_SCOPE_CONFIGS
  )
    throw new ScopeInputLimit();
  if (workspace.tsconfigPaths.length === 0) throw new UnsupportedScopeInput();
  // Dynamic import preserves TypeScript's lazy startup on non-source scans.
  const [{ configHost }, typescript] = await Promise.all([
    import("./config-host.js"),
    import("typescript"),
  ]);
  signal?.throwIfAborted();
  const { snapshotRoot } = inspection;
  const reader = new ScopeInputReader(snapshotRoot, signal);
  const graph = new ScopeConfigGraph(reader);
  for (const path of workspace.tsconfigPaths) await graph.load(path);
  for (const path of sources)
    await reader.read(path, LIMITS.compilerProof.sourceBytes);
  const canonical = canonicalWorkspaceConfig(workspace);
  const host = configHost(
    snapshotRoot,
    nameInventory(inspection, reader.files),
  );
  const projects: ScopeProject[] = [];
  for (const [path, config] of graph.configs) {
    if (path !== canonical && graph.isInheritedHelper(path)) continue;
    if (projects.length >= MAX_SCOPE_PROJECTS) throw new ScopeInputLimit();
    const project = parseScopeProject({
      typescript,
      host,
      snapshotRoot,
      configPath: path,
      config,
    });
    if (project.rootPaths.some((root) => !sources.includes(root)))
      throw new UnsupportedScopeInput();
    projects.push(project);
  }
  signal?.throwIfAborted();
  return {
    complete: true,
    projects: assignUncoveredSources(projects, sources),
    inputPaths: reader.inputPaths,
  };
}

/** No programs, executable configs or live source reads. The caller owns this
 * temporary bounded view; it is never retained in a global graph cache. */
export async function loadCompilerScopeInputs(
  inspection: RepositoryInspection,
  workspace: WorkspaceInspection,
  signal?: AbortSignal,
): Promise<CompilerScopeInputs> {
  signal?.throwIfAborted();
  try {
    return await readScope(inspection, workspace, signal);
  } catch (error) {
    signal?.throwIfAborted();
    if (
      error instanceof ScopeInputLimit ||
      error instanceof ContainedFileSizeError
    )
      return { complete: false, reason: "limit" };
    if (error instanceof UnsupportedScopeInput || error instanceof TypeError)
      return { complete: false, reason: "unsupported" };
    return { complete: false, reason: "unreadable" };
  }
}
