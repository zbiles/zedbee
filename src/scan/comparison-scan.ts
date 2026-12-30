import type { DispatchOptions } from "../checks/dispatch/dispatcher.js";
import type { ScanEvent } from "../checks/dispatch/events.js";
import { summarizeChecks } from "../findings/summarize.js";
import type { SelectedIndexComparison } from "../git/comparison/selected.js";
import { phaseFailure } from "./analysis-failure.js";
import { withAnalysisSession } from "./analysis-session.js";
import {
  AnalysisSessionCleanupError,
  retainCleanupFailure,
} from "./cleanup-failure.js";
import {
  type ScanReportContext,
  createIncompleteReport,
  scanReportContextTail,
  withCleanupFailure,
  withUnreportableCleanupFailure,
} from "./incomplete-report.js";
import type { NetworkDisclosure, ScanReport } from "./report.js";
import type {
  RunScanDependencies,
  RunScanOptions,
} from "./run-scan-options.js";
import { ScanPresentation } from "./scan-presentation.js";
import type {
  AnalysisSession,
  AnalysisSessionOutcome,
  AnalysisSessionState,
} from "./session/types.js";
import { enrichSourceExcerpts, omitSourceExcerpts } from "./source-excerpts.js";

export interface ComparisonScanInput {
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
        ...(selectedComparison === undefined ? {} : { selectedComparison }),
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
      ...(cache === undefined ? {} : { cache }),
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
