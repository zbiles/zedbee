import { LIMITS } from "../settings/limits.js";
import { checksWhere } from "../catalog/check-definitions.js";
import { analyzerWorkerCount } from "../checks/runner/worker-count.js";
import { detectColdScanWorkload } from "./cold-scan-workload.js";
import {
  PYTHON_CHECKS,
  createPythonAdapters,
  PYTHON_TARGET_ID,
} from "../checks/python/adapters.js";
import { discoverPythonInstallation } from "../checks/python/installation.js";
import { createPythonAnalysis } from "../checks/python/session.js";
import { pythonChangedPaths } from "../checks/python/selection.js";
import { CheckIncompleteError } from "../checks/results/incomplete-error.js";
import {
  bootstrapGitPolicy,
  resolveScanResourcePolicy,
} from "../git/resource-policy.js";
import {
  deadCodePolicyPath,
  snapshotEntryPoints,
} from "../checks/dead-code/entry-configuration.js";
import { viteInputPathsForInspection } from "../checks/dead-code/vite-entrypoints.js";
import { summarizeChanges, type ChangeSummary } from "./change-summary.js";
import { dirname } from "node:path";
import {
  createLocalAnalyzerExecutor,
  type AnalyzerExecutor,
  type AnalyzerExecutionSession,
} from "../checks/runner/executor.js";
import { withAnalyzerExecutionSession } from "../checks/runner/session.js";
import type {
  CheckAdapter,
  CheckExecutionResult,
} from "../checks/contract/adapter.js";
import { DEFAULT_CHECK_ADAPTERS } from "../checks/contract/descriptors.js";
import {
  dispatchChecks,
  prepareCheckDispatch,
  executePreparedCheckDispatch,
  type DispatchOptions,
  type PreparedCheckDispatch,
} from "../checks/dispatch/dispatcher.js";
import type { ScanEvent, ScanPhase } from "../checks/dispatch/events.js";
import {
  loadConfigFromCommit,
  loadConfigFromIndex,
} from "../configuration/load-config.js";
import {
  createFilePolicyResolver,
  type FilePolicyResolver,
} from "../configuration/file-policy.js";
import { MANAGED_SOURCE_PATH } from "../project/source-paths.js";
import { isCheckId } from "../catalog/check-ids.js";
import type {
  CheckId,
  ResolvedConfig,
  PathExclusion,
} from "../configuration/schema.js";
import { projectWorkspaceComparison } from "../checks/project/workspace-comparison.js";
import { selectedChangedPaths } from "../checks/project/changed-file-paths.js";
import {
  addCommitLineRanges,
  addStagedLineRanges,
  addWholeFileLineRanges,
} from "../git/line-ranges.js";
import {
  discoverCommitChangeSet,
  discoverStagedChangeSet,
  readCommitChangeSet,
  readStagedChangeSet,
} from "../git/read-change-set.js";
import { type ChangeSet } from "../git/change-set.js";
import { resolveBaseComparison } from "../git/comparison/base.js";
import { safeRequestedBase } from "../git/comparison/base-ref.js";
import { GitClient } from "../git/client.js";
import { readPartlyStagedPaths } from "../git/partial-staging.js";
import {
  captureSelectedIndexComparison,
  SelectedIndexCleanupError,
  type SelectedIndexComparison,
} from "../git/comparison/selected.js";
import {
  buildCommitSnapshotPair,
  buildMergeBaselineSnapshot,
  buildSnapshotPair,
} from "../git/snapshot/build.js";
import { countSnapshotFileLines } from "../git/snapshot/count-lines.js";
import { SnapshotConstructionCleanupError } from "../git/snapshot/construction-error.js";
import { type SnapshotPair } from "../git/snapshot/pair.js";
import {
  validateReportableSnapshotPath,
  type ValidatedSnapshotPath,
} from "../git/snapshot/path.js";
import { inspectRepository } from "../project/inspect-repository.js";
import type { RepositoryInspection } from "../project/types.js";
import {
  indexSourceIdentity,
  sanitizeScanSourceIdentity,
  type ScanSourceIdentity,
} from "./source-mode.js";
import type { ActiveScanPhase } from "./analysis-failure.js";
import type { ScanFailureInput } from "./incomplete-report.js";
import { unsupportedEntryFailures } from "./unsupported-inputs.js";
import { announceScanPhase } from "./progress.js";
import { scanTimingScope, stagedLineCounts } from "./timing-scope.js";
import pLimit from "p-limit";
import {
  joinSnapshotReaders,
  settleSnapshotWork,
} from "../git/snapshot/work.js";

