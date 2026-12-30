import { UserDirectories } from "../settings/directories.js";
import { captureWorkingTreeComparison } from "../git/comparison/working-tree.js";
import { reportForComparisonRepairs } from "./comparison-repair.js";
import { localScanDiagnostics } from "../performance/local-scan-diagnostics.js";
import { ZEDBEE_VERSION } from "../shared/package-version.js";
import {
  withDiagnosticDetailSession,
  applyDiagnosticDetails,
} from "../checks/results/diagnostic-session.js";
import {
  ScanPerformanceRecorder,
  withScanPerformance,
  type ScanPerformanceSummary,
} from "../performance/scan-performance.js";
import { runMergeScan } from "./merge-scan.js";
import { freezeResult } from "../shared/freeze-result.js";
import type { SelectedIndexComparison } from "../git/comparison/selected.js";
import type { CheckExecutionResult } from "../checks/contract/adapter.js";
import type { AnalyzerExecutor } from "../checks/runner/executor.js";

export { DEFAULT_CHECK_ADAPTERS } from "../checks/contract/descriptors.js";
import type { DispatchOptions } from "../checks/dispatch/dispatcher.js";
import type { ScanEvent } from "../checks/dispatch/events.js";
import type { ResolvedConfig } from "../configuration/resolved-config.js";
import {
  summarizeConfiguration,
  type ConfigurationSummary,
} from "../configuration/summary.js";
import {
  PRECONFIGURATION_PRESENTATION_POLICY,
  type NetworkDisclosure,
  type ScanPresentationPolicy,
  type ScanReport,
} from "./report.js";
import { summarizeChecks } from "../findings/summarize.js";
import { evaluatePolicy, type PolicyDecision } from "./policy.js";
import {
  createIncompleteReport,
  withCleanupFailure,
  withUnreportableCleanupFailure,
  scanReportContextTail,
  type ScanReportContext,
} from "./incomplete-report.js";
import {
  type ReportingSurface,
  type SourceExcerptOverride,
  shouldIncludeSourceExcerpts,
  shouldPersistSourceExcerpts,
} from "./reporting-options.js";
import { enrichSourceExcerpts, omitSourceExcerpts } from "./source-excerpts.js";
import {
  ObservationCacheStore,
  type ObservationCache,
} from "../checks/cache/store.js";
import {
  withAnalysisSession,
  DEFAULT_ANALYSIS_SESSION_DEPENDENCIES,
  type AnalysisSessionDependencies,
  type AnalysisSessionState,
} from "./analysis-session.js";
import {
  phaseFailure,
  AnalysisSessionCleanupError,
  retainCleanupFailure,
} from "./analysis-failure.js";

export interface RunScanDependencies extends AnalysisSessionDependencies {
  evaluate(
    results: readonly CheckExecutionResult[],
    config: ResolvedConfig,
  ): PolicyDecision;
  now(): Date;
  createObservationCache?(): ObservationCache;
}

export interface RunScanOptions {
  /** Compare an in-progress merge against every parent; required is used by the merge hook. */
  merge?: "auto" | "required";
  mergeEnvironment?: Readonly<Record<string, string | undefined>>;
  /** Experimental: each scan owns a fresh session, never the supplied executor. */
  executor?: AnalyzerExecutor;
  repositoryRoot: string;
  /** Scan all current edits, staged or not, leaving the Git index unchanged. */
  workingTree?: boolean;
  baseRef?: string;
  configPath?: string;
  reportingSurface?: ReportingSurface;
  sourceExcerpts?: SourceExcerptOverride;
  diagnosticMessages?: "contextual" | "source-free";
  timeout?: string;
  noTimeout?: boolean;
  signal?: AbortSignal;
  onEvent?: (event: ScanEvent) => void;
  onTimingScope?: (scope: string, maxAge: string) => Promise<void>;
  showColdScanReference?: boolean;
  onPerformanceSummary?: (summary: ScanPerformanceSummary) => void;
  /** Observe the actual resolved index/target-commit policy without receiving settings. */
  onConfigurationSummary?: (summary: ConfigurationSummary) => void;
  dependencies?: RunScanDependencies;
  cache?: ObservationCache | false;
  /** Invocation-only consent for project Prettier execution. */
  projectPrettierTrust?: boolean;
}

