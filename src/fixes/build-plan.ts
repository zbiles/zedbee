import type {
  CheckAdapter,
  CheckExecutionResult,
} from "../checks/contract/adapter.js";
import { DEFAULT_CHECK_ADAPTERS } from "../checks/contract/descriptors.js";
import type { dispatchChecks } from "../checks/dispatch/dispatcher.js";
import { addFormattingForExactCandidates } from "../checks/prettier/fix-provider.js";
import {
  type CheckFixCandidate,
  FIXABLE_CHECK_IDS,
  type FixableCheckId,
} from "../checks/results/fix-candidate.js";
import type { AnalyzerExecutor } from "../checks/runner/executor.js";
import { loadConfigFromIndex } from "../configuration/git-config.js";
import { parseTemporaryReportMaxAge } from "../configuration/report-age.js";
import type { ResolvedConfig } from "../configuration/resolved-config.js";
import type { ChangeSet } from "../git/change-set.js";
import { GitClient } from "../git/client.js";
import { readStagedChangeSet } from "../git/read-change-set.js";
import { buildSnapshotPair } from "../git/snapshot/build.js";
import type { SnapshotPair } from "../git/snapshot/pair.js";
import { inspectRepository } from "../project/inspect-repository.js";
import type { RepositoryInspection } from "../project/types.js";
import { phaseFailure } from "../scan/analysis-failure.js";
import { withAnalysisSession } from "../scan/analysis-session.js";
import { AnalysisSessionCleanupError } from "../scan/cleanup-failure.js";
import { type PolicyDecision, evaluatePolicy } from "../scan/policy.js";
import {
  type AnalysisSessionDependencies,
  DEFAULT_ANALYSIS_SESSION_DEPENDENCIES,
} from "../scan/session/dependencies.js";
import type { AnalysisSession } from "../scan/session/types.js";
import { freezeResult } from "../shared/freeze-result.js";
import { readonlyMap } from "../shared/immutable-map.js";
import { planCandidates } from "./plan-candidates.js";
import { createPublicPlan, planChecks } from "./public-plan.js";
import type { PreparedFixPlan } from "./types.js";
import {
  type WorkingPreviewDependencies,
  changedWorkingFiles,
  workingFilePreviews,
} from "./working-preview.js";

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

export interface BuildFixPlanOptions {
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

function unsupportedInputError(): Error {
  return new Error(
    "Zedbee cannot build a fix plan for unsupported staged input.",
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
    ...(dependencies.captureIndexComparison === undefined
      ? {}
      : { captureIndexComparison: dependencies.captureIndexComparison }),
    createGitClient: dependencies.createGitClient,
    loadIndexConfig: dependencies.loadConfig,
    readIndexChangeSet: dependencies.readChangeSet,
    ...(dependencies.discoverChangeSet === undefined
      ? {}
      : { discoverIndexChangeSet: dependencies.discoverChangeSet }),
    ...(dependencies.addLineRanges === undefined
      ? {}
      : { addIndexLineRanges: dependencies.addLineRanges }),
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
  if (session.kind === "unsupported") throw unsupportedInputError();
  const executions = session.kind === "empty" ? [] : session.executions;
  let decision: PolicyDecision | undefined;
  let workingFiles: PreparedFixPlan["workingFiles"] = readonlyMap([]);
  let candidates: readonly CheckFixCandidate[] = [];
  if (session.kind === "analyzed") {
    decision = dependencies.evaluate(executions, config);
    signal.throwIfAborted();
    candidates = collectCandidates(executions, new Set(selected));
    workingFiles = await workingFilePreviews(repositoryRoot, candidates, {
      git,
      signal,
      dependencies,
    });
  }
  const planned = planCandidates(candidates, workingFiles);
  return freezeResult({
    publicPlan: createPublicPlan({
      selected,
      items: planned.items,
      workingFiles,
      checks: planChecks(selected, executions, planned.items),
      decision,
    }),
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
      ...(options.executor === undefined ? {} : { executor: options.executor }),
      ...(options.configPath === undefined
        ? {}
        : { configPath: options.configPath }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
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
  if (!outcome.completed) throw outcome.error;
  return outcome.value;
}
