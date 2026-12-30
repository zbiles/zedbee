import type { captureEnvironment } from "./environment.mjs";

export interface Measurement {
  coldMs: number;
  warmMs: number;
}

/** Timings by fixture, then by phase. */
export type FixtureTimings = Record<string, Record<string, Measurement>>;

export type BenchmarkEnvironment = ReturnType<typeof captureEnvironment>;

export interface Baselines {
  schemaVersion: 1;
  provenance?: string;
  environment?: BenchmarkEnvironment;
  fixtures: FixtureTimings;
}

export interface BenchmarkRun {
  title: string;
  details: Record<string, string>;
  fixtures: FixtureTimings;
}
