import { randomUUID } from "node:crypto";
import type { ScanPerformanceSummary } from "../../../core/performance/scan-performance.js";
import type { ScanReport } from "../../reports/index.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import {
  detectRepositoryTools,
  emptyRepositoryContext,
  type CallerContext,
} from "../data/ai-context.js";
import type { TelemetryDelivery } from "./delivery.js";
import {
  FINISHED_EVENTS,
  finishedOutcome,
  scanDetailsFor,
  type baseEvent,
} from "./event-fields.js";
import { summarizeFindings, type FindingBreakdown } from "./finding-summary.js";
import { summarizeScanPerformance } from "./performance-summary.js";
import {
  telemetryV1EventSchema,
  type ScanPerformanceTelemetry,
  type TelemetryCommand,
  type TelemetryEvent,
} from "../contract/schema.js";

const TELEMETRY_SUMMARY_KEYS = [
  "empty_input",
  "check_ids",
  "enabled_check_ids",
  "finding_count",
  "applied_count",
  "skipped_count",
  "profile",
  "hook",
  "outcome",
] as const;

export type TelemetrySummary = Partial<
  Pick<TelemetryEvent, (typeof TELEMETRY_SUMMARY_KEYS)[number]>
>;

/** The parts of a scan report that telemetry counts. */
type CountedScanReport = Pick<ScanReport, "summary" | "checks"> & {
  changedFileCount?: number | null;
};

export interface CommandTelemetry {
  observeRepository?(root: string, cwd: string): void;
  performanceSummary?(summary: ScanPerformanceSummary): void;
  scanReport?(report: CountedScanReport): void;
  summary(value: TelemetrySummary): void;
  finish(exitCode: number): void;
  flush(cancelled: boolean, signal?: AbortSignal): Promise<void>;
}

interface CommandRunOptions {
  readonly command: TelemetryCommand;
  readonly startedAt: number;
  readonly base: ReturnType<typeof baseEvent>;
  readonly caller: CallerContext;
  readonly delivery: TelemetryDelivery;
  /** Whether the person still permits collection. */
  readonly allowed: () => boolean;
}

/** Collects one command's metadata and emits its start and finish events. */
export class CommandRun {
  readonly #options: CommandRunOptions;
  readonly #summary: TelemetrySummary = {};
  #findingBreakdown: FindingBreakdown | undefined;
  #repository = emptyRepositoryContext();
  #performanceSummary: ScanPerformanceSummary | undefined;
  #performance: ScanPerformanceTelemetry | undefined;
  #finished = false;

  constructor(options: CommandRunOptions) {
    this.#options = options;
  }

  start(): void {
    this.#emit("scan_started");
  }

  observeRepository(root: string, cwd: string): void {
    if (!this.#collecting()) return;
    this.#repository = {
      ...emptyRepositoryContext(),
      repo_ai_detection_status: "partial",
    };
    void detectRepositoryTools(root, cwd, {
      permitted: () => this.#collecting(),
    })
      .then((value) => {
        if (this.#collecting()) this.#repository = value;
      })
      .catch(() => {});
  }

  recordPerformance(value: ScanPerformanceSummary): void {
    this.#performanceSummary = value;
  }

  recordReport(report: CountedScanReport): void {
    if (!this.#collecting()) return;
    try {
      this.#performance = summarizeScanPerformance(
        this.#performanceSummary,
        report,
      );
    } catch {}
    try {
      this.#findingBreakdown = summarizeFindings(report);
      this.#summary.finding_count = Math.min(
        LIMITS.telemetry.count,
        report.summary.findings.length,
      );
    } catch {}
  }

  /** Only explicit metadata fields cross this boundary, even for untyped callers. */
  recordSummary(value: TelemetrySummary): void {
    try {
      for (const key of TELEMETRY_SUMMARY_KEYS) {
        if (value[key] !== undefined)
          Object.assign(this.#summary, { [key]: value[key] });
      }
    } catch {}
  }

  finish(exitCode: number): void {
    if (this.#finished) return;
    this.#finished = true;
    const { command, startedAt } = this.#options;
    this.#emit(FINISHED_EVENTS[command], {
      ...this.#summary,
      outcome: finishedOutcome(command, exitCode, this.#summary.outcome),
      duration_ms: Math.min(
        LIMITS.telemetry.durationMs,
        Math.max(0, Math.round(performance.now() - startedAt)),
      ),
    });
  }

  #collecting(): boolean {
    return !this.#finished && this.#options.allowed();
  }

  #emit(
    event: TelemetryEvent["event"],
    details: TelemetrySummary & { duration_ms?: number } = {},
  ): void {
    const { base, caller, delivery, allowed } = this.#options;
    try {
      if (!allowed()) return;
      const value = telemetryV1EventSchema.parse({
        ...base,
        ...details,
        event,
        event_id: randomUUID(),
        timestamp: new Date().toISOString(),
      });
      delivery.deliver({
        event: value,
        scanDetails:
          event === "scan_finished"
            ? scanDetailsFor(this.#findingBreakdown, caller, this.#repository)
            : undefined,
        performance: this.#performance,
      });
    } catch {
      /* Telemetry cannot affect a command. */
    }
  }
}
