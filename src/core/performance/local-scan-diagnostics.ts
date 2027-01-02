import { ZEDBEE_VERSION } from "../../shared/package-version.js";
import type { ScanPerformanceSummary } from "./scan-performance.js";

export interface LocalScanDiagnostics {
  readonly schemaVersion: 1;
  readonly scope: "scan-run";
  readonly swarmVersion: string;
  readonly performance: ScanPerformanceSummary;
}

/** Labels the timings of one scan. The recorder keeps only known names. */
export function localScanDiagnostics(
  performance: ScanPerformanceSummary,
): LocalScanDiagnostics {
  return {
    schemaVersion: 1,
    scope: "scan-run",
    swarmVersion: ZEDBEE_VERSION,
    performance,
  };
}
