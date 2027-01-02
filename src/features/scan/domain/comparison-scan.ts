import { defined } from "#src/shared/defined.js";
import {
  AnalysisSessionCleanupError,
  retainCleanupFailure,
} from "#src/core/git/snapshot/cleanup-failure.js";
import type {
  DispatchOptions,
  ScanEvent,
} from "#src/features/check-engine/index.js";
import { summarizeChecks } from "#src/core/findings/summarize.js";
import type { SelectedIndexComparison } from "#src/core/git/comparison/selected.js";
import { phaseFailure } from "#src/features/analysis/index.js";
import { withAnalysisSession } from "#src/features/analysis/index.js";
import {
  type ScanReportContext,
  createIncompleteReport,
  scanReportContextTail,
  withCleanupFailure,
  withFailures,
  withUnreportableCleanupFailure,
} from "./incomplete-report.js";
import type {
  NetworkDisclosure,
  ScanReport,
} from "#src/features/reports/index.js";
import type {
  RunScanDependencies,
  RunScanOptions,
} from "./run-scan-options.js";
import { ScanPresentation } from "./scan-presentation.js";
import type {
  AnalysisSession,
  AnalysisSessionOutcome,
  AnalysisSessionState,
} from "#src/features/analysis/index.js";
import { enrichSourceExcerpts, omitSourceExcerpts } from "./source-excerpts.js";

interface ComparisonScanInput {
  readonly options: RunScanOptions;
  readonly dependencies: RunScanDependencies;
  readonly startedAt: string;
  /** The dependency clock's reading at `startedAt`. */
  readonly started: number;
  readonly mergeComparison: boolean;
  /** An index already captured by merge preflight; the session cleans it up. */
  readonly selectedComparison: SelectedIndexComparison | undefined;
}

/** One target scanned against one baseline, from configuration to its report. */
export class ComparisonScan {
  readonly presentation: ScanPresentation;
  private readonly networkDisclosures: NetworkDisclosure[] = [];

  constructor(private readonly input: ComparisonScanInput) {
    this.presentation = new ScanPresentation(input.options);
  }

  async run(): Promise<ScanReport> {
    const { options, dependencies, mergeComparison, selectedComparison } =
      this.input;
    const outcome = await withAnalysisSession(
      {
        ...options,
        mergeComparison,
        ...defined({ selectedComparison }),
        dependencies,
        onConfiguration: (config) => this.presentation.configure(config),
        dispatchOptions: () => this.dispatchOptions(),
      },
      (session, state) => this.reportSession(session, state),
    );
    return this.reportOutcome(outcome);
  }

  private dispatchOptions(): DispatchOptions {
    const { options, dependencies } = this.input;
    const cache =
      options.cache === false
        ? undefined
        : (options.cache ?? dependencies.createObservationCache?.());
    return {
      ...defined({ cache }),
      onEvent: (event) => this.observe(event),
    };
  }

  private observe(event: ScanEvent): void {
    if (event.type === "network-disclosure") {
      this.networkDisclosures.push({
        checkId: event.checkId,
        target: event.target,
        services: Object.freeze([...event.services]),
        metadata: Object.freeze([...event.metadata]),
      });
    }
    this.input.options.onEvent?.(event);
  }

  private elapsedMs(): number {
    const { dependencies, started } = this.input;
    return Math.max(0, dependencies.clock() - started);
  }

  private reportContext(state: AnalysisSessionState): ScanReportContext {
    return {
      repositoryRoot: this.input.options.repositoryRoot,
      source: state.source,
      changedFileCount: state.changedFileCount,
      ...defined({
        changeSummary: state.changeSummary,
        changedPaths: state.changedPaths,
        partlyStagedPaths: state.partlyStagedPaths,
        pythonCoverageNotice: state.pythonCoverageNotice,
      }),
      startedAt: this.input.startedAt,
      durationMs: this.elapsedMs(),
      configuredPathExclusions: state.configuredPathExclusions,
      appliedPathExclusions: state.appliedPathExclusions,
      networkDisclosures: this.networkDisclosures,
      presentationPolicy: this.presentation.policy,
    };
  }

  private async reportSession(
    session: AnalysisSession,
    state: AnalysisSessionState,
  ): Promise<ScanReport> {
    if (session.kind === "unsupported")
      return createIncompleteReport(
        this.reportContext(state),
        session.failures,
      );
    const { options, dependencies } = this.input;
    const decision =
      session.kind === "empty"
        ? undefined
        : dependencies.evaluate(session.executions, session.config);
    const checks =
      decision === undefined
        ? []
        : this.presentation.includeSourceExcerpts && session.kind === "analyzed"
          ? await enrichSourceExcerpts(
              decision.results,
              session.targetInspection,
              session.executions.map(({ result }) => result),
            )
          : omitSourceExcerpts(decision.results);
    const context = this.reportContext(state);
    const report: ScanReport = {
      outcome: decision?.outcome ?? "pass",
      exitCode: decision?.exitCode ?? 0,
      repositoryRoot: options.repositoryRoot,
      ...state.source,
      ...scanReportContextTail(context),
      summary: summarizeChecks(checks),
      checks,
    };
    return session.kind === "analyzed"
      ? withFailures(report, session.failures ?? [])
      : report;
  }

  /** Cancellation rethrows; every other failure becomes an incomplete report. */
  private reportOutcome(
    outcome: AnalysisSessionOutcome<ScanReport>,
  ): ScanReport {
    const { cleanupFailure, state } = outcome;
    const failure = outcome.completed
      ? undefined
      : phaseFailure(outcome.error, state.phase, state.source.mode);
    if (!outcome.completed && this.input.options.signal?.aborted === true) {
      if (cleanupFailure === undefined) throw outcome.error;
      throw retainCleanupFailure(
        outcome.error,
        new AnalysisSessionCleanupError(cleanupFailure.temporaryPath, {
          cause: outcome.error,
          primaryFailure: failure!,
        }),
      );
    }
    const report = outcome.completed
      ? outcome.value
      : createIncompleteReport(this.reportContext(state), failure!);
    if (cleanupFailure === undefined) return report;
    return cleanupFailure.temporaryPath === undefined
      ? withUnreportableCleanupFailure(report, this.elapsedMs())
      : withCleanupFailure(
          report,
          cleanupFailure.temporaryPath,
          this.elapsedMs(),
        );
  }
}
