import { folderLabel } from "../../../../shared/repository-path.js";
import { defined } from "../../../../shared/defined.js";
import { checkLabel } from "../../../../core/catalog/check-label.js";
import type { CheckTarget } from "../../../../core/catalog/check-target.js";
import type { ScopeReason } from "../../../../core/catalog/scope-reason.js";
import type { ResolvedCheckPolicy } from "../../../../core/configuration/resolved-config.js";
import type { AnalyzerDiagnostic } from "../../../../core/findings/analyzer-diagnostic.js";
import type { CheckResult } from "../../../../core/findings/types.js";
import { recordPerformance } from "../../../../core/performance/scan-performance.js";
import type {
  CheckAdapter,
  CheckExecutionResult,
  CheckObservationSet,
  CheckRunContext,
} from "../../../../core/checks/contract/adapter.js";
import { managedCheckMetadata } from "../../../../core/checks/contract/metadata.js";
import { physicalWorkspacePath } from "../../../../core/checks/contract/workspace-comparison.js";
import {
  AnalyzerJobError,
  analyzerDiagnostic,
} from "../../../../core/checks/failures/analyzer-diagnostics.js";
import { displayResultForPolicy } from "../../../../core/checks/results/display-policy.js";
import type { CheckFixCandidate } from "../../../../core/checks/contract/fix-candidate.js";
import {
  CheckIncompleteError,
  incompleteErrorDetails,
} from "../../../../core/checks/failures/incomplete-error.js";
import {
  incompleteResult,
  type IncompleteResultInput,
} from "../../../../core/checks/results/incomplete-result.js";
import { AnalyzerCapacityError } from "../../../check-workers/index.js";
import { observationCheckResult } from "../results/observation-result.js";
import { resultForProgress } from "../../../../core/checks/results/progress-result.js";
import { sanitizeFixCandidates } from "../../../../core/checks/results/sanitize-fix-candidates.js";
import { sanitizeCheckResult } from "../../../../core/checks/results/sanitize-result.js";
import { scopedContext, type DispatchContext } from "./context.js";
import type { ScanEvent } from "./events.js";
import { executionResult } from "./execution-result.js";
import type { CollectObservations } from "./observation-collector.js";
import { stagedBroadEvidence } from "./staged-broad-evidence.js";

/** One check of one target, with everything needed to run and report it. */
interface DispatchTargetJob {
  readonly adapter: CheckAdapter;
  readonly context: DispatchContext;
  readonly target: CheckTarget;
  readonly policy: Readonly<ResolvedCheckPolicy>;
  readonly requiresBaseline: boolean;
  readonly clock: () => number;
  readonly emit: (event: ScanEvent) => void;
  readonly collectObservations: CollectObservations;
  readonly collectFixes: boolean;
}

/** The moving parts of one target run: when it began and what it reached. */
class TargetExecution {
  private readonly started: number;
  private readonly label: string;
  /** Unset until the job was admitted and its scoped context was built. */
  private runContext: CheckRunContext | undefined;
  private observedScope: ScopeReason | undefined;

  constructor(private readonly job: DispatchTargetJob) {
    this.started = job.clock();
    this.label = checkLabel(job.adapter.id);
  }

  async run(): Promise<CheckExecutionResult> {
    const { adapter, clock, context, emit, policy, target } = this.job;
    emit({
      type: "check-running",
      checkId: adapter.id,
      target: target.id,
      timestamp: this.started,
    });
    const analyzed = await this.withBroadEvidence(await this.analyze());
    const displayed = displayResultForPolicy(
      analyzed,
      policy,
      context.policyForFile,
    );
    const { failure, fixCandidates } = await this.planFixes(displayed);
    const result = failure ?? analyzed;
    const displayResult =
      (failure === undefined
        ? displayed
        : displayResultForPolicy(failure, policy, context.policyForFile)) ??
      sanitizeCheckResult(result);
    recordPerformance({
      checkId: adapter.id,
      kind: "elapsed",
      durationMs: displayResult.durationMs,
    });
    emit({
      type: "check-completed",
      checkId: adapter.id,
      target: target.id,
      timestamp: clock(),
      result: resultForProgress(displayResult),
    });
    return executionResult(result, policy, {
      target,
      policyForFile: context.policyForFile,
      fixCandidates,
    });
  }

