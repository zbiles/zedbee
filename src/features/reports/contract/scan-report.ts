import {
  EMPTY_AGENT_GUIDANCE,
  type AgentGuidance,
} from "../../../core/configuration/agent-guidance.js";
import type { LocalScanDiagnostics } from "../../../core/performance/local-scan-diagnostics.js";
import type { ChangeSummary } from "./change-summary.js";
import type { CheckResult, RunSummary } from "../../../core/findings/types.js";
import type { ScanMode } from "../../../core/catalog/scan-mode.js";
import type { PathExclusion } from "../../../core/configuration/resolved-config.js";
import type { HookUpdateNotice } from "../../hooks/index.js";

export interface NetworkDisclosure {
  readonly checkId: string;
  readonly target: string;
  readonly services: readonly string[];
  readonly metadata: readonly string[];
}

export interface ScanPresentationPolicy {
  readonly terminalFindingLimit: number | "all";
  readonly temporaryReportMaxAge: string;
  readonly persistSourceExcerpts: boolean;
  readonly agentGuidance: AgentGuidance;
}

export interface ScanReport {
  /** Bounded local timings for this scan; not CPU or whole-command measurements. */
  readonly diagnostics?: LocalScanDiagnostics;
  outcome: "pass" | "blocked" | "incomplete";
  exitCode: 0 | 1 | 2;
  repositoryRoot: string;
  /** Host-resolved output guidance only; analyzer/cache commands stay canonical. */
  readonly installedCliCommand?: readonly string[];
  readonly pythonCoverageNotice?: { readonly fileCount: number };
  /** Local hook maintenance advice, independent of analyzer findings/outcome. */
  readonly hookUpdate?: HookUpdateNotice;
  readonly mode: ScanMode;
  readonly mergeParents?: readonly string[];
  readonly baseline: "HEAD" | string | null;
  readonly target: "index" | "worktree" | string | null;
  readonly requestedBase?: string;
  /** Number of changed paths, or null when change discovery failed. */
  readonly changedFileCount: number | null;
  readonly changeSummary?: ChangeSummary;
  /** Bounded range path preview, for terminal presentation only. */
  readonly changedPaths?: readonly string[];
  /** Selected index paths whose working copies differ; presentation only. */
  readonly partlyStagedPaths?: readonly string[];
  startedAt: string;
  durationMs: number;
  networkDisclosures: readonly NetworkDisclosure[];
  readonly configuredPathExclusions: readonly PathExclusion[];
  readonly appliedPathExclusions: readonly PathExclusion[];
  readonly presentationPolicy: ScanPresentationPolicy;
  summary: RunSummary;
  checks: readonly CheckResult[];
}

export const PRECONFIGURATION_PRESENTATION_POLICY: ScanPresentationPolicy =
  Object.freeze({
    terminalFindingLimit: 25,
    temporaryReportMaxAge: "24h",
    persistSourceExcerpts: false,
    agentGuidance: EMPTY_AGENT_GUIDANCE,
  });
