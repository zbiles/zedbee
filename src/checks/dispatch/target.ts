import { stagedBroadEvidence } from "./staged-broad-evidence.js";
import { physicalWorkspacePath } from "../project/workspace-comparison.js";
import { resultForProgress } from "../results/progress-result.js";
import { recordPerformance } from "../../performance/scan-performance.js";
import type { ResolvedCheckPolicy } from "../../configuration/resolved-config.js";
import type { FilePolicyResolver } from "../../configuration/file-policy.js";
import type { CheckResult } from "../../findings/types.js";
import type { CheckFixCandidate } from "../results/fix-candidate.js";
import { checkLabel } from "../../catalog/check-label.js";
import { displayResultForPolicy } from "../results/display-policy.js";
import { sanitizeFixCandidates } from "../results/sanitize-fix-candidates.js";
import type {
  CheckExecutionResult,
  CheckRunContext,
} from "../contract/adapter.js";
import type { CheckTarget } from "../../catalog/check-target.js";
import { observationCheckResult } from "../results/observation-result.js";
import { sanitizeCheckResult } from "../results/sanitize-result.js";
import { incompleteResult } from "../results/incomplete-result.js";
import {
  CheckIncompleteError,
  incompleteErrorDetails,
} from "../results/incomplete-error.js";
import {
  AnalyzerJobError,
  analyzerDiagnostic,
} from "../results/diagnostics.js";
import { managedCheckMetadata } from "../contract/metadata.js";
import { scopedContext, type DispatchContext } from "./context.js";
import type { AdapterSnapshot } from "./adapter.js";
import type { createDispatchObservationCollector } from "./cache.js";
import type { ScanEvent } from "./events.js";

export function executionResult(
  result: CheckResult,
  policy: Readonly<ResolvedCheckPolicy> | null,
  target?: CheckTarget,
  policyForFile?: FilePolicyResolver,
  fixCandidates?: readonly CheckFixCandidate[],
): CheckExecutionResult {
  return {
    result: sanitizeCheckResult(result),
    ...(target === undefined ? {} : { target }),
    policy,
    ...(policyForFile === undefined ? {} : { policyForFile }),
    ...(fixCandidates === undefined ? {} : { fixCandidates }),
  };
}