export interface AnalysisSessionDependencies {
  captureIndexComparison?: typeof captureSelectedIndexComparison;
  resolveBaseComparison: typeof resolveBaseComparison;
  loadIndexConfig: typeof loadConfigFromIndex;
  loadCommitConfig: typeof loadConfigFromCommit;
  createGitClient(
    repositoryRoot: string,
    options?: ConstructorParameters<typeof GitClient>[1],
  ): GitClient;
  readIndexChangeSet: typeof readStagedChangeSet;
  readCommitChangeSet: typeof readCommitChangeSet;
  discoverIndexChangeSet?: typeof discoverStagedChangeSet;
  discoverCommitChangeSet?: typeof discoverCommitChangeSet;
  addIndexLineRanges?: typeof addStagedLineRanges;
  addCommitLineRanges?: typeof addCommitLineRanges;
  buildIndexSnapshots: typeof buildSnapshotPair;
  buildCommitSnapshots: typeof buildCommitSnapshotPair;
  buildMergeBaseline?: typeof buildMergeBaselineSnapshot;
  inspectRepository(snapshotRoot: string): Promise<RepositoryInspection>;
  baselineForEmptyChange(
    git: GitClient,
    signal?: AbortSignal,
  ): Promise<"HEAD" | null>;
  /** Optional single-step dispatcher used by injected consumers. */
  dispatch?: typeof dispatchChecks | undefined;
  adapters: readonly CheckAdapter[];
  clock(): number;
}

export const DEFAULT_ANALYSIS_SESSION_DEPENDENCIES: AnalysisSessionDependencies =
  {
    captureIndexComparison: captureSelectedIndexComparison,
    resolveBaseComparison,
    loadIndexConfig: loadConfigFromIndex,
    loadCommitConfig: loadConfigFromCommit,
    createGitClient: (repositoryRoot, options) =>
      new GitClient(repositoryRoot, options),
    readIndexChangeSet: readStagedChangeSet,
    readCommitChangeSet,
    discoverIndexChangeSet: discoverStagedChangeSet,
    discoverCommitChangeSet,
    addIndexLineRanges: addStagedLineRanges,
    addCommitLineRanges,
    buildIndexSnapshots: buildSnapshotPair,
    buildCommitSnapshots: buildCommitSnapshotPair,
    buildMergeBaseline: buildMergeBaselineSnapshot,
    inspectRepository,
    async baselineForEmptyChange(git, signal) {
      if (git.selectedComparison !== undefined)
        return git.selectedComparison.baselineCommit === null ? null : "HEAD";
      return (
        await git.tryRun(
          ["rev-parse", "--verify", "HEAD"],
          signal === undefined ? {} : { signal },
        )
      ).exitCode === 0
        ? "HEAD"
        : null;
    },
    adapters: DEFAULT_CHECK_ADAPTERS,
    clock: () => performance.now(),
  };

function appliedPathExclusionsForConfig(
  changeSet: ChangeSet,
  policyForFile: FilePolicyResolver,
): readonly PathExclusion[] {
  const seen = new Set<string>();
  const matches: PathExclusion[] = [];
  if (policyForFile.pathExclusionsForPath === undefined) {
    return matches;
  }

  for (const file of changeSet.files.values()) {
    const pathsToCheck: [string, "target" | "baseline"][] = [
      [file.path, "target"],
      ...(file.previousPath === undefined || file.status !== "renamed"
        ? []
        : [[file.previousPath, "baseline"] as [string, "baseline"]]),
    ];
    for (const [path, side] of pathsToCheck) {
      for (const exclusion of policyForFile.pathExclusionsForPath(path, side)) {
        const signature = JSON.stringify(exclusion);
        if (seen.has(signature)) continue;
        seen.add(signature);
        matches.push(exclusion);
      }
    }
  }

  return Object.freeze(matches);
}

export interface AnalysisSessionState {
  phase: ActiveScanPhase;
  source: ScanSourceIdentity;
  changedFileCount: number | null;
  changeSummary?: ChangeSummary;
  changedPaths?: readonly string[];
  partlyStagedPaths?: readonly string[];
  pythonCoverageNotice?: { readonly fileCount: number };
  configuredPathExclusions: readonly PathExclusion[];
  appliedPathExclusions: readonly PathExclusion[];
}
interface PreparedSource {
  readonly config: ResolvedConfig;
  readonly git: GitClient;
  readonly signal: AbortSignal;
  readonly changeSet: ChangeSet;
}
export type AnalysisSession =
  | (PreparedSource & { readonly kind: "empty" })
  | (PreparedSource & {
      readonly kind: "unsupported";
      readonly failures: readonly ScanFailureInput[];
    })
  | (PreparedSource & {
      readonly kind: "analyzed";
      readonly executions: readonly CheckExecutionResult[];
      readonly targetInspection: RepositoryInspection;
    });