  private durationMs(): number {
    return Math.max(0, this.job.clock() - this.started);
  }

  private describeTarget(): string {
    return folderLabel(this.job.target.id);
  }

  private incomplete(
    failure: Omit<IncompleteResultInput, "checkId" | "target" | "durationMs">,
  ): CheckResult {
    return incompleteResult({
      checkId: this.job.adapter.id,
      target: this.job.target.id,
      durationMs: this.durationMs(),
      ...failure,
    });
  }

  private async analyze(): Promise<CheckResult> {
    const { adapter, context, policy, target } = this.job;
    try {
      context.signal.throwIfAborted();
      this.runContext = scopedContext(context, adapter.id, target, policy);
      const returned = await this.runAdapter(this.runContext);
      return returned === undefined
        ? this.invalidResult()
        : this.checkedResult(returned);
    } catch (error) {
      return this.failedResult(error);
    }
  }

  /** The adapter's result, or undefined when its observations were invalid. */
  private async runAdapter(
    runContext: CheckRunContext,
  ): Promise<CheckResult | undefined> {
    const { adapter, collectObservations } = this.job;
    switch (adapter.output) {
      case "observations": {
        const observations = await collectObservations(adapter, runContext);
        this.observedScope = observations.scopeReason;
        return this.attributeObservations(observations);
      }
      case "attributed-result":
        return adapter.check(runContext);
    }
  }

  private async attributeObservations(
    observations: CheckObservationSet,
  ): Promise<CheckResult | undefined> {
    const { adapter, context, policy, requiresBaseline, target } = this.job;
    try {
      return await observationCheckResult(
        adapter.id,
        observations,
        { ...context, target, policy },
        requiresBaseline,
      );
    } catch (error) {
      if (
        error instanceof CheckIncompleteError ||
        error instanceof AnalyzerJobError
      )
        throw error;
      return undefined;
    }
  }

  private checkedResult(returned: CheckResult): CheckResult {
    try {
      return sanitizeCheckResult(returned, {
        checkId: this.job.adapter.id,
        target: this.job.target.id,
        durationMs: this.durationMs(),
      });
    } catch {
      return this.invalidResult();
    }
  }

  private invalidResult(): CheckResult {
    const { adapter } = this.job;
    const metadata = managedCheckMetadata(adapter.id);
    return this.incomplete({
      code: "ADAPTER_RESULT_INVALID",
      ...(metadata === undefined
        ? {}
        : {
            diagnostic: analyzerDiagnostic({
              checkId: metadata.id,
              operation:
                adapter.output === "observations" ? "collect" : "check",
              category: "invalid-response",
            }),
          }),
      message: `${this.label} returned an invalid result for ${this.describeTarget()}.`,
      remediation:
        "Run zedbee doctor and share this diagnostic with the Swarm maintainer if analysis stays incomplete.",
    });
  }

  private failedResult(error: unknown): CheckResult {
    if (error instanceof CheckIncompleteError)
      return this.incomplete(incompleteErrorDetails(error));
    if (error instanceof AnalyzerCapacityError && error.scope === "request")
      return this.incomplete({
        code: "ADAPTER_EXECUTION_FAILED",
        message: `${this.label} was not run on ${this.describeTarget()}: this change is too large to check at once.`,
        remediation:
          "Split the change into smaller commits, or exclude generated files in the Zedbee settings, then retry.",
      });
    const diagnostic =
      error instanceof AnalyzerJobError ? error.diagnostic : undefined;
    return this.incomplete({
      code: "ADAPTER_EXECUTION_FAILED",
      ...defined({ diagnostic }),
      ...this.failureAdvice(diagnostic),
    });
  }

