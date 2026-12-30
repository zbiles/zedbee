import type { CoverageEvidence } from "../../core/findings/coverage-evidence.js";
import type { ComparisonContext } from "../../core/findings/comparison-context.js";
import type { DiagnosticDetail } from "../results/diagnostic-details.js";
import type { ScopeReason } from "../../core/catalog/scope-reason.js";
import type { EslintAnalysis } from "../../core/findings/types.js";
import type { CheckTarget } from "../../core/catalog/check-target.js";
import type {
  CheckResult,
  Finding,
  Observation,
} from "../../core/findings/types.js";
import type {
  ResolvedCheckPolicy,
  ResolvedConfig,
} from "../../core/configuration/resolved-config.js";
import type { ChangeSet } from "../../core/git/change-set.js";
import type { SnapshotPair } from "../../core/git/snapshot/pair.js";
import type { RepositoryInspection } from "../../core/project/types.js";
import type { FilePolicyResolver } from "../../core/configuration/file-policy.js";
import type { CheckFixCandidate } from "../results/fix-candidate.js";
import type { DependencyInputManifest } from "../cache/dependency-inputs.js";

export type ExecutionClass = "lightweight" | "project-analysis" | "network";

/**
 * Snapshot-paired analyzer output, which the dispatcher compares and attributes.
 * Formatting and Python adapters return an already attributed CheckResult instead.
 */
export interface CheckObservationSet<TObservation = Observation> {
  readonly coverageEvidence?: CoverageEvidence;
  readonly comparisonContext?: ComparisonContext;
  readonly diagnosticDetails?: readonly DiagnosticDetail[];
  readonly scopeReason?: ScopeReason;
  readonly eslintAnalysis?: EslintAnalysis;
  readonly checkId: string;
  readonly target: CheckTarget;
  readonly baselineObservations: readonly TObservation[];
  readonly targetObservations: readonly TObservation[];
  /** A changed project input can own target-only findings away from edited lines. */
  readonly projectDelta?: boolean;
  /** Private collect/cache transport only; excluded from public check results. */
  readonly dependencyInputs?: DependencyInputManifest;
}

export interface InspectionContext {
  readonly signal?: AbortSignal;
  /** A staged merge must retain target-only findings throughout each affected project. */
  readonly mergeComparison?: boolean;
  /** Explicit comparison of committed revisions. */
  readonly baseComparison?: boolean;
  repositoryRoot: string;
  changeSet: ChangeSet;
  config: ResolvedConfig;
  /** Original root policy for per-file resolution before target scheduling. */
  readonly filePolicyConfig?: ResolvedConfig;
  /**
   * Invocation-only consent for project Prettier execution, supplied by the
   * trusted parent from an explicit CLI flag. Tracked configuration can never
   * set it.
   */
  readonly projectPrettierTrust?: boolean;
  baselineInspection: RepositoryInspection;
  targetInspection: RepositoryInspection;
}

/** Internal dispatcher-to-policy-evaluator contract. */
export interface CheckExecutionResult {
  readonly result: CheckResult;
  readonly target?: CheckTarget;
  /** A null policy marks a dispatcher failure that must remain visible. */
  readonly policy: Readonly<ResolvedCheckPolicy> | null;
  readonly policyForFile?: FilePolicyResolver;
  /** Opt-in managed-fix plans stay outside results, events, and caches. */
  readonly fixCandidates?: readonly CheckFixCandidate[];
}

export type CheckApplicability = Readonly<{
  independentTargets?: readonly CheckTarget[];
  unchangedLintTargets?: readonly CheckTarget[];
  uncoveredPaths?: readonly string[];
  unownedPaths?: readonly string[];
}> &
  (
    | { applies: false; reason: string }
    | {
        applies: true;
        executionClass: ExecutionClass;
        requiresBaseline: boolean;
        targets: readonly CheckTarget[];
        networkDisclosure?: {
          readonly services: readonly string[];
          readonly metadata: readonly string[];
        };
      }
  );

export interface CheckRunContext extends InspectionContext {
  /** Read-only paths only; adapters never receive snapshot cleanup authority. */
  readonly snapshots: Readonly<Omit<SnapshotPair, "cleanup">>;
  readonly target: CheckTarget;
  readonly policy: Readonly<ResolvedCheckPolicy>;
  readonly policyForFile: FilePolicyResolver;
  readonly signal: AbortSignal;
}

type CheckFixProvider = (
  context: CheckRunContext,
  findings: readonly Finding[],
) => Promise<readonly CheckFixCandidate[]>;

interface CheckAdapterBase {
  readonly id: string;
  /** Set when an adapter covers one language beside the check's main adapter. */
  readonly language?: "python";
  /**
   * Runs before targets are known. The dispatcher supplies the most
   * permissive potentially enabled `when` value for this check; `run`
   * receives the exact inspected-target policy.
   */
  inspect(context: InspectionContext): Promise<CheckApplicability>;
  /** Called only by an explicitly fix-collecting dispatch. */
  readonly planFixes?: CheckFixProvider;
}

export interface ObservationCheckAdapter extends CheckAdapterBase {
  readonly output: "observations";
  collect(context: CheckRunContext): Promise<CheckObservationSet>;
}

/** Compares both snapshots itself, so its findings arrive already attributed. */
export interface AttributedCheckAdapter extends CheckAdapterBase {
  readonly output: "attributed-result";
  check(context: CheckRunContext): Promise<CheckResult>;
}

export type CheckAdapter = ObservationCheckAdapter | AttributedCheckAdapter;