export interface AnalysisSessionOptions {
  mergeComparison?: boolean;
  diagnosticMessages?: "contextual" | "source-free";
  /** Internal transfer from merge preflight; this session owns its cleanup. */
  selectedComparison?: SelectedIndexComparison;
  executor?: AnalyzerExecutor;
  repositoryRoot: string;
  /** The captured index holds working-tree changes; affects labels only. */
  workingTree?: boolean;
  baseRef?: string;
  configPath?: string;
  timeout?: string;
  noTimeout?: boolean;
  signal?: AbortSignal;
  onEvent?: (event: ScanEvent) => void;
  onTimingScope?: (scope: string, maxAge: string) => Promise<void>;
  showColdScanReference?: boolean;
  onConfiguration?: (config: ResolvedConfig) => void;
  /** Fix previews have no public baseline and preserve their empty-index fast path. */
  resolveEmptyBaseline?: boolean;
  preflightCheckIds?: readonly CheckId[];
  /** Invocation-only consent for project Prettier; never tracked configuration. */
  projectPrettierTrust?: boolean;
  dependencies?: AnalysisSessionDependencies;
  dispatchOptions?: () => DispatchOptions;
}
export interface AnalysisCleanupFailure {
  readonly temporaryPath?: ValidatedSnapshotPath;
}
export type AnalysisSessionOutcome<T> = {
  readonly state: AnalysisSessionState;
  readonly cleanupFailure?: AnalysisCleanupFailure;
} & (
  | { readonly completed: true; readonly value: T }
  | { readonly completed: false; readonly error: unknown }
);

function safeCleanupFailure(path: string | undefined): AnalysisCleanupFailure {
  try {
    return { temporaryPath: validateReportableSnapshotPath(path ?? "") };
  } catch {
    return {};
  }
}

type BaseComparison = Awaited<ReturnType<typeof resolveBaseComparison>>;

type SessionCompletion<T> =
  { completed: true; value: T } | { completed: false; error: unknown };

interface SessionResources {
  snapshots: SnapshotPair | undefined;
  selectedComparison: SelectedIndexComparison | undefined;
  executor: AnalyzerExecutor | undefined;
  execution: AnalyzerExecutionSession | undefined;
  executionCleanupProved: boolean;
  cleanupFailure: AnalysisCleanupFailure | undefined;
}

interface SessionRun {
  readonly options: AnalysisSessionOptions;
  readonly dependencies: AnalysisSessionDependencies;
  readonly signal: AbortSignal;
  readonly state: AnalysisSessionState;
  readonly resources: SessionResources;
  readonly announcePhase: (phase: ScanPhase) => void;
  readonly enterPhase: (phase: ActiveScanPhase) => void;
}

interface AnalyzeInput {
  readonly git: GitClient;
  readonly config: ResolvedConfig;
  readonly policyForFile: FilePolicyResolver;
  readonly snapshots: SnapshotPair;
  readonly changeSet: ChangeSet;
}

const FILE_LOCAL_CHECKS: ReadonlySet<string> = checksWhere(
  ({ unit }) => unit === "file",
);

function initialSessionState(
  options: AnalysisSessionOptions,
): AnalysisSessionState {
  const requestedBase = safeRequestedBase(options.baseRef);
  return {
    phase: "configuration",
    source:
      options.baseRef === undefined
        ? indexSourceIdentity(options.workingTree, null)
        : {
            mode: "base",
            baseline: null,
            target: null,
            ...(requestedBase === undefined ? {} : { requestedBase }),
          },
    changedFileCount: null,
    configuredPathExclusions: [],
    appliedPathExclusions: [],
  };
}

async function bootstrapGitClient(run: SessionRun): Promise<GitClient> {
  const { options, dependencies, resources } = run;
  const bootstrapResourcePolicy = bootstrapGitPolicy(options);
  let bootstrapGit = dependencies.createGitClient(options.repositoryRoot, {
    resourcePolicy: bootstrapResourcePolicy,
  });
  if (
    options.baseRef === undefined &&
    resources.selectedComparison === undefined &&
    dependencies.captureIndexComparison !== undefined
  ) {
    resources.selectedComparison = await dependencies.captureIndexComparison(
      bootstrapGit,
      options.signal,
    );
  }
  if (resources.selectedComparison !== undefined)
    bootstrapGit = resources.selectedComparison.bind(bootstrapGit);
  return bootstrapGit;
}

function withDiagnosticPolicy(
  config: ResolvedConfig,
  options: AnalysisSessionOptions,
): ResolvedConfig {
  if (options.diagnosticMessages === undefined) return config;
  if (!["contextual", "source-free"].includes(options.diagnosticMessages))
    throw new TypeError("Invalid diagnostic message policy");
  return Object.freeze({
    ...config,
    reporting: Object.freeze({
      ...config.reporting,
      diagnosticMessages: options.diagnosticMessages,
    }),
  });
}

