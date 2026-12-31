import type { ScanEvent } from "../../check-engine/index.js";
import { applyDiagnosticDetails } from "../../../core/checks/results/diagnostic-session.js";
import { withDiagnosticDetailSession } from "../../../core/checks/results/diagnostic-session.js";
import type { SelectedIndexComparison } from "../../../core/git/comparison/selected.js";
import { localScanDiagnostics } from "../../../core/performance/local-scan-diagnostics.js";
import {
  ScanPerformanceRecorder,
  withScanPerformance,
} from "../../../core/performance/scan-performance.js";
import { freezeResult } from "../../../shared/freeze-result.js";
import { ZEDBEE_VERSION } from "../../../shared/package-version.js";
import type { ScanReport } from "../../reports/index.js";
import { reportForComparisonRepairs } from "./report/comparison-repair.js";
import { ComparisonScan } from "./comparison-scan.js";
import { runMergeScan } from "./merge-scan.js";
import { type RunScanOptions, scanDependencies } from "./run-scan-options.js";
import { diagnosticMessagesOf } from "./scan-presentation.js";

export async function runScan(options: RunScanOptions): Promise<ScanReport> {
  const recorder = new ScanPerformanceRecorder();
  let phase: string | undefined,
    phaseStarted = performance.now();
  const observed = {
    ...options,
    onEvent: (event: ScanEvent) => {
      if (event.type === "scan-phase") {
        const now = performance.now();
        if (phase) recorder.phase(phase, now - phaseStarted);
        phase = event.phase;
        phaseStarted = now;
      }
      options.onEvent?.(event);
    },
  };
  let report: ScanReport | undefined;
  try {
    report = await withScanPerformance(recorder, () =>
      withDiagnosticDetailSession(() => runScanWithDetails(observed)),
    );
    if (report.outcome === "incomplete") recorder.markPartial();
  } catch (error) {
    recorder.markPartial();
    throw error;
  } finally {
    if (phase) recorder.phase(phase, performance.now() - phaseStarted);
    const summary = recorder.snapshot();
    const diagnostics = localScanDiagnostics({
      schemaVersion: 1,
      scope: "scan-run",
      swarmVersion: ZEDBEE_VERSION,
      performance: summary,
    });
    if (report !== undefined && diagnostics !== undefined)
      report = freezeResult({ ...report, diagnostics });
    try {
      options.onPerformanceSummary?.(summary);
    } catch {}
  }
  return reportForComparisonRepairs(report);
}

async function runScanWithDetails(
  options: RunScanOptions,
  scanContext: { readonly comparison: "merge-parent" } | undefined = undefined,
): Promise<ScanReport> {
  const mergeComparison = scanContext?.comparison === "merge-parent";
  const dependencies = scanDependencies(options, scanContext === undefined);
  const startedAt = dependencies.now().toISOString();
  const started = dependencies.clock();
  let selectedComparison: SelectedIndexComparison | undefined;
  if (options.merge !== undefined) {
    const merged = await runMergeScan(
      options,
      dependencies,
      (pairOptions) =>
        runScanWithDetails(pairOptions, { comparison: "merge-parent" }),
      (selected) => {
        selectedComparison = selected;
      },
    );
    if (merged !== undefined)
      return freezeResult(
        mergeComparison
          ? merged
          : await applyDiagnosticDetails(
              merged,
              diagnosticMessagesOf(merged) ??
                options.diagnosticMessages ??
                "contextual",
            ),
      );
  }
  const scan = new ComparisonScan({
    options,
    dependencies,
    startedAt,
    started,
    mergeComparison,
    selectedComparison,
  });
  const report = await scan.run();
  return freezeResult(
    mergeComparison
      ? report
      : await applyDiagnosticDetails(
          report,
          scan.presentation.diagnosticMessages,
        ),
  );
}
