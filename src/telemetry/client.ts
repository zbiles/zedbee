import { LIMITS } from "../settings/limits.js";
import {
  Environment,
  type EnvironmentVariables,
} from "../settings/environment.js";
import { UserDirectories } from "../settings/directories.js";
import { launchBackgroundNode } from "../platform/background-node.js";
import { summarizeScanPerformance } from "./performance-summary.js";
import type { ScanPerformanceSummary } from "../performance/scan-performance.js";
import { randomUUID } from "node:crypto";
import { ZEDBEE_VERSION } from "../shared/package-version.js";
import { telemetryContext, type TelemetryContext } from "./policy.js";
import { TelemetryStore } from "./state.js";
import {
  telemetryV1EventSchema as telemetryEventSchema,
  type TelemetryEvent,
  type TelemetryCommand,
  type ScanDetails,
} from "./schema.js";
import { sendTelemetry, type TelemetrySend } from "./transport.js";
import type { ScanReport } from "../scan/report.js";
import {
  summarizeFindings,
  fitScanDetails,
  type FindingBreakdown,
} from "./finding-summary.js";
import {
  callerContext,
  detectRepositoryTools,
  emptyRepositoryContext,
  type CallerContext,
  type RepositoryToolContext,
} from "./ai-context.js";
import {
  TelemetryDetailsStore,
  enrichTelemetryEvent,
} from "./details-store.js";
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
export interface CommandTelemetry {
  observeRepository?(root: string, cwd: string): void;
  performanceSummary?(summary: ScanPerformanceSummary): void;
  scanReport?(
    report: Pick<ScanReport, "summary" | "checks"> & {
      changedFileCount?: number | null;
    },
  ): void;
  summary(value: TelemetrySummary): void;
  finish(exitCode: number): void;
  flush(cancelled: boolean, signal?: AbortSignal): Promise<void>;
}
const NOOP: CommandTelemetry = { summary() {}, finish() {}, async flush() {} };
export function launchTelemetrySender(env: EnvironmentVariables): void {
  launchBackgroundNode(new URL("./worker.js", import.meta.url), env);
}
export interface StartTelemetryOptions {
  /** Monotonic command start when collection is deferred until setup applies. */
  startedAt?: number;
  command: TelemetryCommand;
  env: EnvironmentVariables;
  scanMode?: "staged" | "base";
  outputFormat?: TelemetryEvent["output_format"];
  hookInvocation?: boolean;
  store?: TelemetryStore;
  launch?: () => void;
  send?: TelemetrySend;
}
const FINISHED_EVENTS: Record<TelemetryCommand, TelemetryEvent["event"]> = {
  scan: "scan_finished",
  fix: "fix_finished",
  init: "setup_finished",
  checks: "command_finished",
  doctor: "command_finished",
};
function finishedOutcome(
  command: TelemetryCommand,
  code: number,
  reported: TelemetrySummary["outcome"],
): NonNullable<TelemetrySummary["outcome"]> {
  if (code === 130 || code === 143) return "cancelled";
  if (code === 2 || (command === "fix" && code === 1)) return "incomplete";
  if (command === "scan") return code === 1 ? "blocked" : "pass";
  return reported ?? (command === "fix" ? "preview" : "completed");
}
function scanDetailsFor(
  findingBreakdown: FindingBreakdown | undefined,
  caller: CallerContext,
  repository: RepositoryToolContext,
): ScanDetails | undefined {
  try {
    return fitScanDetails({
      finding_breakdown_version: 1,
      finding_breakdown_status: "unavailable",
      ...findingBreakdown,
      ai_detection_version: 1,
      ...caller,
      ...repository,
    });
  } catch {
    /* Optional reduction cannot suppress ordinary usage metadata. */
    return undefined;
  }
}
function baseEvent(
  options: StartTelemetryOptions,
  context: TelemetryContext,
  installationId: string | undefined,
) {
  const { command } = options;
  return {
    schema_version: 1 as const,
    run_id: randomUUID(),
    version: ZEDBEE_VERSION,
    os: (["darwin", "linux", "win32"].includes(process.platform)
      ? process.platform
      : "other") as TelemetryEvent["os"],
    arch: (["x64", "arm64", "ia32", "arm"].includes(process.arch)
      ? process.arch
      : "other") as TelemetryEvent["arch"],
    node_major: Number(process.versions.node.split(".")[0]),
    command,
    ...context,
    invocation_source: options.hookInvocation
      ? ("git_hook" as const)
      : ("unspecified" as const),
    ...(context.environment === "ci"
      ? { ci_execution_id: randomUUID() }
      : { installation_id: installationId }),
    ...(command === "scan" ? { scan_mode: options.scanMode ?? "staged" } : {}),
    ...(options.outputFormat ? { output_format: options.outputFormat } : {}),
  };
}
export function startTelemetry(
  options: StartTelemetryOptions,
): CommandTelemetry {
  try {
    return createTelemetry(options);
  } catch {
    return NOOP;
  }
}
function createTelemetry(options: StartTelemetryOptions): CommandTelemetry {
  const { env, command } = options;
  const environment = new Environment(env);
  if (environment.telemetryDisabled) return NOOP;
  const store =
    options.store ??
    new TelemetryStore(new UserDirectories(environment).telemetry);
  const context = telemetryContext(environment);
  let state = store.read();
  if (state?.enabled === false) return NOOP;
  const ci = context.environment === "ci";
  if (!ci) state = store.initialize();
  if (state?.enabled === false || (!ci && !state?.installation_id)) return NOOP;
  const controller = new AbortController();
  const send = options.send ?? sendTelemetry;
  const started = options.startedAt ?? performance.now();
  const base = baseEvent(options, context, state?.installation_id);
  let summary: TelemetrySummary = {};
  let findingBreakdown: FindingBreakdown | undefined;
  let repository = emptyRepositoryContext();
  const caller = callerContext(environment);
  const detailsStore = ci
    ? undefined
    : new TelemetryDetailsStore(store.directory);
  let performanceSummary: ScanPerformanceSummary | undefined;
  let performanceDetails:
    import("./schema.js").ScanPerformanceTelemetry | undefined;
  let finished = false;
  let pending = Promise.resolve();
  const allowed = () => {
    try {
      return !environment.telemetryDisabled && store.read()?.enabled !== false;
    } catch {
      return false;
    }
  };
  const emit = (
    event: TelemetryEvent["event"],
    details: TelemetrySummary & { duration_ms?: number } = {},
  ) => {
    try {
      if (!allowed()) return;
      const value = telemetryEventSchema.parse({
        ...base,
        ...details,
        event,
        event_id: randomUUID(),
        timestamp: new Date().toISOString(),
      });
      const scanDetails =
        event === "scan_finished"
          ? scanDetailsFor(findingBreakdown, caller, repository)
          : undefined;
      const wire = enrichTelemetryEvent(
        value,
        scanDetails
          ? {
              ...scanDetails,
              ...(performanceDetails
                ? { performance: performanceDetails }
                : {}),
            }
          : undefined,
      );
      if (ci) {
        pending = pending
          .then(async () => {
            if (!controller.signal.aborted && allowed())
              await send([wire], controller.signal);
          })
          .catch(() => {});
      } else {
        if (wire.schema_version >= 2 && scanDetails) {
          try {
            detailsStore?.write(value, scanDetails, performanceDetails);
          } catch {}
        }
        store.enqueue(value);
        (options.launch ?? (() => launchTelemetrySender(env)))();
      }
    } catch {
      /* Telemetry cannot affect a command. */
    }
  };
  if (command === "scan") emit("scan_started");
  return {
    ...(command === "scan"
      ? {
          observeRepository(root: string, cwd: string) {
            if (!allowed() || finished) return;
            repository = {
              ...emptyRepositoryContext(),
              repo_ai_detection_status: "partial",
            };
            void detectRepositoryTools(root, cwd, {
              permitted: () => !finished && allowed(),
            })
              .then((value) => {
                if (allowed() && !finished) repository = value;
              })
              .catch(() => {});
          },
          performanceSummary(value: ScanPerformanceSummary) {
            performanceSummary = value;
          },
          scanReport(
            report: Pick<ScanReport, "summary" | "checks"> & {
              changedFileCount?: number | null;
            },
          ) {
            if (!allowed() || finished) return;
            try {
              performanceDetails = summarizeScanPerformance(
                performanceSummary,
                report,
              );
            } catch {}
            try {
              findingBreakdown = summarizeFindings(report);
              summary.finding_count = Math.min(
                LIMITS.telemetry.count,
                report.summary.findings.length,
              );
            } catch {}
          },
        }
      : {}),
    summary(value) {
      // Only explicit metadata fields cross this boundary, even for untyped callers.
      try {
        for (const key of TELEMETRY_SUMMARY_KEYS) {
          if (value[key] !== undefined)
            Object.assign(summary, { [key]: value[key] });
        }
      } catch {}
    },
    finish(code) {
      if (finished) return;
      finished = true;
      emit(FINISHED_EVENTS[command], {
        ...summary,
        outcome: finishedOutcome(command, code, summary.outcome),
        duration_ms: Math.min(
          LIMITS.telemetry.durationMs,
          Math.max(0, Math.round(performance.now() - started)),
        ),
      });
    },
    async flush(cancelled, signal) {
      if (!ci) return;
      if (cancelled || signal?.aborted) {
        controller.abort();
        return;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onAbort: (() => void) | undefined;
      try {
        await Promise.race([
          pending,
          new Promise<void>((resolve) => {
            onAbort = () => {
              controller.abort();
              resolve();
            };
            signal?.addEventListener("abort", onAbort, { once: true });
          }),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, LIMITS.telemetry.flushMs);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
        if (onAbort) signal?.removeEventListener("abort", onAbort);
        controller.abort();
      }
    },
  };
}