async function loadSessionConfig(
  run: SessionRun,
  bootstrapGit: GitClient,
): Promise<{
  readonly config: ResolvedConfig;
  readonly baseComparison: BaseComparison | undefined;
}> {
  const { options, dependencies, state } = run;
  if (options.baseRef === undefined) {
    const config = await dependencies.loadIndexConfig(
      options.repositoryRoot,
      bootstrapGit,
      options.configPath,
      options.signal,
    );
    return {
      config: withDiagnosticPolicy(config, options),
      baseComparison: undefined,
    };
  }
  run.enterPhase("baseline-resolution");
  const baseComparison = await dependencies.resolveBaseComparison(
    bootstrapGit,
    options.baseRef,
    options.signal,
  );
  state.source = sanitizeScanSourceIdentity({
    mode: "base",
    baseline: baseComparison.baselineCommit,
    target: baseComparison.targetCommit,
    requestedBase: baseComparison.requestedBase,
  });
  run.enterPhase("configuration");
  const config = await dependencies.loadCommitConfig(
    options.repositoryRoot,
    bootstrapGit,
    baseComparison.targetCommit,
    options.configPath,
    options.signal,
  );
  return { config: withDiagnosticPolicy(config, options), baseComparison };
}

function createSessionGit(run: SessionRun, config: ResolvedConfig): GitClient {
  const { options, dependencies, resources } = run;
  const resourcePolicy = resolveScanResourcePolicy(config.resources, {
    ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
    ...(options.noTimeout ? { noTimeout: true } : {}),
  });
  options.onConfiguration?.(config);
  run.signal.throwIfAborted();
  run.enterPhase("change-discovery");
  const git = dependencies.createGitClient(options.repositoryRoot, {
    resourcePolicy,
    onSoftTimeout: () =>
      options.onEvent?.({
        type: "git-soft-timeout",
        checkId: "zedbee",
        target: ".",
        timestamp: dependencies.clock(),
      }),
  });
  return resources.selectedComparison === undefined
    ? git
    : resources.selectedComparison.bind(git);
}

function usesSplitChangeDiscovery(
  dependencies: AnalysisSessionDependencies,
  baseComparison: BaseComparison | undefined,
): boolean {
  return baseComparison === undefined
    ? dependencies.discoverIndexChangeSet !== undefined &&
        dependencies.addIndexLineRanges !== undefined
    : dependencies.discoverCommitChangeSet !== undefined &&
        dependencies.addCommitLineRanges !== undefined;
}

function readSessionChangeSet(
  run: SessionRun,
  git: GitClient,
  baseComparison: BaseComparison | undefined,
  split: boolean,
): Promise<ChangeSet> {
  const { options, dependencies } = run;
  if (baseComparison === undefined) {
    return split
      ? dependencies.discoverIndexChangeSet!(git, options.signal)
      : dependencies.readIndexChangeSet(git, options.signal);
  }
  return split
    ? dependencies.discoverCommitChangeSet!(
        git,
        baseComparison.baselineCommit,
        baseComparison.targetCommit,
        options.signal,
      )
    : dependencies.readCommitChangeSet(
        git,
        baseComparison.baselineCommit,
        baseComparison.targetCommit,
        options.signal,
      );
}

async function emptySession(
  run: SessionRun,
  git: GitClient,
  config: ResolvedConfig,
  changeSet: ChangeSet,
  baseComparison: BaseComparison | undefined,
): Promise<AnalysisSession> {
  const { options, dependencies, state } = run;
  if (baseComparison === undefined && options.resolveEmptyBaseline !== false) {
    run.enterPhase("baseline-resolution");
    state.source = indexSourceIdentity(
      options.workingTree,
      await dependencies.baselineForEmptyChange(git, options.signal),
    );
  }
  return { kind: "empty", config, git, signal: run.signal, changeSet };
}

async function buildSessionSnapshots(
  run: SessionRun,
  git: GitClient,
  baseComparison: BaseComparison | undefined,
): Promise<SnapshotPair> {
  const { options, dependencies, resources, state } = run;
  run.enterPhase("snapshot-construction");
  resources.snapshots =
    baseComparison === undefined
      ? await dependencies.buildIndexSnapshots(
          options.repositoryRoot,
          git,
          options.signal,
        )
      : await dependencies.buildCommitSnapshots(
          options.repositoryRoot,
          git,
          {
            baselineCommit: baseComparison.baselineCommit,
            targetCommit: baseComparison.targetCommit,
          },
          options.signal,
        );
  const snapshots = resources.snapshots;
  if (baseComparison === undefined) {
    state.source = indexSourceIdentity(
      options.workingTree,
      snapshots.baselineRef,
    );
  }
  return snapshots;
}

