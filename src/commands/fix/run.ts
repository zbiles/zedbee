import type { FixableCheckId } from "../../checks/results/fix-candidate.js";
import type { AnalyzerExecutor } from "../../checks/runner/executor.js";
import { buildFixPlan } from "../../fixes/build-plan.js";
import type { PreparedFixPlan, FixResult, FixPlan } from "../../fixes/types.js";
import type {
  TemporaryReportResult,
  TemporaryReportStore,
} from "../../reports/temporary/common.js";
import type { TelemetrySummary } from "../../telemetry/command-run.js";
import type {
  DiagnosticTimings,
  DiagnosticEntry,
} from "../shared/diagnostics.js";
import type { FixPromptOptions } from "../shared/ink-options.js";

export interface FixCommandOptions {
  readonly telemetrySummary?: (value: TelemetrySummary) => void;
  readonly service?: boolean;
  readonly executor?: AnalyzerExecutor;
  readonly cwd: string;
  readonly check?: FixableCheckId;
  readonly yes: boolean;
  readonly format: "auto" | "text" | "json";
  readonly configPath?: string;
  readonly color: boolean;
  readonly animations: boolean;
  readonly signal?: AbortSignal;
  readonly diagnostics?: boolean;
  /** Invocation-only consent for project Prettier execution. */
  readonly projectPrettierTrust?: boolean;
}

export interface FixCommandIO {
  readonly stdinIsTTY: boolean;
  readonly stdoutIsTTY: boolean;
  readonly width: number;
  readonly env: Record<string, string | undefined>;
  writeStdout(value: string): void;
  writeStderr(value: string): void;
}

export interface FixCommandDependencies {
  resolveRepositoryRoot(cwd: string): Promise<string>;
  buildFixPlan(
    options: Parameters<typeof buildFixPlan>[0],
  ): Promise<PreparedFixPlan>;
  applyFixPlan(
    plan: PreparedFixPlan,
    options?: {
      readonly signal?: AbortSignal;
      readonly executor?: AnalyzerExecutor;
      /** Invocation-only consent carried in memory, never the serialized plan. */
      readonly projectPrettierTrust?: boolean;
    },
  ): Promise<FixResult>;
  /** Injected by the interactive UI task; the command remains safe until then. */
  confirm(plan: FixPlan, options: FixPromptOptions): Promise<boolean>;
  renderResultDashboard?(
    plan: FixPlan,
    result: FixResult,
    options: { readonly width: number; readonly color: boolean },
  ): Promise<void>;
  store: TemporaryReportStore;
}

/** What every step of one fix invocation shares, including what to clean up. */
export interface FixRun {
  readonly options: FixCommandOptions;
  readonly io: FixCommandIO;
  readonly dependencies: FixCommandDependencies;
  readonly executor: AnalyzerExecutor;
  readonly stages: DiagnosticTimings;
  readonly diagnosticEntries: DiagnosticEntry[];
  reportMaintenance: unknown;
  cleanupFailed: boolean;
  /** Set once writes may have started. */
  applying: PreparedFixPlan | undefined;
  /** Set once every write finished. */
  appliedResult: FixResult | undefined;
}

/** A plan ready to show, with where its full report was saved. */
export interface FixReview {
  readonly prepared: PreparedFixPlan;
  readonly format: "text" | "json";
  readonly maintenance: TemporaryReportResult;
}

/** Closes only an executor this command created; a caller keeps its own. */
export function closeExecutor({ options, executor }: FixRun): Promise<void> {
  return options.executor === undefined ? executor.close() : Promise.resolve();
}

export function summarize({ options }: FixRun, value: TelemetrySummary): void {
  try {
    options.telemetrySummary?.(value);
  } catch {}
}
