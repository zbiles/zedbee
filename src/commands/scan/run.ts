import type { AnalyzerExecutor } from "../../checks/runner/executor-types.js";
import type { LocalScanDiagnostics } from "../../core/performance/local-scan-diagnostics.js";
import type {
  PreparePresentationOptions,
  TerminalPresentation,
} from "../../reports/presentation.js";
import type { createTemporaryReportStore } from "../../reports/temporary/store.js";
import type { createTextScanProgress } from "./text-scan-progress.js";
import type { ScanReport } from "../../scan/report.js";
import type {
  ReportingSurface,
  RequestedOutputFormat,
} from "../../scan/reporting-options.js";
import type { RunScanOptions } from "../../scan/run-scan-options.js";
import type {
  CommandTelemetry,
  TelemetrySummary,
} from "../../telemetry/command-run.js";
import type { InkRenderOptions, InkSession } from "./screens/ink-options.js";
import type {
  DiagnosticEntry,
  DiagnosticTimings,
} from "../../reports/command-diagnostics.js";
import { createCommandExecutor } from "../../service/command-executor.js";
import type { CommandIO } from "../../shared/command/command-io.js";

type TemporaryReportStore = ReturnType<typeof createTemporaryReportStore>;

export interface ScanCommandOptions {
  merge?: boolean;
  hookInvocation?: boolean;
  readonly telemetrySummary?: (value: TelemetrySummary) => void;
  readonly telemetryObserver?: Pick<
    CommandTelemetry,
    "observeRepository" | "scanReport" | "performanceSummary"
  >;
  service?: boolean;
  executor?: AnalyzerExecutor;
  cwd: string;
  format: RequestedOutputFormat;
  color: boolean;
  animations: boolean;
  /** Scan all current edits without staging them. */
  workingTree?: boolean;
  baseRef?: string;
  configPath?: string;
  source?: "include" | "omit";
  messages?: "contextual" | "source-free";
  /** Stops a Git command after this long; "off" removes the limit. */
  timeout?: string;
  debug?: boolean;
  cache?: false;
  signal?: AbortSignal;
  /** Invocation-only consent for project Prettier execution. */
  projectPrettierTrust?: boolean;
}

export interface ScanCommandDependencies {
  resolveRepositoryRoot(cwd: string): Promise<string>;
  scan(options: RunScanOptions): Promise<ScanReport>;
  readScanTiming?: TemporaryReportStore["readTiming"];
  writeScanTiming?: TemporaryReportStore["writeTiming"];
  openInk(options: InkRenderOptions, onError: () => void): Promise<InkSession>;
  preparePresentation(
    report: ScanReport,
    options: Omit<PreparePresentationOptions, "store">,
  ): Promise<TerminalPresentation>;
}

/** State of one scan command from its start until its cleanup. */
export interface ScanRun {
  readonly options: ScanCommandOptions;
  readonly io: CommandIO;
  readonly dependencies: ScanCommandDependencies;
  readonly started: number;
  readonly stages: DiagnosticTimings;
  readonly executor: AnalyzerExecutor;
  diagnosticEntries: readonly DiagnosticEntry[];
  scanDiagnostics: LocalScanDiagnostics | undefined;
  reportMaintenance: unknown;
  cleanupFailed: boolean;
  session: InkSession | undefined;
  renderingFailed: boolean;
  timingRequest:
    { repositoryRoot: string; maxAgeMs: number; scope: string } | undefined;
}

/** What a scan command settles before it starts the analysis. */
interface ScanSetup {
  readonly repositoryRoot: string;
  readonly configPath: string | undefined;
  readonly format: ReportingSurface;
  readonly compactRebase: boolean;
  readonly textProgress: ReturnType<typeof createTextScanProgress> | undefined;
}

export type PreparedScanRun = ScanRun & ScanSetup;

export function createScanRun(
  options: ScanCommandOptions,
  io: CommandIO,
  dependencies: ScanCommandDependencies,
): ScanRun {
  return {
    options,
    io,
    dependencies,
    started: performance.now(),
    stages: {},
    executor: options.executor ?? createCommandExecutor(options.service),
    diagnosticEntries: [],
    scanDiagnostics: undefined,
    reportMaintenance: undefined,
    cleanupFailed: false,
    session: undefined,
    renderingFailed: false,
    timingRequest: undefined,
  };
}

/** Adds the setup to the same object, so cleanup sees every later change. */
export function withScanSetup(run: ScanRun, setup: ScanSetup): PreparedScanRun {
  return Object.assign(run, setup);
}

/** Closes the executor unless the caller supplied it. */
export function closeExecutor(run: ScanRun): Promise<void> {
  return run.options.executor === undefined
    ? run.executor.close()
    : Promise.resolve();
}

export async function closeSession(run: ScanRun): Promise<void> {
  const active = run.session;
  run.session = undefined;
  try {
    await active?.close();
  } catch {
    run.renderingFailed = true;
  }
}