async function addSplitLineRanges(
  run: SessionRun,
  git: GitClient,
  changeSet: ChangeSet,
  snapshots: SnapshotPair,
  baseComparison: BaseComparison | undefined,
): Promise<ChangeSet> {
  const { options, dependencies } = run;
  run.enterPhase("change-discovery");
  const excludedPaths = new Set(
    snapshots.unsupportedEntries.map((entry) => entry.path),
  );
  for (const path of snapshots.symlinkPaths ?? []) excludedPaths.add(path);
  const baselineUnsupportedPaths = new Set(
    (snapshots.baselineUnsupportedEntries ?? []).map((entry) => entry.path),
  );
  for (const path of snapshots.baselineSymlinkPaths ?? []) {
    baselineUnsupportedPaths.add(path);
  }
  const wholeFilePaths = [...changeSet.files.values()]
    .filter((file) => {
      const baselinePath = file.previousPath ?? file.path;
      return (
        file.status !== "deleted" &&
        !excludedPaths.has(file.path) &&
        baselineUnsupportedPaths.has(baselinePath)
      );
    })
    .map((file) => file.path);
  for (const path of wholeFilePaths) excludedPaths.add(path);
  const ranged =
    baseComparison === undefined
      ? await dependencies.addIndexLineRanges!(git, changeSet, excludedPaths, {
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        })
      : await dependencies.addCommitLineRanges!(git, changeSet, excludedPaths, {
          baselineCommit: baseComparison.baselineCommit,
          targetCommit: baseComparison.targetCommit,
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        });
  if (wholeFilePaths.length === 0) return ranged;
  const limit = pLimit(8);
  const counts = await joinSnapshotReaders(
    wholeFilePaths.map((path) =>
      limit(() =>
        countSnapshotFileLines(snapshots.targetDir, path, options.signal),
      ),
    ),
  );
  const lineCounts = new Map<string, number>();
  for (const [index, path] of wholeFilePaths.entries()) {
    const count = counts[index];
    if (count !== undefined) lineCounts.set(path, count);
  }
  return addWholeFileLineRanges(ranged, lineCounts);
}

function inspectSnapshots(run: SessionRun, snapshots: SnapshotPair) {
  const { dependencies, signal, state } = run;
  state.phase = "baseline-inspection";
  run.announcePhase("project-inspection");
  return settleSnapshotWork(
    () => dependencies.inspectRepository(snapshots.baselineDir),
    () => dependencies.inspectRepository(snapshots.targetDir),
    {
      signal,
      onFailure(side) {
        state.phase =
          side === "baseline" ? "baseline-inspection" : "target-inspection";
      },
    },
  );
}

function buildDispatchContext(
  run: SessionRun,
  input: AnalyzeInput,
  baselineInspection: RepositoryInspection,
  targetInspection: RepositoryInspection,
) {
  const { options, state, signal } = run;
  return {
    ...(state.source.mode === "base" ? { baseComparison: true } : {}),
    ...(options.mergeComparison === true ? { mergeComparison: true } : {}),
    repositoryRoot: options.repositoryRoot,
    changeSet: input.changeSet,
    config: input.config,
    snapshots: input.snapshots,
    baselineInspection,
    targetInspection,
    signal,
    policyForFile: input.policyForFile,
    ...(options.projectPrettierTrust === true
      ? { projectPrettierTrust: true }
      : {}),
  };
}

type SessionDispatchContext = ReturnType<typeof buildDispatchContext>;

function fileLocalChecks(
  prepared: PreparedCheckDispatch | undefined,
): readonly CheckId[] | undefined {
  if (
    prepared === undefined ||
    !prepared.scheduledTargets
      .filter(
        ({ target }) =>
          !(target.kind === "repository" && target.id === PYTHON_TARGET_ID),
      )
      .every(({ checkId }) => FILE_LOCAL_CHECKS.has(checkId))
  )
    return undefined;
  return [
    ...new Set(
      prepared.scheduledTargets
        .filter(
          ({ target }) =>
            !(target.kind === "repository" && target.id === PYTHON_TARGET_ID),
        )
        .map(({ checkId }) => checkId)
        .filter(isCheckId),
    ),
  ];
}

