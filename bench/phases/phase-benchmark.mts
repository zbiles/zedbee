import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createLocalAnalyzerExecutor } from "../../dist/features/check-engine/data/runner/executor.js";
import { loadModule } from "../support/load-module.mjs";
import { isPhaseRegression } from "../support/regression-limits.mjs";
import { median } from "../support/statistics.mjs";
import type * as Selection from "./baseline-selection.mjs";
import type {
  Baselines,
  BenchmarkEnvironment,
  FixtureTimings,
  Measurement,
} from "./benchmark-types.mjs";

import type * as Environment from "./environment.mjs";
import type * as HistoryFile from "./history-file.mjs";
import type * as Format from "./history-format.mjs";
import type * as Parser from "./history-parser.mjs";
import type * as Phases from "./measured-phases.mjs";
import type * as Adapters from "./phase-adapters.mjs";
import type * as PhaseSession from "./phase-session.mjs";

const { selectBaseline } = await loadModule<typeof Selection>(
  import.meta.url,
  "./baseline-selection.mts",
);
const { captureEnvironment } = await loadModule<typeof Environment>(
  import.meta.url,
  "./environment.mts",
);
const { writeBaselineReport } = await loadModule<typeof HistoryFile>(
  import.meta.url,
  "./history-file.mts",
);
const { phaseLimitations } = await loadModule<typeof Format>(
  import.meta.url,
  "./history-format.mts",
);
const { parseBenchmarkHistory } = await loadModule<typeof Parser>(
  import.meta.url,
  "./history-parser.mts",
);
const { createPhases } = await loadModule<typeof Phases>(
  import.meta.url,
  "./measured-phases.mts",
);
const { loadBenchmarkAdapters } = await loadModule<typeof Adapters>(
  import.meta.url,
  "./phase-adapters.mts",
);
const { withPhaseSession } = await loadModule<typeof PhaseSession>(
  import.meta.url,
  "./phase-session.mts",
);

const SCRATCH_PREFIX = "zedbee-bench-";
const FIRST_BATCH = 3;
const SUBSEQUENT_BATCH = 5;

export interface PhaseBenchmarkOptions {
  /** Holds README.md, the benchmark history. */
  historyDirectory: string;
  update: boolean;
  smoke: boolean;
  inProcessReference: boolean;
}

type MeasuredRun = Baselines & { environment: BenchmarkEnvironment };

async function measure(
  phase: Phases.Phase,
  iterations: number,
): Promise<number> {
  const durations: number[] = [];
  for (let index = 0; index < iterations; index += 1) {
    const started = performance.now();
    await phase();
    durations.push(performance.now() - started);
  }
  return median(durations);
}

function rounded(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/** Time every phase of both fixtures in one executor. */
async function measureFixtures(
  scratch: string,
  options: PhaseBenchmarkOptions,
): Promise<MeasuredRun> {
  const adapters = await loadBenchmarkAdapters(options.inProcessReference);
  const executor = createLocalAnalyzerExecutor();
  try {
    const measurements: MeasuredRun = {
      schemaVersion: 1,
      environment: captureEnvironment(resolve(options.historyDirectory, "..")),
      fixtures: {},
    };
    for (const fixture of ["small", "monorepo"] as const) {
      const measureFixture = async () => {
        const phases = await createPhases(fixture, scratch, adapters);
        const results: Record<string, Measurement> = {};
        for (const [name, phase] of Object.entries(phases)) {
          process.stderr.write(`Benchmarking ${fixture}/${name}\n`);
          results[name] = {
            coldMs: rounded(await measure(phase, FIRST_BATCH)),
            warmMs: rounded(await measure(phase, SUBSEQUENT_BATCH)),
          };
        }
        return results;
      };
      measurements.fixtures[fixture] = options.inProcessReference
        ? await measureFixture()
        : await withPhaseSession(executor, measureFixture);
    }
    return measurements;
  } finally {
    // Prove worker cleanup before removing the fixtures they could still read.
    await executor.close();
  }
}

function findRegressions(
  measured: FixtureTimings,
  baselines: FixtureTimings,
): string[] {
  const regressions: string[] = [];
  for (const [fixture, phases] of Object.entries(measured)) {
    for (const [phase, current] of Object.entries(phases)) {
      const baseline = baselines[fixture]?.[phase];
      if (baseline === undefined) {
        regressions.push(`${fixture}/${phase}: missing baseline`);
        continue;
      }
      for (const field of ["coldMs", "warmMs"] as const) {
        if (isPhaseRegression(baseline[field], current[field])) {
          regressions.push(
            `${fixture}/${phase}/${field}: ${current[field]}ms versus ${baseline[field]}ms`,
          );
        }
      }
    }
  }
  return regressions;
}

function describeRun(measurements: Baselines, inProcessReference: boolean) {
  return {
    ...measurements,
    kind: inProcessReference
      ? "corrected-in-process-phase-reference"
      : "within-session-phase-comparison",
    limitations: inProcessReference
      ? phaseLimitations.replace(
          "Repeated phase samples share one fixture-scoped analysis session; final session cleanup is outside phase timings.",
          "Phase samples call engines directly in the benchmark process.",
        )
      : phaseLimitations,
  };
}

function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

async function compareWithHistory(
  measurements: MeasuredRun,
  { historyDirectory, inProcessReference }: PhaseBenchmarkOptions,
): Promise<void> {
  const history = await readFile(join(historyDirectory, "README.md"), "utf8");
  const baseline = selectBaseline(
    parseBenchmarkHistory(history),
    measurements.environment,
  );
  printJson({
    ...describeRun(measurements, inProcessReference),
    baselineRun: baseline.title,
  });
  const regressions = findRegressions(measurements.fixtures, baseline.fixtures);
  if (regressions.length > 0) {
    throw new Error(`Benchmark regressions:\n${regressions.join("\n")}`);
  }
}

/** Measure the phases, then record, print, or compare them as requested. */
export async function runPhaseBenchmark(
  options: PhaseBenchmarkOptions,
): Promise<void> {
  const scratch = await mkdtemp(join(tmpdir(), SCRATCH_PREFIX));
  try {
    const measurements = await measureFixtures(scratch, options);
    if (options.update) {
      await writeBaselineReport(options.historyDirectory, measurements);
      process.stdout.write("Benchmark run appended to history.\n");
    } else if (options.smoke || options.inProcessReference) {
      printJson({
        ...describeRun(measurements, options.inProcessReference),
        comparison: {
          status: "not-run",
          reason: "Measurement only; no regression comparison has passed.",
        },
      });
    } else {
      await compareWithHistory(measurements, options);
    }
  } finally {
    if (
      dirname(scratch) === tmpdir() &&
      basename(scratch).startsWith(SCRATCH_PREFIX)
    ) {
      await rm(scratch, { recursive: true, force: true });
    }
  }
}
