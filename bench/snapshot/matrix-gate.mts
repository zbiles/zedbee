import { loadModule } from "../support/load-module.mjs";
import { matchesCacheMode } from "../support/sample-modes.mjs";
import { median, percentile } from "../support/statistics.mjs";
import type * as Evidence from "./gate-evidence.mjs";
import {
  CACHE_MODES,
  EXECUTOR_MODES,
  FIXTURE_SCENARIOS,
  FIXTURE_SIZES,
  GATED_SAMPLES,
} from "./matrix-values.mjs";
import type * as PrimaryGate from "./primary-gate.mjs";
import type * as Memory from "./process-memory.mjs";

const {
  findSlowdowns,
  hasOneFixture,
  isPositive,
  requireBuilds,
  requireCompleteSamples,
} = await loadModule<typeof Evidence>(import.meta.url, "./gate-evidence.mts");
const { assessSnapshotPreparation, PRIMARY_CELL } = await loadModule<
  typeof PrimaryGate
>(import.meta.url, "./primary-gate.mts");
const { MEMORY_INTERVAL_MS } = await loadModule<typeof Memory>(
  import.meta.url,
  "./process-memory.mts",
);

interface MatrixSample extends Evidence.GateSample {
  timings?: { total: number; snapshots: number };
  peakRssBytes?: number;
  durationMs?: number;
  cacheMode?: string;
  executorMode?: string;
  observed?: {
    gets: number;
    hits: number;
    sets: number;
    serviceSessions: number;
  };
  service?: { state: string };
  serviceTreeMemory?: {
    verified: boolean;
    samples: number;
    intervalMs: number;
    peakRssBytes: number;
  };
  decision?: {
    outcome: string;
    exitCode: number;
    checks: Array<{ checkId: string; status: string }>;
  };
}

const includes = (values: readonly unknown[], value: unknown) =>
  values.includes(value);

function signature(row: MatrixSample): string {
  return JSON.stringify([
    row.kind,
    row.count,
    row.scenario,
    row.cacheMode,
    row.executorMode,
  ]);
}

/** Every row must measure the same known cell on the same fixture. */
function assertOneCell(rows: readonly MatrixSample[], first: MatrixSample) {
  if (
    !includes(["preparation", "cli"], first.kind) ||
    !includes(FIXTURE_SIZES, first.count) ||
    !includes(FIXTURE_SCENARIOS, first.scenario)
  )
    throw new Error("Invalid matrix cell");
  if (
    rows.some((row) => signature(row) !== signature(first)) ||
    !hasOneFixture(rows)
  )
    throw new Error("Mixed or changed matrix fixtures");
}

function usedDeclaredService(row: MatrixSample): boolean {
  const sessions = row.observed?.serviceSessions;
  return row.executorMode === "local"
    ? sessions === 0 && row.service?.state === "stopped"
    : isPositive(sessions) && row.service?.state === "running";
}

function hasVerifiedMemory({ serviceTreeMemory: memory }: MatrixSample) {
  return (
    memory !== undefined &&
    memory.verified &&
    isPositive(memory.samples) &&
    memory.intervalMs === MEMORY_INTERVAL_MS &&
    isPositive(memory.peakRssBytes)
  );
}

function assertCliEvidence(rows: readonly MatrixSample[], first: MatrixSample) {
  if (
    !includes(CACHE_MODES, first.cacheMode) ||
    !includes(EXECUTOR_MODES, first.executorMode)
  )
    throw new Error("Invalid execution mode");
  if (
    rows.some(
      (row) =>
        !row.observed ||
        !matchesCacheMode(row.cacheMode!, row.observed) ||
        !usedDeclaredService(row) ||
        !hasVerifiedMemory(row),
    )
  )
    throw new Error("Unverified matrix cache, service or memory evidence");
}

function summarize(samples: readonly MatrixSample[]) {
  const values = samples.map((row) =>
    row.kind === "preparation" ? row.timings?.total : row.durationMs,
  );
  if (!values.every(isPositive)) throw new Error("Invalid timings");
  return { median: median(values), p95: percentile(values, 0.95) };
}

/** Both builds must reach the same decision, and that decision must pass. */
function decisionFailures(
  baseline: readonly MatrixSample[],
  candidate: readonly MatrixSample[],
): string[] {
  const failures: string[] = [];
  if (
    baseline.some(
      (row, index) =>
        JSON.stringify(row.decision) !==
        JSON.stringify(candidate[index]!.decision),
    )
  )
    failures.push("decision-parity");
  if (
    [...baseline, ...candidate].some(
      ({ decision }) =>
        decision?.outcome !== "pass" ||
        decision.exitCode !== 0 ||
        !decision.checks?.some(
          (check) => check.checkId === "types" && check.status === "completed",
        ),
    )
  )
    failures.push("scan-outcome");
  return failures;
}

function preparationFailures(
  data: Evidence.GateArtifact<MatrixSample>,
  rows: readonly MatrixSample[],
  first: MatrixSample,
): string[] {
  if (
    rows.some(
      (row) =>
        !isPositive(row.timings?.snapshots) || !isPositive(row.peakRssBytes),
    )
  )
    throw new Error("Invalid preparation evidence");
  return first.count === PRIMARY_CELL.count &&
    first.scenario === PRIMARY_CELL.scenario
    ? assessSnapshotPreparation(data).failures
    : [];
}

/** One isolated cell; complete-matrix coverage is assessed across its artifacts. */
export function assessSnapshotMatrixCell(input: unknown) {
  const data = input as Evidence.GateArtifact<MatrixSample>;
  const rows = data?.results;
  if (data?.samples !== GATED_SAMPLES || rows?.length !== 2 * GATED_SAMPLES)
    throw new Error("Missing paired matrix evidence");
  const builds = requireBuilds(data);
  const first = rows[0]!;
  assertOneCell(rows, first);
  const baselineRows = requireCompleteSamples(rows, builds[0].root);
  const candidateRows = requireCompleteSamples(rows, builds[1].root);
  if (first.kind === "cli") assertCliEvidence(rows, first);
  const baseline = summarize(baselineRows);
  const candidate = summarize(candidateRows);
  const failures = [
    ...findSlowdowns(baseline, candidate, { median: "median", p95: "p95" }),
    ...(first.kind === "cli"
      ? decisionFailures(baselineRows, candidateRows)
      : preparationFailures(data, rows, first)),
  ];
  return {
    scope: "single-matrix-cell",
    passed: failures.length === 0,
    failures: [...new Set(failures)],
    baseline,
    candidate,
    cell: {
      kind: first.kind,
      count: first.count,
      scenario: first.scenario,
      cache: first.cacheMode,
      executor: first.executorMode,
    },
    completeMatrixVerified: false,
  };
}