async function entryCaptureInputs(
  run: SessionRun,
  dispatchContext: SessionDispatchContext,
  prepared: PreparedCheckDispatch | undefined,
): Promise<readonly (readonly string[])[]> {
  if (!prepared?.scheduledTargets.some(({ checkId }) => checkId === "deadCode"))
    return [[], []];
  const { repositoryRoot } = run.options;
  const { config } = dispatchContext;
  return joinSnapshotReaders(
    [dispatchContext.baselineInspection, dispatchContext.targetInspection].map(
      async (inspection, side) => {
        const entries = await snapshotEntryPoints(
          inspection,
          config,
          repositoryRoot,
          side === 0,
        ).catch(() => []); // The adapter reports unsupported policy per check.

        return [
          deadCodePolicyPath(repositoryRoot, config),
          ...(
            await joinSnapshotReaders(
              inspection.workspaces.map((workspace) =>
                viteInputPathsForInspection(inspection, workspace, entries),
              ),
            )
          ).flat(),
        ];
      },
    ),
  );
}

function allSourcePaths(
  inspection: RepositoryInspection,
  entryInputs: readonly string[],
): string[] {
  return [
    ...new Set([
      ...inspection.workspaces.flatMap((workspace) => workspace.sourceFiles),
      ...entryInputs,
    ]),
  ];
}

function localSourcePaths(
  dispatchContext: SessionDispatchContext,
  inspection: RepositoryInspection,
  localChecks: readonly CheckId[],
  snapshotSide: "baseline" | "target",
): string[] {
  const sources = inspection.workspaces.flatMap(
    (workspace) => workspace.sourceFiles,
  );
  const sourceSet = new Set(sources);
  return [
    ...new Set(
      localChecks.flatMap((checkId) => {
        const comparison = projectWorkspaceComparison(dispatchContext, checkId);
        const changed = [
          ...selectedChangedPaths(
            {
              ...comparison,
              target: {
                id: ".",
                kind: "repository",
                relativeRoot: ".",
              },
            },
            checkId,
            snapshotSide,
          ),
        ];
        if (checkId === "secrets") return changed;
        return [
          ...changed.filter(
            (path) => MANAGED_SOURCE_PATH.test(path) && sourceSet.has(path),
          ),
          ...sources.filter((path) => {
            const policy = comparison.policyForFile(
              checkId,
              path,
              snapshotSide,
            );
            return policy.severity !== "off" && policy.when === "always";
          }),
        ];
      }),
    ),
  ];
}

async function openSessionExecution(
  run: SessionRun,
  dispatchContext: SessionDispatchContext,
  prepared: PreparedCheckDispatch | undefined,
): Promise<void> {
  const { options, resources } = run;
  run.announcePhase("source-capture");
  options.executor?.prepare?.();
  const executor =
    options.executor ??
    createLocalAnalyzerExecutor({ concurrency: analyzerWorkerCount() });
  resources.executor = executor;
  resources.executionCleanupProved = false;
  const localChecks = fileLocalChecks(prepared);
  const entryInputs = await entryCaptureInputs(run, dispatchContext, prepared);
  resources.execution = await executor.openSession({
    sourceSelections: [
      dispatchContext.baselineInspection,
      dispatchContext.targetInspection,
    ].map((inspection, side) => ({
      snapshotRoot: inspection.snapshotRoot,
      paths:
        localChecks === undefined
          ? allSourcePaths(inspection, entryInputs[side] ?? [])
          : localSourcePaths(
              dispatchContext,
              inspection,
              localChecks,
              side === 0 ? "baseline" : "target",
            ),
    })),
  });
}