export async function executeDispatchTarget(
  adapter: AdapterSnapshot,
  adapterContext: DispatchContext,
  target: CheckTarget,
  executionPolicy: Readonly<ResolvedCheckPolicy>,
  requiresBaseline: boolean,
  options: {
    clock: () => number;
    emit: (event: ScanEvent) => void;
    collectObservations: ReturnType<typeof createDispatchObservationCollector>;
    collectFixes: boolean;
  },
): Promise<CheckExecutionResult> {
  const { clock, emit, collectObservations, collectFixes } = options;
  const started = clock();
  emit({
    type: "check-running",
    checkId: adapter.id,
    target: target.id,
    timestamp: started,
  });
  let result: CheckResult;
  let runContext: CheckRunContext | undefined;
  let observedScope:
    import("../../catalog/scope-reason.js").ScopeReason | undefined;
  const durationMs = (): number => Math.max(0, clock() - started);
  const label = checkLabel(adapter.id);
  const metadata = managedCheckMetadata(adapter.id);
  const invalidResult = () =>
    incompleteResult({
      checkId: adapter.id,
      target: target.id,
      durationMs: durationMs(),
      code: "ADAPTER_RESULT_INVALID",
      ...(metadata === undefined
        ? {}
        : {
            diagnostic: analyzerDiagnostic(
              metadata.id,
              adapter.output === "observations" ? "collect" : "runLegacy",
              "invalid-response",
            ),
          }),
      message: `${label} returned an invalid result for ${target.id === "." ? "the repository root" : target.id}.`,
      remediation:
        "Run zedbee doctor and share this diagnostic with the Swarm maintainer if analysis stays incomplete.",
    });
  try {
    adapterContext.signal.throwIfAborted();
    runContext = scopedContext(
      adapterContext,
      adapter.id,
      target,
      executionPolicy,
    );
    const attributionContext: CheckRunContext = {
      ...adapterContext,
      target,
      policy: executionPolicy,
    };
    let adapterResult: CheckResult | undefined;
    if (adapter.output === "observations") {
      const observations = await collectObservations(adapter, runContext);
      observedScope = observations.scopeReason;
      try {
        adapterResult = await observationCheckResult(
          adapter.id,
          observations,
          attributionContext,
          requiresBaseline,
        );
      } catch (error) {
        if (
          error instanceof CheckIncompleteError ||
          error instanceof AnalyzerJobError
        ) {
          throw error;
        }
        adapterResult = undefined;
      }
    } else if (adapter.output === "python") {
      adapterResult = await Reflect.apply(adapter.runPython, undefined, [
        runContext,
      ]);
    } else {
      adapterResult = await Reflect.apply(adapter.runLegacy, undefined, [
        runContext,
      ]);
    }
    if (adapterResult === undefined) {
      result = invalidResult();
    } else {
      try {
        result = sanitizeCheckResult(adapterResult, {
          checkId: adapter.id,
          target: target.id,
          durationMs: durationMs(),
        });
      } catch {
        result = invalidResult();
      }
    }
  } catch (error) {
    result =
      error instanceof CheckIncompleteError
        ? incompleteResult({
            checkId: adapter.id,
            target: target.id,
            durationMs: durationMs(),
            ...incompleteErrorDetails(error),
          })
        : incompleteResult({
            checkId: adapter.id,
            target: target.id,
            durationMs: durationMs(),
            code: "ADAPTER_EXECUTION_FAILED",
            ...(error instanceof AnalyzerJobError
              ? { diagnostic: error.diagnostic }
              : {}),
            message: `${label} could not analyze ${target.id === "." ? "the repository root" : target.id}.`,
            remediation:
              "Check the analyzer installation and selected input, then retry.",
          });
  }
  if (
    result.error?.code === "COMPARISON_INSTALLATION_UNAVAILABLE" &&
    runContext !== undefined &&
    (observedScope === undefined || observedScope === "inputs")
  ) {
    const evidence = await stagedBroadEvidence(runContext, adapter.id);
    if (evidence !== undefined)
      result = { ...result, scopeReason: "inputs", coverageEvidence: evidence };
  }
  const policyDisplayResult = displayResultForPolicy(
    result,
    executionPolicy,
    adapterContext.policyForFile,
  );
  let displayResult = policyDisplayResult ?? sanitizeCheckResult(result);
  let fixCandidates: readonly CheckFixCandidate[] | undefined;
  if (
    collectFixes &&
    adapter.planFixes !== undefined &&
    policyDisplayResult?.status === "completed" &&
    policyDisplayResult.findings.length > 0 &&
    runContext !== undefined
  ) {
    try {
      fixCandidates = Object.freeze(
        sanitizeFixCandidates(
          await Reflect.apply(adapter.planFixes, undefined, [
            runContext,
            policyDisplayResult.findings,
          ]),
          {
            checkId: adapter.id,
            findingIds: policyDisplayResult.findings.map(
              (finding) => finding.id,
            ),
          },
        ).map((candidate) => {
          if (target.kind !== "workspace") return candidate;
          const file = physicalWorkspacePath(
            runContext!.targetInspection,
            candidate.file,
          );
          return file === candidate.file
            ? candidate
            : Object.freeze({ ...candidate, file });
        }),
      );
    } catch (error) {
      result = incompleteResult({
        checkId: adapter.id,
        target: target.id,
        durationMs: durationMs(),
        code: "FIX_PROVIDER_FAILED",
        ...(error instanceof AnalyzerJobError ||
        error instanceof CheckIncompleteError
          ? error.diagnostic === undefined
            ? {}
            : { diagnostic: error.diagnostic }
          : {}),
        message: `${label} could not prepare managed fixes.`,
        remediation:
          "Update Zedbee or inspect the managed rule compatibility before retrying.",
      });
      displayResult =
        displayResultForPolicy(
          result,
          executionPolicy,
          adapterContext.policyForFile,
        ) ?? sanitizeCheckResult(result);
    }
  }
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
  return executionResult(
    result,
    executionPolicy,
    target,
    adapterContext.policyForFile,
    fixCandidates,
  );
}
