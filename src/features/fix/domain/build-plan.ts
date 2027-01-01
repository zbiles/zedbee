import type { AnalyzerExecutor } from "../../check-workers/index.js";
import { AnalysisSessionCleanupError } from "../../../core/git/snapshot/cleanup-failure.js";
import {
  DEFAULT_CHECK_ADAPTERS,
  type dispatchChecks,
} from "../../check-engine/index.js";
import { defined } from "../../../shared/defined.js";
import type {
  CheckAdapter,
  CheckExecutionResult,
} from "../../../core/checks/contract/adapter.js";
import { addFormattingForExactCandidates } from "../../formatting/index.js";
import type { CheckFixCandidate } from "../../../core/checks/contract/fix-candidate.js";
import {
  FIXABLE_CHECK_IDS,
  type FixableCheckId,
} from "../../../core/catalog/fixable-checks.js";
import { loadConfigFromIndex } from "../../../core/configuration/git-config.js";
import { parseTemporaryReportMaxAge } from "../../../core/configuration/report-age.js";
import type { ResolvedConfig } from "../../../core/configuration/resolved-config.js";
import type { ChangeSet } from "../../../core/git/change-set.js";
import { GitClient } from "../../../core/git/client.js";
import { readStagedChangeSet } from "../../../core/git/read-change-set.js";
import { buildSnapshotPair } from "../../../core/git/snapshot/build.js";
import type { SnapshotPair } from "../../../core/git/snapshot/pair.js";
import { inspectRepository } from "../../../core/project/inspect-repository.js";
import type { RepositoryInspection } from "../../../core/project/types.js";
import {
  phaseFailure,
  withAnalysisSession,
  type PolicyDecision,
  evaluatePolicy,
  type AnalysisSessionDependencies,
  DEFAULT_ANALYSIS_SESSION_DEPENDENCIES,
  type AnalysisSession,
  type AnalysisSessionState,
} from "../../analysis/index.js";
import { freezeResult } from "../../../shared/freeze-result.js";
import { readonlyMap } from "../../../shared/immutable-map.js";
import { planCandidates } from "./plan-candidates.js";
import { createPublicPlan, planChecks } from "./public-plan.js";
import { FixPlanFailedError } from "../contract/plan-failure.js";
import type { PreparedFixPlan } from "../contract/types.js";
import {
  type WorkingPreviewDependencies,
  changedWorkingFiles,
  workingFilePreviews,
} from "../data/working-preview.js";

export interface BuildFixPlanDependencies extends WorkingPreviewDependencies {
  captureIndexComparison?: AnalysisSessionDependencies["captureIndexComparison"];
  loadConfig(
    repositoryRoot: string,
    git: GitClient,
    configPath?: string,
    signal?: AbortSignal,
  ): Promise<ResolvedConfig>;
  createGitClient(
    repositoryRoot: string,
    options?: ConstructorParameters<typeof GitClient>[1],
  ): GitClient;
  readChangeSet(git: GitClient, signal?: AbortSignal): Promise<ChangeSet>;
  discoverChangeSet?: AnalysisSessionDependencies["discoverIndexChangeSet"];
  addLineRanges?: AnalysisSessionDependencies["addIndexLineRanges"];
  buildSnapshots(
    repositoryRoot: string,
    git: GitClient,
    signal?: AbortSignal,
  ): Promise<SnapshotPair>;
  inspectRepository(snapshotRoot: string): Promise<RepositoryInspection>;
  dispatch?: typeof dispatchChecks | undefined;
  evaluate(
    results: readonly CheckExecutionResult[],
    config: ResolvedConfig,
  ): PolicyDecision;
  adapters: readonly CheckAdapter[];
}