const DEFAULT_DEPENDENCIES: RunScanDependencies = {
  ...DEFAULT_ANALYSIS_SESSION_DEPENDENCIES,
  evaluate: evaluatePolicy,
  now: () => new Date(),
  createObservationCache: () =>
    new ObservationCacheStore({ root: new UserDirectories().observationCache }),
};

function dispatchOptions(
  onEvent: RunScanOptions["onEvent"],
  networkDisclosures: NetworkDisclosure[],
  cache: ObservationCache | undefined,
): DispatchOptions {
  return {
    ...(cache === undefined ? {} : { cache }),
    onEvent(event) {
      if (event.type === "network-disclosure") {
        networkDisclosures.push({
          checkId: event.checkId,
          target: event.target,
          services: Object.freeze([...event.services]),
          metadata: Object.freeze([...event.metadata]),
        });
      }
      onEvent?.(event);
    },
  };
}

const diagnosticPolicyForPresentation = new WeakMap<
  object,
  "contextual" | "source-free"
>();

export async function runScan(options: RunScanOptions): Promise<ScanReport> {
  const recorder = new ScanPerformanceRecorder();
  let phase: string | undefined,
    phaseStarted = performance.now();
  const observed = {
    ...options,
    onEvent: (event: ScanEvent) => {
      if (event.type === "scan-phase") {
        const now = performance.now();
        if (phase) recorder.phase(phase, now - phaseStarted);
        phase = event.phase;
        phaseStarted = now;
      }
      options.onEvent?.(event);
    },
  };
  let report: ScanReport | undefined;
  try {
    report = await withScanPerformance(recorder, () =>
      withDiagnosticDetailSession(() => runScanWithDetails(observed)),
    );
    if (report.outcome === "incomplete") recorder.markPartial();
  } catch (error) {
    recorder.markPartial();
    throw error;
  } finally {
    if (phase) recorder.phase(phase, performance.now() - phaseStarted);
    const summary = recorder.snapshot();
    const diagnostics = localScanDiagnostics({
      schemaVersion: 1,
      scope: "scan-run",
      swarmVersion: ZEDBEE_VERSION,
      performance: summary,
    });
    if (report !== undefined && diagnostics !== undefined)
      report = freezeResult({ ...report, diagnostics });
    try {
      options.onPerformanceSummary?.(summary);
    } catch {}
  }
  return reportForComparisonRepairs(report);
}

function scanDependencies(
  options: RunScanOptions,
  topLevel: boolean,
): RunScanDependencies {
  const dependencies = options.dependencies ?? DEFAULT_DEPENDENCIES;
  if (options.workingTree !== true) return dependencies;
  if (options.baseRef !== undefined || options.merge === "required")
    throw new TypeError(
      "A working-tree scan cannot be combined with baseRef or a required merge.",
    );
  // A merge's per-parent scans already share the captured working tree.
  return topLevel
    ? { ...dependencies, captureIndexComparison: captureWorkingTreeComparison }
    : dependencies;
}