async function analyzeSession(
  run: SessionRun,
  input: AnalyzeInput,
): Promise<AnalysisSession> {
  const { options, dependencies, signal } = run;
  signal.throwIfAborted();
  const [baselineInspection, targetInspection] = await inspectSnapshots(
    run,
    input.snapshots,
  );
  signal.throwIfAborted();
  const dispatchContext = buildDispatchContext(
    run,
    input,
    baselineInspection,
    targetInspection,
  );
  const dispatchOptions = options.dispatchOptions?.();
  const pythonPaths = pythonChangedPaths(input.changeSet, "target");
  const eligible =
    dependencies.adapters === DEFAULT_CHECK_ADAPTERS &&
    dependencies.dispatch === undefined &&
    pythonPaths.length > 0;
  const installation = eligible
    ? await discoverPythonInstallation(options.repositoryRoot)
    : { status: "absent" as const };
  if (eligible && installation.status === "absent") {
    const count = new Set(
      pythonPaths.filter((path) =>
        PYTHON_CHECKS.some((checkId) => {
          const policy = dispatchContext.policyForFile(checkId, path, "target");
          return (
            policy.severity !== "off" &&
            (checkId !== "formatting" ||
              dispatchContext.policyForFile("formatting", path, "target")
                .engine !== "project")
          );
        }),
      ),
    ).size;
    if (count > 0) run.state.pythonCoverageNotice = { fileCount: count };
  }
  const pythonAdapters =
    installation.status === "available"
      ? createPythonAdapters(createPythonAnalysis(installation))
      : installation.status === "broken"
        ? createPythonAdapters(async () => {
            throw new CheckIncompleteError({
              code: "PYTHON_INSTALLATION_INCOMPLETE",
              message: "The Python runtime installation is incomplete.",
              remediation: installation.reason,
            });
          })
        : [];
  const adapters = pythonAdapters.length
    ? [...dependencies.adapters, ...pythonAdapters]
    : dependencies.adapters;
  try {
    run.state.phase = "dispatch";
    const dispatchOverride = dependencies.dispatch;
    const prepared =
      dispatchOverride === undefined
        ? await prepareCheckDispatch(adapters, dispatchContext, dispatchOptions)
        : undefined;
    if (
      prepared !== undefined &&
      options.onTimingScope !== undefined &&
      !options.mergeComparison &&
      options.baseRef === undefined &&
      input.changeSet.files.size <= 100
    ) {
      try {
        const numstat = await input.git.run(
          [
            "diff",
            "--cached",
            "--numstat",
            "-z",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            ...(input.git.selectedComparison === undefined
              ? []
              : [input.git.selectedComparison.diffBase]),
          ],
          {
            maxOutputBytes: LIMITS.git.indexQueryBytes,
            ...(signal === undefined ? {} : { signal }),
          },
        );
        const lineCounts = stagedLineCounts(numstat.stdout);
        if (lineCounts !== undefined)
          await options.onTimingScope(
            scanTimingScope({
              policy: input.config,
              files: [...input.changeSet.files.values()],
              checks: prepared.scheduledTargets,
              workspaceSizes: targetInspection.workspaces.map(
                (workspace) => workspace.sourceFiles.length,
              ),
              lineCounts,
            }),
            input.config.reporting.temporaryReportMaxAge,
          );
      } catch {
        // Timing history is advisory.
      }
    }
    if (
      prepared === undefined ||
      prepared.scheduledTargets.some(
        ({ target }) =>
          !(target.kind === "repository" && target.id === PYTHON_TARGET_ID),
      )
    )
      await openSessionExecution(run, dispatchContext, prepared);
    run.enterPhase("dispatch");
    const dispatch = () =>
      prepared === undefined
        ? dispatchOverride!(adapters, dispatchContext, dispatchOptions)
        : executePreparedCheckDispatch(prepared);
    const execution = run.resources.execution;
    const executions = await (execution === undefined
      ? dispatch()
      : withAnalyzerExecutionSession(execution, dispatch));
    signal.throwIfAborted();
    return {
      kind: "analyzed",
      config: input.config,
      git: input.git,
      signal,
      changeSet: input.changeSet,
      executions,
      targetInspection,
    };
  } finally {
    if (installation.status === "available") await installation.cleanup();
  }
}

async function prepareSession(run: SessionRun): Promise<AnalysisSession> {
  const { options, dependencies, signal, state } = run;
  signal.throwIfAborted();
  run.enterPhase("configuration");
  const bootstrapGit = await bootstrapGitClient(run);
  const { config, baseComparison } = await loadSessionConfig(run, bootstrapGit);
  state.configuredPathExclusions = config.pathExclusions;
  const git = createSessionGit(run, config);
  const split = usesSplitChangeDiscovery(dependencies, baseComparison);
  const changeSet = await readSessionChangeSet(run, git, baseComparison, split);
  const policyForFile = createFilePolicyResolver(config, changeSet);
  state.appliedPathExclusions = appliedPathExclusionsForConfig(
    changeSet,
    policyForFile,
  );
  state.changedFileCount = changeSet.files.size;
  state.changeSummary = summarizeChanges(changeSet);
  if (state.source.mode === "base")
    state.changedPaths = [...changeSet.files.values()]
      .map(({ path }) => path)
      .sort()
      .slice(0, 10);
  if (state.source.mode === "index" && !changeSet.isEmpty) {
    try {
      const paths = await readPartlyStagedPaths(git, changeSet, signal);
      if (paths.length > 0) state.partlyStagedPaths = paths;
    } catch {
      // An optional working-tree notice must not change the scan outcome.
    }
  }
  signal.throwIfAborted();
  if (changeSet.isEmpty) {
    return emptySession(run, git, config, changeSet, baseComparison);
  }
  if (
    options.showColdScanReference === true &&
    !options.mergeComparison &&
    options.baseRef === undefined
  ) {
    try {
      const workload = await detectColdScanWorkload(
        git,
        changeSet,
        policyForFile,
        signal,
        config.resources.gitOutputLimitBytes ?? LIMITS.git.workloadBytes,
      );
      if (workload !== undefined)
        options.onEvent?.({
          type: "scan-cold-reference",
          workload,
          checkId: "zedbee",
          target: ".",
          timestamp: dependencies.clock(),
        });
    } catch {
      // Advisory progress cannot change analysis.
    }
  }
  const snapshots = await buildSessionSnapshots(run, git, baseComparison);
  signal.throwIfAborted();
  const failures = unsupportedEntryFailures(
    snapshots.unsupportedEntries,
    new Set(changeSet.files.keys()),
    policyForFile,
    state.source.mode,
    options.preflightCheckIds,
  );
  if (failures.length > 0) {
    return { kind: "unsupported", config, git, signal, changeSet, failures };
  }
  return analyzeSession(run, {
    git,
    config,
    policyForFile,
    snapshots,
    changeSet: split
      ? await addSplitLineRanges(run, git, changeSet, snapshots, baseComparison)
      : changeSet,
  });
}