interface BuildFixPlanOptions {
  readonly executor?: AnalyzerExecutor;
  readonly repositoryRoot: string;
  readonly configPath?: string;
  readonly selectedChecks?: readonly FixableCheckId[];
  readonly signal?: AbortSignal;
  /** Invocation-only consent for project Prettier execution. */
  readonly projectPrettierTrust?: boolean;
  readonly dependencies?: BuildFixPlanDependencies;
}

export class FixPlanCleanupError extends AnalysisSessionCleanupError {
  constructor(
    ...args: ConstructorParameters<typeof AnalysisSessionCleanupError>
  ) {
    super(...args);
    this.name = "FixPlanCleanupError";
  }
}

const DEFAULT_DEPENDENCIES: BuildFixPlanDependencies = {
  captureIndexComparison:
    DEFAULT_ANALYSIS_SESSION_DEPENDENCIES.captureIndexComparison,
  loadConfig: loadConfigFromIndex,
  createGitClient: (repositoryRoot, options) =>
    new GitClient(repositoryRoot, options),
  readChangeSet: readStagedChangeSet,
  discoverChangeSet:
    DEFAULT_ANALYSIS_SESSION_DEPENDENCIES.discoverIndexChangeSet,
  addLineRanges: DEFAULT_ANALYSIS_SESSION_DEPENDENCIES.addIndexLineRanges,
  buildSnapshots: buildSnapshotPair,
  inspectRepository,
  evaluate: evaluatePolicy,
  adapters: DEFAULT_CHECK_ADAPTERS,
  changedWorkingFiles,
};

function selectedChecks(
  input: readonly FixableCheckId[] | undefined,
): readonly FixableCheckId[] {
  const selected = input === undefined ? FIXABLE_CHECK_IDS : input;
  if (!selected.every((checkId) => FIXABLE_CHECK_IDS.includes(checkId))) {
    throw new TypeError("Expected a supported managed fix check selector.");
  }
  return Object.freeze([...new Set(selected)]);
}

function selectedAdapters(
  adapters: readonly CheckAdapter[],
  selected: ReadonlySet<FixableCheckId>,
): readonly CheckAdapter[] {
  return Object.freeze(
    adapters.filter(
      (adapter) =>
        FIXABLE_CHECK_IDS.includes(adapter.id as FixableCheckId) &&
        selected.has(adapter.id as FixableCheckId),
    ),
  );
}

function collectCandidates(
  executions: readonly CheckExecutionResult[],
  selected: ReadonlySet<FixableCheckId>,
): readonly CheckFixCandidate[] {
  const incompleteChecks = new Set(
    executions
      .filter((execution) => execution.result.status === "incomplete")
      .map((execution) => execution.result.checkId),
  );
  const candidates = executions.flatMap((execution) =>
    execution.result.status === "completed"
      ? (execution.fixCandidates ?? [])
      : [],
  );
  const filtered = candidates.filter(
    (candidate) =>
      selected.has(candidate.checkId) &&
      !incompleteChecks.has(candidate.checkId),
  );
  return Object.freeze(
    addFormattingForExactCandidates(filtered, selected, executions).filter(
      (candidate) => !incompleteChecks.has(candidate.checkId),
    ),
  );
}

/** Names the failed step. Cancellation and errors from planning keep theirs. */
function planFailure(
  error: unknown,
  { phase, source }: AnalysisSessionState,
  signal: AbortSignal | undefined,
): unknown {
  if (signal?.aborted === true || phase === "policy-evaluation") return error;
  if (error instanceof FixPlanFailedError) return error;
  return new FixPlanFailedError(
    [phaseFailure(error, phase, source.mode)],
    error,
  );
}