async function runScanWithDetails(
  options: RunScanOptions,
  scanContext: { readonly comparison: "merge-parent" } | undefined = undefined,
): Promise<ScanReport> {
  const mergeComparison = scanContext?.comparison === "merge-parent";
  let diagnosticMessages: "contextual" | "source-free" =
    options.diagnosticMessages ?? "contextual";
  const dependencies = scanDependencies(options, scanContext === undefined);
  const startedAt = dependencies.now().toISOString();
  const started = dependencies.clock();
  let selectedComparison: SelectedIndexComparison | undefined;
  if (options.merge !== undefined) {
    const merged = await runMergeScan(
      options,
      dependencies,
      (pairOptions) =>
        runScanWithDetails(pairOptions, { comparison: "merge-parent" }),
      (selected) => {
        selectedComparison = selected;
      },
    );
    if (merged !== undefined)
      return freezeResult(
        mergeComparison
          ? merged
          : await applyDiagnosticDetails(
              merged,
              diagnosticPolicyForPresentation.get(merged.presentationPolicy) ??
                diagnosticMessages,
            ),
      );
  }
  const networkDisclosures: NetworkDisclosure[] = [];
  let includeSourceExcerpts = false;
  let presentationPolicy: ScanPresentationPolicy =
    PRECONFIGURATION_PRESENTATION_POLICY;
  const reportContext = (state: AnalysisSessionState): ScanReportContext => ({
    repositoryRoot: options.repositoryRoot,
    source: state.source,
    changedFileCount: state.changedFileCount,
    ...(state.changeSummary === undefined
      ? {}
      : { changeSummary: state.changeSummary }),
    ...(state.changedPaths === undefined
      ? {}
      : { changedPaths: state.changedPaths }),
    ...(state.partlyStagedPaths === undefined
      ? {}
      : { partlyStagedPaths: state.partlyStagedPaths }),
    ...(state.pythonCoverageNotice === undefined
      ? {}
      : { pythonCoverageNotice: state.pythonCoverageNotice }),
    startedAt,
    durationMs: Math.max(0, dependencies.clock() - started),
    configuredPathExclusions: state.configuredPathExclusions,
    appliedPathExclusions: state.appliedPathExclusions,
    networkDisclosures,
    presentationPolicy,
  });
  const outcome = await withAnalysisSession(
    {
      ...options,
      mergeComparison,
      ...(selectedComparison === undefined ? {} : { selectedComparison }),
      dependencies,
      onConfiguration(config) {
        diagnosticMessages = config.reporting.diagnosticMessages;
        try {
          options.onConfigurationSummary?.(summarizeConfiguration(config));
        } catch {
          // Optional metadata observers cannot change the scan outcome.
        }
        includeSourceExcerpts = shouldIncludeSourceExcerpts(
          config.reporting.sourceExcerpts,
          options.reportingSurface,
          options.sourceExcerpts,
        );
        presentationPolicy = Object.freeze({
          terminalFindingLimit: config.reporting.terminalFindingLimit,
          temporaryReportMaxAge: config.reporting.temporaryReportMaxAge,
          persistSourceExcerpts: shouldPersistSourceExcerpts(
            config.reporting.sourceExcerpts,
            options.sourceExcerpts,
          ),
          agentGuidance: config.reporting.agentGuidance,
        });
        diagnosticPolicyForPresentation.set(
          presentationPolicy,
          diagnosticMessages,
        );
      },
      dispatchOptions: () =>
        dispatchOptions(
          options.onEvent,
          networkDisclosures,
          options.cache === false
            ? undefined
            : (options.cache ?? dependencies.createObservationCache?.()),
        ),
    },
    async (session, state): Promise<ScanReport> => {
      if (session.kind === "unsupported")
        return createIncompleteReport(reportContext(state), session.failures);
      const decision =
        session.kind === "empty"
          ? undefined
          : dependencies.evaluate(session.executions, session.config);
      const checks =
        decision === undefined
          ? []
          : includeSourceExcerpts && session.kind === "analyzed"
            ? await enrichSourceExcerpts(
                decision.results,
                session.targetInspection,
                session.executions.map(({ result }) => result),
              )
            : omitSourceExcerpts(decision.results);
      const context = reportContext(state);
      return {
        schemaVersion: 1,
        outcome: decision?.outcome ?? "pass",
        exitCode: decision?.exitCode ?? 0,
        repositoryRoot: options.repositoryRoot,
        ...state.source,
        ...scanReportContextTail(context),
        summary: summarizeChecks(checks),
        checks,
      };
    },
  );
  if (!outcome.completed && options.signal?.aborted === true) {
    if (outcome.cleanupFailure !== undefined) {
      throw retainCleanupFailure(
        outcome.error,
        new AnalysisSessionCleanupError(outcome.cleanupFailure.temporaryPath, {
          cause: outcome.error,
          primaryFailure: phaseFailure(
            outcome.error,
            outcome.state.phase,
            outcome.state.source.mode,
          ),
        }),
      );
    }
    throw outcome.error;
  }
  let report = outcome.completed
    ? outcome.value
    : createIncompleteReport(
        reportContext(outcome.state),
        phaseFailure(
          outcome.error,
          outcome.state.phase,
          outcome.state.source.mode,
        ),
      );
  if (outcome.cleanupFailure !== undefined) {
    const durationMs = Math.max(0, dependencies.clock() - started);
    report =
      outcome.cleanupFailure.temporaryPath === undefined
        ? withUnreportableCleanupFailure(report, durationMs)
        : withCleanupFailure(
            report,
            outcome.cleanupFailure.temporaryPath,
            durationMs,
          );
  }
  return freezeResult(
    mergeComparison
      ? report
      : await applyDiagnosticDetails(report, diagnosticMessages),
  );
}
