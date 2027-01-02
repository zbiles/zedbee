import { loadModule } from "../support/load-module.mjs";
import { median } from "../support/statistics.mjs";
import type * as Evidence from "./gate-evidence.mjs";
import { GATED_SAMPLES } from "./matrix-values.mjs";

const {
  findSlowdowns,
  hasOneFixture,
  isPositive,
  requireBuilds,
  requireCompleteSamples,
} = await loadModule<typeof Evidence>(import.meta.url, "./gate-evidence.mts");

/** The cell whose snapshot speed and memory have limits of their own. */
export const PRIMARY_CELL = Object.freeze({ count: 4000, scenario: "json" });
const MAX_SNAPSHOT_RATIO = 0.75;
const MAX_EXTRA_MEMORY_BYTES = 16 * 1024 * 1024;

interface PreparationSample extends Evidence.GateSample {
  timings: { snapshots: number; total: number };
  peakRssBytes: number;
}

function summarize(rows: readonly PreparationSample[], root: string) {
  const samples = requireCompleteSamples(rows, root);
  if (
    samples.some(
      (row) =>
        !isPositive(row.timings?.snapshots) ||
        !isPositive(row.timings?.total) ||
        !isPositive(row.peakRssBytes),
    )
  )
    throw new Error("Invalid or incomplete paired samples");
  const totals = samples.map((row) => row.timings.total);
  const memory = samples.map((row) => row.peakRssBytes);
  return {
    snapshots: median(samples.map((row) => row.timings.snapshots)),
    preparationMedian: median(totals),
    preparationP95: Math.max(...totals),
    peakRssBytes: Math.max(...memory),
    medianPeakRssBytes: median(memory),
  };
}

/** Primary 4,000-file gate only; this never certifies a full fixture/platform matrix. */
export function assessSnapshotPreparation(input: unknown) {
  const artifact = input as
    Evidence.GateArtifact<PreparationSample> | undefined;
  if (artifact?.samples !== GATED_SAMPLES || !Array.isArray(artifact.results))
    throw new Error("Missing paired benchmark evidence");
  const builds = requireBuilds(artifact);
  const rows = artifact.results.filter(
    (row) =>
      row.kind === "preparation" &&
      row.count === PRIMARY_CELL.count &&
      row.scenario === PRIMARY_CELL.scenario,
  );
  if (rows.length !== 2 * GATED_SAMPLES || !hasOneFixture(rows))
    throw new Error("Missing or inconsistent primary fixtures");
  const baseline = summarize(rows, builds[0].root);
  const candidate = summarize(rows, builds[1].root);
  const failures: string[] = [];
  if (candidate.snapshots > baseline.snapshots * MAX_SNAPSHOT_RATIO)
    failures.push("snapshot-speed");
  failures.push(
    ...findSlowdowns(baseline, candidate, {
      preparationMedian: "preparation-median",
      preparationP95: "preparation-p95",
    }),
  );
  if (candidate.peakRssBytes - baseline.peakRssBytes > MAX_EXTRA_MEMORY_BYTES)
    failures.push("peak-memory");
  return {
    scope: "primary-4000-json-local-preparation",
    passed: failures.length === 0,
    failures,
    baseline,
    candidate,
    snapshotImprovementPercent:
      (1 - candidate.snapshots / baseline.snapshots) * 100,
    completeMatrixVerified: false,
  };
}
