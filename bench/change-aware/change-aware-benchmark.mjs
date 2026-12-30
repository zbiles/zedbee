import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { median, percentile } from "../support/statistics.mjs";
import { loadImplementation } from "./implementation.mjs";
import { measureImplementation } from "./scan-measurement.mjs";
import { createScenarioCheckouts, SCENARIOS } from "./scenarios.mjs";

function summarize(scenario, version, samples) {
  const elapsed = samples.map((sample) => sample.elapsedMs);
  return {
    scenario,
    version,
    medianMs: median(elapsed),
    p90Ms: percentile(elapsed, 0.9),
    p95Ms: percentile(elapsed, 0.95),
    minMs: Math.min(...elapsed),
    maxMs: Math.max(...elapsed),
    jobs: samples[0].jobs,
    outcomes: [...new Set(samples.map((sample) => sample.outcome))],
  };
}

/** Load the reference first, when one is given, then the candidate. */
async function loadImplementations({ candidate, reference }) {
  const loaded = [["candidate", await loadImplementation(candidate)]];
  if (reference !== undefined)
    loaded.unshift(["reference", await loadImplementation(reference)]);
  return loaded;
}

/**
 * Compare scans of small staged changes. Timings are supporting evidence; job
 * selection and outcomes are stable gates that stop the run when they fail.
 */
export async function runChangeAwareBenchmark(options) {
  const implementations = await loadImplementations(options);
  const selected = SCENARIOS.filter(
    ({ name }) => !options.scenario || name === options.scenario,
  );
  const base = await mkdtemp(join(tmpdir(), "swarm-change-aware-bench-"));
  const samples = [];
  const summaries = [];
  for (const [index, scenario] of selected.entries()) {
    const checkouts = await createScenarioCheckouts(
      base,
      scenario,
      options.parallelScans,
    );
    // Alternate which implementation goes first, so neither always runs warm.
    const ordered =
      index % 2 ? [...implementations].reverse() : implementations;
    const measured = new Map();
    for (const [version, implementation] of ordered) {
      const rows = await measureImplementation({
        version,
        implementation,
        scenario,
        checkouts,
        base,
        options,
      });
      measured.set(version, rows);
      samples.push(...rows);
    }
    for (const [version] of implementations)
      summaries.push(summarize(scenario.name, version, measured.get(version)));
  }
  await rm(base, { recursive: true, force: true });
  return {
    node: process.version,
    platform: process.platform,
    cache: options.mode === "warm-cache",
    warmup: options.mode === "cold" ? 0 : 1,
    samples,
    summaries,
  };
}
