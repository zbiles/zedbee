import type * as ts from "typescript";
import { relativeRepositoryPath } from "#src/shared/repository-path.js";
import type { SnapshotSide } from "#src/core/configuration/file-policy.js";
import { canonicalizeSnapshotRoot } from "#src/core/files/snapshot-root.js";
import type { WorkspaceInspection } from "#src/core/project/types.js";
import type { CheckRunContext } from "../contract/adapter.js";
import { contextSnapshot } from "../project/snapshot-side.js";
import { programRealPath } from "./host/compiler-host.js";
import type { SnapshotProjectSet } from "./projects.js";
import { listInstalledPackages } from "./reach/installed-packages.js";
import { WorkspaceReach } from "./reach/workspace-reach.js";

type LoadProjects = (
  workspace: WorkspaceInspection,
) => Promise<SnapshotProjectSet>;

/** The workspaces whose projects could load files of this one. */
async function* possibleLenders(
  context: CheckRunContext,
  workspace: WorkspaceInspection,
  side: SnapshotSide,
): AsyncGenerator<WorkspaceInspection> {
  const { inspection } = contextSnapshot(context, side);
  const others = inspection.workspaces.filter(
    ({ relativeRoot, tsconfigPaths }) =>
      relativeRoot !== workspace.relativeRoot && tsconfigPaths.length > 0,
  );
  if (others.length === 0) return;
  const reach = new WorkspaceReach(
    inspection,
    listInstalledPackages(context),
    () => Promise.resolve(true),
    context.signal,
  );
  const owner = new Set([workspace.relativeRoot]);
  for (const other of others)
    if (await reach.reaches(other, owner)) yield other;
}

/** No projects, for a workspace whose files need none. */
export async function noProjects(
  snapshotRoot: string,
): Promise<SnapshotProjectSet> {
  return {
    canonicalRoot: await canonicalizeSnapshotRoot(snapshotRoot),
    programs: [],
    covered: new Set(),
    decides: () => false,
    projectPaths: [],
    files: {},
  };
}

/** Each file the projects cover, with the first program that has it. */
function programsByFile({
  canonicalRoot,
  programs,
}: SnapshotProjectSet): ReadonlyMap<string, ts.Program> {
  const found = new Map<string, ts.Program>();
  for (const program of programs)
    for (const source of program.getSourceFiles()) {
      const path = relativeRepositoryPath(
        canonicalRoot,
        programRealPath(program, source.fileName),
      );
      if (!found.has(path)) found.set(path, program);
    }
  return found;
}

/**
 * Adds other workspaces' projects for files that the workspace's own ones do
 * not cover, such as a shared folder that only the packages using it compile.
 * Each such file is checked by the first project that has it.
 */
export async function withBorrowedProjects(
  own: SnapshotProjectSet,
  uncovered: readonly string[],
  {
    context,
    workspace,
    side,
    load,
  }: {
    readonly context: CheckRunContext;
    readonly workspace: WorkspaceInspection;
    readonly side: SnapshotSide;
    readonly load: LoadProjects;
  },
): Promise<SnapshotProjectSet> {
  const missing = new Set(uncovered);
  if (missing.size === 0) return own;
  const lenders = new Map<string, ts.Program>();
  const lent: SnapshotProjectSet[] = [];
  for await (const other of possibleLenders(context, workspace, side)) {
    const projects = await load(other);
    const byFile = programsByFile(projects);
    const found = [...missing].filter((path) => byFile.has(path));
    for (const path of found) {
      missing.delete(path);
      lenders.set(path, byFile.get(path)!);
    }
    if (found.length > 0) lent.push(projects);
    if (missing.size === 0) break;
  }
  if (lent.length === 0) return own;
  return {
    canonicalRoot: own.canonicalRoot,
    programs: [...own.programs, ...new Set(lenders.values())],
    covered: new Set([...own.covered, ...lenders.keys()]),
    decides: (program, path) =>
      own.decides(program, path) || lenders.get(path) === program,
    projectPaths: [
      ...new Set([own, ...lent].flatMap(({ projectPaths }) => projectPaths)),
    ],
    files: lent[0]!.files,
  };
}