  private failureAdvice(
    diagnostic: AnalyzerDiagnostic | undefined,
  ): Pick<IncompleteResultInput, "message" | "remediation"> {
    const target = this.describeTarget();
    switch (diagnostic?.category) {
      case "cancellation":
        return {
          message: `${this.label} was stopped before it finished with ${target}.`,
          remediation:
            "Retry. This happens when the background service is stopped during a scan, for example by zedbee service stop.",
        };
      case "abnormal-exit": {
        const { signal, exitCode } = diagnostic;
        // Every process that ends reports one of these.
        if (signal === undefined && exitCode === undefined)
          return {
            message: `${this.label} lost its connection to the background service while checking ${target}.`,
            remediation:
              "Scan again. This happens when a scan is paused for a while, so that it does not hold up other repositories.",
          };
        return {
          message: `${this.label} stopped unexpectedly while checking ${target} (${signal ?? `exit ${exitCode}`}).`,
          remediation:
            "Retry. If it keeps happening, the computer may be running out of memory: close other programs first, or run zedbee doctor.",
        };
      }
      default:
        return {
          message: `${this.label} could not analyze ${target}.`,
          remediation:
            "Check the analyzer installation and selected input, then retry.",
        };
    }
  }

  /** Explains which staged input made a comparison need an installation. */
  private async withBroadEvidence(result: CheckResult): Promise<CheckResult> {
    if (
      result.error?.code !== "COMPARISON_INSTALLATION_UNAVAILABLE" ||
      this.runContext === undefined ||
      (this.observedScope !== undefined && this.observedScope !== "inputs")
    )
      return result;
    const evidence = await stagedBroadEvidence(
      this.runContext,
      this.job.adapter.id,
    );
    return evidence === undefined
      ? result
      : { ...result, scopeReason: "inputs", coverageEvidence: evidence };
  }

  /** Plans fixes only for findings that policy lets the user see. */
  private async planFixes(displayed: CheckResult | undefined): Promise<{
    readonly failure?: CheckResult;
    readonly fixCandidates?: readonly CheckFixCandidate[];
  }> {
    const { adapter, collectFixes } = this.job;
    const { runContext } = this;
    if (
      !collectFixes ||
      adapter.planFixes === undefined ||
      displayed?.status !== "completed" ||
      displayed.findings.length === 0 ||
      runContext === undefined
    )
      return {};
    try {
      const candidates = sanitizeFixCandidates(
        await adapter.planFixes(runContext, displayed.findings),
        {
          checkId: adapter.id,
          findingIds: displayed.findings.map((finding) => finding.id),
        },
      );
      return {
        fixCandidates: Object.freeze(
          candidates.map((candidate) =>
            this.withPhysicalPath(candidate, runContext),
          ),
        ),
      };
    } catch (error) {
      return { failure: this.fixFailure(error) };
    }
  }

  private withPhysicalPath(
    candidate: CheckFixCandidate,
    { targetInspection }: CheckRunContext,
  ): CheckFixCandidate {
    if (this.job.target.kind !== "workspace") return candidate;
    const file = physicalWorkspacePath(targetInspection, candidate.file);
    return file === candidate.file
      ? candidate
      : Object.freeze({ ...candidate, file });
  }

  private fixFailure(error: unknown): CheckResult {
    const diagnostic =
      error instanceof AnalyzerJobError || error instanceof CheckIncompleteError
        ? error.diagnostic
        : undefined;
    return this.incomplete({
      code: "FIX_PROVIDER_FAILED",
      ...defined({ diagnostic }),
      message: `${this.label} could not prepare managed fixes.`,
      remediation:
        "Update Zedbee or inspect the managed rule compatibility before retrying.",
    });
  }
}

/** Runs one check on one target. Failures become incomplete results. */
export function executeDispatchTarget(
  job: DispatchTargetJob,
): Promise<CheckExecutionResult> {
  return new TargetExecution(job).run();
}