function failedCompletion(
  resources: SessionResources,
  caught: unknown,
): { completed: false; error: unknown } {
  let error = caught;
  if (error instanceof SelectedIndexCleanupError) {
    resources.cleanupFailure = safeCleanupFailure(undefined);
    error = error.originalError;
  }
  if (error instanceof SnapshotConstructionCleanupError) {
    resources.cleanupFailure = safeCleanupFailure(error.temporaryPath);
    return { completed: false, error: error.constructionError };
  }
  return { completed: false, error };
}

async function closeSessionExecution(
  resources: SessionResources,
  ownsExecutor: boolean,
): Promise<void> {
  try {
    if (resources.execution !== undefined) {
      await resources.execution.close();
      resources.executionCleanupProved = true;
    }
  } catch {
    resources.executionCleanupProved = false;
  }
  if (resources.executor !== undefined && ownsExecutor) {
    try {
      await resources.executor.close();
      // Local executor close also proves cleanup after a failed open.
      if (resources.execution === undefined)
        resources.executionCleanupProved = true;
    } catch {
      resources.executionCleanupProved = false;
    }
  }
}

async function cleanupSessionSnapshots(
  resources: SessionResources,
): Promise<void> {
  const { snapshots } = resources;
  try {
    if (!resources.executionCleanupProved)
      throw new Error("Unproved execution cleanup");
    await snapshots?.cleanup();
  } catch {
    resources.cleanupFailure = safeCleanupFailure(
      snapshots === undefined
        ? undefined
        : dirname(
            resources.executionCleanupProved
              ? snapshots.baselineDir
              : snapshots.targetDir,
          ),
    );
  }
}

async function releaseSessionResources(run: SessionRun): Promise<void> {
  const { options, resources } = run;
  if (
    resources.execution !== undefined ||
    resources.executor !== undefined ||
    resources.snapshots !== undefined
  ) {
    run.announcePhase("cleanup");
  }
  await closeSessionExecution(resources, options.executor === undefined);
  await cleanupSessionSnapshots(resources);
  try {
    await resources.selectedComparison?.cleanup();
  } catch {
    resources.cleanupFailure ??= safeCleanupFailure(undefined);
  }
}

/** A fresh, callback-scoped analysis. Workers settle before this owner removes snapshots. */
export async function withAnalysisSession<T>(
  options: AnalysisSessionOptions,
  consume: (
    session: AnalysisSession,
    state: AnalysisSessionState,
  ) => Promise<T>,
): Promise<AnalysisSessionOutcome<T>> {
  const dependencies =
    options.dependencies ?? DEFAULT_ANALYSIS_SESSION_DEPENDENCIES;
  const signal = options.signal ?? new AbortController().signal;
  const state = initialSessionState(options);
  const announcePhase = (phase: ScanPhase) => {
    announceScanPhase(options.onEvent, phase, () => dependencies.clock());
  };
  const run: SessionRun = {
    options,
    dependencies,
    signal,
    state,
    resources: {
      snapshots: undefined,
      selectedComparison: options.selectedComparison,
      executor: undefined,
      execution: undefined,
      executionCleanupProved: true,
      cleanupFailure: undefined,
    },
    announcePhase,
    enterPhase: (phase: ActiveScanPhase) => {
      state.phase = phase;
      announcePhase(phase);
    },
  };
  let completion: SessionCompletion<T>;
  try {
    const session = await prepareSession(run);
    if (session.kind === "analyzed") run.enterPhase("policy-evaluation");
    const execution = run.resources.execution;
    completion = {
      completed: true,
      value: await (execution === undefined
        ? consume(session, state)
        : withAnalyzerExecutionSession(execution, () =>
            consume(session, state),
          )),
    };
  } catch (error) {
    completion = failedCompletion(run.resources, error);
  }
  await releaseSessionResources(run);
  if (completion.completed && signal.aborted) {
    completion = { completed: false, error: signal.reason };
  }
  const { cleanupFailure } = run.resources;
  return {
    ...completion,
    state,
    ...(cleanupFailure === undefined ? {} : { cleanupFailure }),
  };
}
