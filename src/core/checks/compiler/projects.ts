import { resolve } from "node:path";
import { defined } from "#src/shared/defined.js";
import { relativeRepositoryPath } from "#src/shared/repository-path.js";
import type * as ts from "typescript";
import type { CapturedDependencies } from "../cache/captured-dependencies.js";
import type { CheckId } from "#src/core/catalog/check-ids.js";
import type { SnapshotSide } from "#src/core/configuration/file-policy.js";
import type { WorkspaceInspection } from "#src/core/project/types.js";
import { CheckIncompleteError } from "../failures/incomplete-error.js";
import { analyzerDiagnostic } from "../failures/analyzer-diagnostics.js";
import type { AnalyzerOperation } from "#src/core/findings/analyzer-diagnostic.js";
import {
  createSnapshotProgram,
  programRealPath,
} from "./host/compiler-host.js";
import {
  loadProjectsWithConfigsFrom,
  loadSnapshotProgramProjects,
  type WorkspaceSnapshot,
} from "./config/config.js";
import { describeConfigProblem } from "./config/config-problem.js";
import { SnapshotConfigurationError } from "./config/config-validation.js";

export interface SnapshotProjectSet {
  readonly canonicalRoot: string;
  readonly programs: readonly ts.Program[];
  readonly covered: ReadonlySet<string>;
  /** Whether the problems this program finds in the file count. */
  readonly decides: (program: ts.Program, path: string) => boolean;
  readonly projectPaths: readonly string[];
  readonly files: Readonly<Record<string, string>>;
}

/** Both type diagnostics and typed lint use the same configured source coverage. */
export async function loadSnapshotProjectSet({
  snapshotRoot,
  repositoryRoot,
  workspace,
  configsFrom,
  dependencies,
  jsDocParsingMode,
  stopAfter,
}: {
  readonly snapshotRoot: string;
  readonly repositoryRoot: string;
  readonly workspace: WorkspaceInspection;
  /** Uses this snapshot's configuration in place of the workspace's own. */
  readonly configsFrom?: WorkspaceSnapshot;
  readonly dependencies?: CapturedDependencies | undefined;
  readonly jsDocParsingMode?: ts.JSDocParsingMode | undefined;
  /** Leaves out the projects after those that have all these files. */
  readonly stopAfter?: readonly string[] | undefined;
}): Promise<SnapshotProjectSet> {
  const projects =
    configsFrom === undefined
      ? await loadSnapshotProgramProjects(
          snapshotRoot,
          repositoryRoot,
          workspace,
        )
      : await loadProjectsWithConfigsFrom(
          configsFrom,
          { snapshotRoot, workspace },
          repositoryRoot,
        );
  const canonicalRoot = projects[0]!.input.snapshotRoot ?? snapshotRoot;
  const programs: ts.Program[] = [];
  const inProgram = (path: string) =>
    programs.some(
      (program) =>
        program.getSourceFile(resolve(canonicalRoot, path)) !== undefined,
    );
  for (const { input } of projects) {
    if (programs.length > 0 && stopAfter?.every(inProgram) === true) break;
    programs.push(
      ...createSnapshotProgram({
        ...input,
        ...defined({ dependencies, jsDocParsingMode }),
      }).programs,
    );
  }
  const covered = new Set(
    programs.flatMap((program) =>
      program
        .getSourceFiles()
        .map((source) =>
          relativeRepositoryPath(
            canonicalRoot,
            programRealPath(program, source.fileName),
          ),
        ),
    ),
  );
  return {
    canonicalRoot,
    programs: Object.freeze(programs),
    covered,
    decides: (program) => programs.includes(program),
    projectPaths: Object.freeze(projects.map(({ configPath }) => configPath)),
    files: projects.at(-1)!.input.files,
  };
}

export function configurationIncompleteError(
  error: unknown,
  checkId: CheckId,
  side: SnapshotSide,
  operation: AnalyzerOperation = "collect",
): CheckIncompleteError | undefined {
  if (!(error instanceof SnapshotConfigurationError)) return undefined;
  const { issue, fix } = describeConfigProblem(error.problem);
  const codes = error.codes.map((code) => `TS${code}`);
  return new CheckIncompleteError({
    code: `TYPESCRIPT_CONFIG_${codes.length === 0 ? "INVALID" : codes.join("_")}`,
    message: `This TypeScript configuration could not be used. ${issue}${codes.length === 0 ? "" : ` (${codes.join(", ")})`}.`,
    remediation: fix,
    path: error.configPath,
    projectPaths: [error.configPath],
    snapshot: side === "baseline" ? "last-commit" : "staged",
    diagnostic: {
      ...analyzerDiagnostic({ checkId, operation, category: "startup" }),
      snapshot: side,
    },
  });
}
