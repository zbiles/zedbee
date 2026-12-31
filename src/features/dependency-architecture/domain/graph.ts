import { join } from "node:path";
import { cruise, type ICruiseResult } from "dependency-cruiser";
import type { SnapshotRegistry } from "../../../core/files/snapshot-registry.js";
import type { RepositoryInspection } from "../../../core/project/types.js";
import type { PreparedSnapshotAliases } from "../../../core/checks/compiler/prepare-aliases.js";
import type { loadSnapshotProgramInput } from "../../../core/checks/compiler/config/config.js";
import { capturedAliasPlugin } from "./alias-plugin.js";
import { validateContainedGraph } from "./containment.js";
import { createManagedDependencyRules } from "./rules.js";
import { GRAPH_CONDITIONS, workspaceAliases } from "./workspace-entrypoints.js";

const GENERATED = "(^|/)(?:node_modules|dist|build|coverage|vendor)(?:/|$)";
// An import such as `/logo.svg` or `virtual:routes` is not a file in the graph.
const NOT_A_FILE = "^(?:/(?!/)|(?!node:|bun:)[A-Za-z][A-Za-z0-9+.-]+:)";
const UNSAFE_RESOLUTION = "^(?:\\.\\.(?:/|$)|/|[A-Za-z]:[/\\\\])";

export type ProgramInput = Awaited<ReturnType<typeof loadSnapshotProgramInput>>;

interface GraphInputs {
  readonly inspection: RepositoryInspection;
  readonly registry: SnapshotRegistry;
  readonly sourceFiles: readonly string[];
  readonly aliases: PreparedSnapshotAliases;
  readonly programInput: ProgramInput | undefined;
  readonly signal: AbortSignal;
}

function analysisFailure(reason: string): Error {
  return new Error("Dependency architecture analysis failed.", {
    cause: new Error(reason),
  });
}

function resultObject(output: ICruiseResult | string): ICruiseResult {
  const parsed =
    typeof output === "string" ? (JSON.parse(output) as unknown) : output;
  if (typeof parsed !== "object" || parsed === null) {
    throw new TypeError("Expected dependency-cruiser output");
  }
  return parsed as ICruiseResult;
}

async function runCruise(inputs: GraphInputs) {
  const { inspection, registry, sourceFiles, aliases, programInput } = inputs;
  const { snapshotRoot } = inspection;
  return cruise(
    [...sourceFiles],
    {
      validate: true,
      ruleSet: createManagedDependencyRules(),
      outputType: "json",
      baseDir: snapshotRoot,
      exclude: `${GENERATED}|${NOT_A_FILE}`,
      doNotFollow: { path: UNSAFE_RESOLUTION },
      cache: false,
      progress: { type: "none" },
      tsPreCompilationDeps: "specify",
      preserveSymlinks: true,
    },
    {
      modules: [join(snapshotRoot, ".zedbee-unavailable-node-modules")],
      conditionNames: [...GRAPH_CONDITIONS],
      bustTheCache: true,
      alias: await workspaceAliases(inspection, snapshotRoot, registry),
      plugins: [capturedAliasPlugin(snapshotRoot, aliases)],
    },
    programInput === undefined
      ? undefined
      : { tsConfig: { options: programInput.options } },
  );
}

/** Build the workspace's import graph, rejecting one that left the snapshot. */
export async function buildDependencyGraph(
  inputs: GraphInputs,
): Promise<ICruiseResult> {
  const run = await runCruise(inputs);
  inputs.signal.throwIfAborted();
  if (run.exitCode !== 0 && run.exitCode !== 1)
    throw analysisFailure(
      `dependency-cruiser exited with code ${run.exitCode}.`,
    );
  const result = resultObject(run.output);
  validateContainedGraph(result);
  const issues = result.summary.environment.issues ?? [];
  if (issues.length > 0)
    throw analysisFailure(
      `dependency-cruiser reported environment issues: ${issues
        .map(({ name }) => name)
        .join(", ")}.`,
    );
  return result;
}