/** Map the existing experimental injection surface once at the session boundary. */
function sessionDependencies(
  dependencies: BuildFixPlanDependencies,
  selected: ReadonlySet<FixableCheckId>,
): AnalysisSessionDependencies {
  const {
    captureIndexComparison: _capture,
    discoverIndexChangeSet: _discover,
    addIndexLineRanges: _ranges,
    ...shared
  } = DEFAULT_ANALYSIS_SESSION_DEPENDENCIES;
  return {
    ...shared,
    ...defined({ captureIndexComparison: dependencies.captureIndexComparison }),
    createGitClient: dependencies.createGitClient,
    loadIndexConfig: dependencies.loadConfig,
    readIndexChangeSet: dependencies.readChangeSet,
    ...defined({
      discoverIndexChangeSet: dependencies.discoverChangeSet,
      addIndexLineRanges: dependencies.addLineRanges,
    }),
    buildIndexSnapshots: dependencies.buildSnapshots,
    inspectRepository: dependencies.inspectRepository,
    dispatch: dependencies.dispatch,
    adapters: selectedAdapters(dependencies.adapters, selected),
  };
}

interface PlanInput {
  readonly repositoryRoot: string;
  readonly selected: readonly FixableCheckId[];
  readonly dependencies: BuildFixPlanDependencies;
}

async function preparePlan(
  { repositoryRoot, selected, dependencies }: PlanInput,
  session: AnalysisSession,
): Promise<PreparedFixPlan> {
  const { config, git, signal } = session;
  if (session.kind === "unsupported")
    throw new FixPlanFailedError(session.failures);
  const hasStagedChanges = session.kind !== "empty";
  const executions = session.kind === "empty" ? [] : session.executions;
  let decision: PolicyDecision | undefined;
  let workingFiles: PreparedFixPlan["workingFiles"] = readonlyMap([]);
  let unreadable: ReadonlyMap<string, string> = new Map();
  let candidates: readonly CheckFixCandidate[] = [];
  if (session.kind === "analyzed") {
    decision = dependencies.evaluate(executions, config);
    signal.throwIfAborted();
    candidates = collectCandidates(executions, new Set(selected));
    const previews = await workingFilePreviews(repositoryRoot, candidates, {
      git,
      signal,
      dependencies,
    });
    workingFiles = previews.files;
    unreadable = previews.unreadable;
  }
  const planned = planCandidates(candidates, workingFiles, unreadable);
  return freezeResult({
    publicPlan: createPublicPlan({
      selected,
      items: planned.items,
      workingFiles,
      checks: planChecks(selected, executions, planned.items, hasStagedChanges),
      decision,
    }),
    hasStagedChanges,
    repositoryRoot,
    candidates: planned.candidates,
    workingFiles,
    temporaryReportMaxAgeMs: parseTemporaryReportMaxAge(
      config.reporting.temporaryReportMaxAge,
    ),
  });
}

export async function buildFixPlan(
  options: BuildFixPlanOptions,
): Promise<PreparedFixPlan> {
  const { repositoryRoot } = options;
  const dependencies = options.dependencies ?? DEFAULT_DEPENDENCIES;
  const selected = selectedChecks(options.selectedChecks);
  const outcome = await withAnalysisSession(
    {
      repositoryRoot,
      ...defined({
        executor: options.executor,
        configPath: options.configPath,
        signal: options.signal,
      }),
      ...(options.projectPrettierTrust === true
        ? { projectPrettierTrust: true }
        : {}),
      dependencies: sessionDependencies(dependencies, new Set(selected)),
      resolveEmptyBaseline: false,
      preflightCheckIds: selected,
      dispatchOptions: () => ({ collectFixes: true }),
    },
    (session) =>
      preparePlan({ repositoryRoot, selected, dependencies }, session),
  );
  if (outcome.cleanupFailure !== undefined) {
    throw new FixPlanCleanupError(
      outcome.cleanupFailure.temporaryPath,
      outcome.completed
        ? undefined
        : {
            cause: outcome.error,
            primaryFailure: phaseFailure(
              outcome.error,
              outcome.state.phase,
              outcome.state.source.mode,
            ),
          },
    );
  }
  if (!outcome.completed)
    throw planFailure(outcome.error, outcome.state, options.signal);
  return outcome.value;
}
