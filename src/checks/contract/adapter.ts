import type { CheckTarget } from "../../catalog/check-target.js";
import type {
  CheckResult,
  Finding,
  Observation,
} from "../../findings/types.js";
import type {
  ResolvedCheckPolicy,
  ResolvedConfig,
} from "../../configuration/resolved-config.js";
import type { ChangeSet } from "../../git/change-set.js";
import type { SnapshotPair } from "../../git/snapshot/build.js";
import type { RepositoryInspection } from "../../project/types.js";
import type { FilePolicyResolver } from "../../configuration/file-policy.js";
import type { CheckFixCandidate } from "../results/fix-candidate.js";
import type { DependencyInputManifest } from "../cache/dependency-inputs.js";

export type ExecutionClass = "lightweight" | "project-analysis" | "network";

/**
 * Snapshot-paired analyzer output, which the dispatcher compares and attributes.
 * Formatting and Python adapters return an already attributed CheckResult instead.
 */
export interface CheckObservationSet<TObservation = Observation> {
  readonly coverageEvidence?: import("../../findings/coverage-evidence.js").CoverageEvidence;
  readonly comparisonContext?: import("../../findings/comparison-context.js").ComparisonContext;
  readonly diagnosticDetails?: readonly import("../results/diagnostic-details.js").DiagnosticDetail[];
  readonly scopeReason?: import("../../catalog/scope-reason.js").ScopeReason;
  readonly eslintAnalysis?: import("../../findings/types.js").EslintAnalysis;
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

export type CheckFixProvider = (
  context: CheckRunContext,
  findings: readonly Finding[],
) => Promise<readonly CheckFixCandidate[]>;

interface CheckAdapterBase {
  readonly id: string;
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

/**
 * Narrow compatibility boundary for Prettier's already-attributed
 * transformation findings. New managed adapters return observations.
 */
export interface LegacyCheckResultAdapter extends CheckAdapterBase {
  readonly id: "formatting";
  readonly output: "legacy-check-result";
  runLegacy(context: CheckRunContext): Promise<CheckResult>;
}

/** Trusted, already-attributed snapshot results from the optional Python engine. */
export interface PythonCheckAdapter extends CheckAdapterBase {
  readonly output: "python";
  runPython(context: CheckRunContext): Promise<CheckResult>;
}

export type CheckAdapter =
  ObservationCheckAdapter | LegacyCheckResultAdapter | PythonCheckAdapter;
