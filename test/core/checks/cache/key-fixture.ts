import type { Writable } from "../../../helpers/writable.js";
import type {
  CheckAdapter,
  CheckRunContext,
  ObservationCheckAdapter,
} from "../../../../src/core/checks/contract/adapter.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import type {
  ChangeSet,
  ChangedFile,
} from "../../../../src/core/git/change-set.js";
import type { RepositoryInspection } from "../../../../src/core/project/types.js";
import { testFilePolicyResolver } from "../../../helpers/file-policy.js";

export function contextFor(
  snapshotRoot: string,
  specifier: string,
  config = resolveConfig({ schemaVersion: 2, profile: "fast" }),
  sourceFiles: readonly string[] = ["src/value.ts"],
): Writable<CheckRunContext> {
  const inspection: RepositoryInspection = {
    snapshotRoot,
    packageManager: "npm",
    lockfiles: [],
    workspaces: [
      {
        relativeRoot: ".",
        manifestPath: "package.json",
        sourceFiles,
        tsconfigPaths: [],
        environments: ["javascript"],
        dependencyDeclarations: [
          { name: "react", specifier, section: "dependencies" },
        ],
      },
    ],
  };
  return {
    repositoryRoot: snapshotRoot,
    changeSet: {
      files: new Map(
        sourceFiles.map((path) => [
          path,
          {
            path,
            status: "modified" as const,
            addedRanges: [{ start: 1, end: 1 }],
          },
        ]),
      ),
      isEmpty: sourceFiles.length === 0,
      containsAddedLine: () => false,
    },
    config,
    snapshots: {
      baselineDir: snapshotRoot,
      targetDir: snapshotRoot,
      baselineRef: "HEAD",
      targetRef: "index",
      unsupportedEntries: [],
    },
    baselineInspection: inspection,
    targetInspection: inspection,
    target: { id: ".", kind: "repository", relativeRoot: "." },
    policy: config.checks.cyclomaticComplexity,
    policyForFile: testFilePolicyResolver(config),
    signal: new AbortController().signal,
  };
}

export const adapter = {
  id: "cyclomaticComplexity",
  output: "observations",
  inspect: async () => ({
    applies: true as const,
    executionClass: "lightweight" as const,
    requiresBaseline: false,
    targets: [{ id: ".", kind: "repository" as const, relativeRoot: "." }],
  }),
  collect: async (context) => ({
    checkId: "cyclomaticComplexity",
    target: context.target,
    baselineObservations: [],
    targetObservations: [],
  }),
} satisfies CheckAdapter;

export function adapterFor(id: string): ObservationCheckAdapter {
  return {
    ...adapter,
    id,
    collect: async (context) => ({
      checkId: id,
      target: context.target,
      baselineObservations: [],
      targetObservations: [],
    }),
  };
}

export const unchanged: ChangeSet = {
  files: new Map(),
  isEmpty: true,
  containsAddedLine: () => false,
};

export function changed(...files: readonly ChangedFile[]): ChangeSet {
  return {
    files: new Map(files.map((file) => [file.path, file])),
    isEmpty: files.length === 0,
    containsAddedLine: () => false,
  };
}
