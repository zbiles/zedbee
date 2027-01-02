import type { Writable } from "../../../../helpers/writable.js";
import type { CheckResult } from "../../../../../src/core/findings/types.js";
import type { ResolvedConfig } from "../../../../../src/core/configuration/resolved-config.js";
import { resolveConfig } from "../../../../../src/core/configuration/profiles.js";
import type { ChangeSet } from "../../../../../src/core/git/change-set.js";
import type { SnapshotPair } from "../../../../../src/core/git/snapshot/pair.js";
import type {
  CheckAdapter,
  CheckRunContext,
  ExecutionClass,
  AttributedCheckAdapter,
  ObservationCheckAdapter,
} from "../../../../../src/core/checks/contract/adapter.js";
import type { CheckTarget } from "../../../../../src/core/catalog/check-target.js";
import type { RepositoryInspection } from "../../../../../src/core/project/types.js";
import { testFilePolicyResolver } from "../../../../helpers/file-policy.js";

export function createConfig(
  policies: Readonly<Record<string, "off" | "warn" | "error">>,
): ResolvedConfig {
  const resolved = resolveConfig({ schemaVersion: 2, profile: "fast" });
  return {
    ...resolved,
    checks: {
      ...resolved.checks,
      ...Object.fromEntries(
        Object.entries(policies).map(([id, severity]) => [
          id,
          { severity, when: "relevant" },
        ]),
      ),
    },
  };
}

export function createContext(
  config: ResolvedConfig,
): Writable<CheckRunContext> {
  const workspaceRoots = [
    ".",
    "apps/web",
    "packages/core",
    ...Array.from({ length: 5 }, (_, index) => `packages/${index}`),
  ];
  const sourcePath = (relativeRoot: string) =>
    relativeRoot === "." ? "fixture.ts" : `${relativeRoot}/fixture.ts`;
  const changedFiles = new Map(
    workspaceRoots.map((relativeRoot) => {
      const path = sourcePath(relativeRoot);
      return [
        path,
        {
          path,
          status: "modified" as const,
          addedRanges: [{ start: 1, end: 1 }],
        },
      ] as const;
    }),
  );
  const changeSet: ChangeSet = {
    files: changedFiles,
    isEmpty: false,
    containsAddedLine: (file, line) =>
      changedFiles.has(file.replaceAll("\\", "/")) && line === 1,
  };
  const snapshots: SnapshotPair = {
    baselineDir: "/tmp/baseline",
    targetDir: "/tmp/target",
    baselineRef: "HEAD",
    targetRef: "index",
    unsupportedEntries: [],
    cleanup: async () => undefined,
  };
  const baselineInspection: RepositoryInspection = {
    snapshotRoot: snapshots.baselineDir,
    packageManager: "npm",
    lockfiles: ["package-lock.json"],
    workspaces: workspaceRoots.map((relativeRoot) => ({
      relativeRoot,
      manifestPath:
        relativeRoot === "." ? "package.json" : `${relativeRoot}/package.json`,
      sourceFiles: [sourcePath(relativeRoot)],
      tsconfigPaths: [],
      environments: ["javascript"] as const,
      dependencyDeclarations: [],
    })),
  };
  return {
    repositoryRoot: "/repo",
    changeSet,
    config,
    snapshots,
    baselineInspection,
    targetInspection: {
      ...baselineInspection,
      snapshotRoot: snapshots.targetDir,
    },
    target: { id: ".", kind: "repository", relativeRoot: "." },
    policy: config.checks.formatting,
    policyForFile: testFilePolicyResolver(config),
    signal: new AbortController().signal,
  };
}

export function completed(checkId: string): CheckResult {
  return {
    checkId,
    status: "completed",
    durationMs: 0,
    findings: [],
  };
}

export function createAdapter(
  id: string,
  executionClass: ExecutionClass,
  run: AttributedCheckAdapter["check"] = async () => completed(id),
  targets: readonly CheckTarget[] = [
    { id: ".", kind: "repository", relativeRoot: "." },
  ],
): CheckAdapter {
  return {
    id,
    output: "observations",
    inspect: async () => ({
      applies: true,
      executionClass,
      requiresBaseline: false,
      targets,
    }),
    collect: async (context) => {
      await run(context);
      return {
        checkId: id,
        target: context.target,
        baselineObservations: [],
        targetObservations: [],
      };
    },
  };
}

export function createAttributedAdapter(
  run: AttributedCheckAdapter["check"],
  targets: readonly CheckTarget[] = [
    { id: ".", kind: "repository", relativeRoot: "." },
  ],
): AttributedCheckAdapter {
  return {
    id: "formatting",
    output: "attributed-result",
    inspect: async () => ({
      applies: true,
      executionClass: "lightweight",
      requiresBaseline: false,
      targets,
    }),
    check: run,
  };
}

export function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolvePromise!: () => void;
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

export function observationAdapter(
  collect: ObservationCheckAdapter["collect"],
  requiresBaseline = true,
): ObservationCheckAdapter {
  return {
    id: "formatting",
    output: "observations",
    inspect: async () => ({
      applies: true,
      executionClass: "lightweight",
      requiresBaseline,
      targets: [{ id: ".", kind: "repository", relativeRoot: "." }],
    }),
    collect,
  };
}
