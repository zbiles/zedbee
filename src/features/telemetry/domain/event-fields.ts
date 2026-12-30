import { randomUUID } from "node:crypto";
import { ZEDBEE_VERSION } from "../../../shared/package-version.js";
import type {
  CallerContext,
  RepositoryToolContext,
} from "../data/ai-context.js";
import { fitScanDetails, type FindingBreakdown } from "./finding-summary.js";
import type { TelemetryContext } from "./policy.js";
import type {
  ScanDetails,
  TelemetryCommand,
  TelemetryEvent,
} from "../contract/schema.js";

export const FINISHED_EVENTS: Record<
  TelemetryCommand,
  TelemetryEvent["event"]
> = {
  scan: "scan_finished",
  fix: "fix_finished",
  init: "setup_finished",
  checks: "command_finished",
  doctor: "command_finished",
};

export function finishedOutcome(
  command: TelemetryCommand,
  code: number,
  reported: TelemetryEvent["outcome"],
): NonNullable<TelemetryEvent["outcome"]> {
  if (code === 130 || code === 143) return "cancelled";
  if (code === 2 || (command === "fix" && code === 1)) return "incomplete";
  if (command === "scan") return code === 1 ? "blocked" : "pass";
  return reported ?? (command === "fix" ? "preview" : "completed");
}

/** Optional scan detail, or `undefined` when it cannot be reduced to fit. */
export function scanDetailsFor(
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

/** What a command states about itself when it starts. */
export interface CommandDescription {
  command: TelemetryCommand;
  scanMode?: "staged" | "base";
  outputFormat?: TelemetryEvent["output_format"];
  hookInvocation?: boolean;
}

/** The fields every event of one command run repeats. */
export function baseEvent(
  options: CommandDescription,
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
