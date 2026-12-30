import { isPhaseRegression } from "../support/regression-limits.mjs";
import type { FixtureTimings } from "./benchmark-types.mjs";

type Report = {
  schemaVersion: number;
  kind: string;
  environment?: Record<string, unknown> | undefined;
  fixtures: FixtureTimings;
};

export interface PerformanceComparison {
  schemaVersion: 1;
  kind: "same-job-base-head-phase-comparison";
  status: "passed" | "regression" | "unavailable";
  baseCommit: unknown;
  headCommit: unknown;
  comparedMetrics: number;
  regressions: Array<{
    fixture: string;
    phase: string;
    metric: "coldMs" | "warmMs";
    baseMs: number;
    headMs: number;
  }>;
  unavailable: string[];
  limitations: string;
}

/** Both runs must agree on each of these before their timings compare. */
const ENVIRONMENT_FIELDS = [
  "node",
  "platform",
  "architecture",
  "osRelease",
  "osVersion",
  "cpuModels",
  "logicalCpus",
  "memoryBytes",
  "githubActions",
];

function measurements(input: unknown): Report {
  const report = input as Report | null;
  if (
    !report ||
    report.schemaVersion !== 1 ||
    !report.fixtures ||
    typeof report.fixtures !== "object"
  )
    throw new Error("Invalid benchmark measurement report.");
  for (const phases of Object.values(report.fixtures)) {
    if (!phases || typeof phases !== "object")
      throw new Error("Invalid benchmark measurements.");
    for (const timing of Object.values(phases)) {
      if (
        !timing ||
        ![timing.coldMs, timing.warmMs].every(
          (value) =>
            typeof value === "number" && Number.isFinite(value) && value >= 0,
        )
      )
        throw new Error(
          "Invalid benchmark measurement: timings must be finite nonnegative numbers.",
        );
    }
  }
  return report;
}

export function emptyComparison(limitations: string): PerformanceComparison {
  return {
    schemaVersion: 1,
    kind: "same-job-base-head-phase-comparison",
    status: "unavailable",
    baseCommit: null,
    headCommit: null,
    comparedMetrics: 0,
    regressions: [],
    unavailable: [],
    limitations,
  };
}

/** Why two reports cannot be compared at all, if they cannot. */
function incompatibility(base: Report, head: Report): string | undefined {
  if (!base.environment || !head.environment)
    return "Environment provenance is missing.";
  const { commit: baseCommit } = base.environment;
  const { commit: headCommit } = head.environment;
  if (!baseCommit || !headCommit || baseCommit === headCommit)
    return "Distinct base and head source commits are required.";
  if (
    base.kind !== "within-session-phase-comparison" ||
    head.kind !== base.kind
  )
    return "Measurement methods differ or are not recognized.";
  for (const key of ENVIRONMENT_FIELDS) {
    if (
      base.environment[key] === undefined ||
      JSON.stringify(base.environment[key]) !==
        JSON.stringify(head.environment[key])
    )
      return `Environment mismatch or missing field: ${key}.`;
  }
  return undefined;
}

function comparePhases(
  result: PerformanceComparison,
  base: FixtureTimings,
  head: FixtureTimings,
): void {
  const fixtures = new Set([...Object.keys(base), ...Object.keys(head)]);
  for (const fixture of fixtures) {
    const before = base[fixture] ?? {};
    const after = head[fixture] ?? {};
    for (const phase of new Set([
      ...Object.keys(before),
      ...Object.keys(after),
    ])) {
      if (!Object.hasOwn(before, phase) || !Object.hasOwn(after, phase)) {
        result.unavailable.push(
          `${fixture}/${phase}: absent from ${Object.hasOwn(before, phase) ? "head" : "base"}`,
        );
        continue;
      }
      for (const metric of ["coldMs", "warmMs"] as const) {
        const baseMs = before[phase]![metric];
        const headMs = after[phase]![metric];
        result.comparedMetrics += 1;
        if (isPhaseRegression(baseMs, headMs))
          result.regressions.push({ fixture, phase, metric, baseMs, headMs });
      }
    }
  }
}

export function compareBenchmarkReports(
  baseInput: unknown,
  headInput: unknown,
): PerformanceComparison {
  const base = measurements(baseInput);
  const head = measurements(headInput);
  const result: PerformanceComparison = {
    ...emptyComparison(
      "Only common phases from the same measurement method are compared. Added and removed phases have no comparison. Phase medians are not end-to-end CLI timings; runner load and harness changes can affect results. Threshold: more than 25% AND more than 250 ms slower.",
    ),
    baseCommit: base.environment?.commit ?? null,
    headCommit: head.environment?.commit ?? null,
  };
  const reason = incompatibility(base, head);
  if (reason !== undefined) {
    result.unavailable.push(reason);
    return result;
  }
  comparePhases(result, base.fixtures, head.fixtures);
  if (!result.comparedMetrics) {
    result.unavailable.push(
      "No common measured phases; no regression comparison passed.",
    );
    return result;
  }
  result.status = result.regressions.length ? "regression" : "passed";
  return result;
}
