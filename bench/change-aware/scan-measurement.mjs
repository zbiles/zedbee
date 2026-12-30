import { arch, platform, release } from "node:os";
import { join } from "node:path";
import { benchmarkSamples } from "../support/sample-modes.mjs";

function assertExpectedReport(report, scenario) {
  if (report.outcome !== scenario.outcome)
    throw Error(
      `${scenario.name}: expected ${scenario.outcome}, received ${report.outcome}`,
    );
  if (
    scenario.outcome === "blocked" &&
    !report.summary.findings.some(
      (finding) =>
        finding.check === "types" && finding.rule === "typescript/TS2322",
    )
  )
    throw Error("Expected actual TypeScript assignment regression");
}

/** A change no compiler reads must not start one in the candidate. */
function assertRelevantJobs(jobs, version, scenario) {
  if (
    version === "candidate" &&
    scenario.outcome === "pass" &&
    jobs.some((id) => id === "types" || id === "lint")
  )
    throw Error("Irrelevant compiler job scheduled");
}

function countingCache(store) {
  const counts = { cacheHits: 0, cacheMisses: 0 };
  return {
    counts,
    adapter: {
      async get(key) {
        const value = await store.get(key);
        if (value === undefined) counts.cacheMisses++;
        else counts.cacheHits++;
        return value;
      },
      set: (key, value) => store.set(key, value),
    },
  };
}

/** Scan every checkout at once, recording which checks actually ran. */
async function scanCheckouts({ implementation, executor, cache, context }) {
  const jobs = [];
  const diagnosticSummaries = [];
  const start = performance.now();
  const reports = await Promise.all(
    context.checkouts.map((repositoryRoot) =>
      implementation.runScan({
        repositoryRoot,
        executor,
        cache,
        ...(context.options.diagnostics
          ? {
              onPerformanceSummary: (value) => {
                diagnosticSummaries.push(value);
              },
            }
          : {}),
        sourceExcerpts: "exclude",
        onEvent: (event) => {
          if (event.type === "check-running") jobs.push(event.checkId);
        },
      }),
    ),
  );
  return {
    reports,
    jobs,
    diagnosticSummaries,
    elapsedMs: performance.now() - start,
  };
}

/** Collect one implementation's samples for one scenario. */
export async function measureImplementation(context) {
  const { version, implementation, scenario, base, options } = context;
  const { mode, workers, parallelScans } = options;
  const observationCache = new implementation.ObservationCacheStore({
    root: join(base, "observation-cache", scenario.name, version),
  });
  let sample = 0;
  return benchmarkSamples({
    mode,
    samples: options.samples,
    open: async () =>
      implementation.createLocalAnalyzerExecutor({ concurrency: workers }),
    close: async (executor) => executor.close(),
    run: async (executor, useCache) => {
      const { counts, adapter } = countingCache(observationCache);
      const { reports, jobs, diagnosticSummaries, elapsedMs } =
        await scanCheckouts({
          implementation,
          executor,
          cache: useCache ? adapter : false,
          context,
        });
      for (const report of reports) assertExpectedReport(report, scenario);
      assertRelevantJobs(jobs, version, scenario);
      return {
        scenario: scenario.name,
        version,
        package: implementation.metadata,
        sample: sample++,
        mode,
        parallelScans,
        scanDurationsMs: reports.map((report) => report.durationMs),
        workers,
        runtime: process.version,
        os: `${platform()} ${release()} ${arch()}`,
        elapsedMs,
        durationMs: reports[0].durationMs,
        outcome: reports[0].outcome,
        ...counts,
        ...(options.diagnostics ? { diagnosticSummaries } : {}),
        jobs,
        memory: "unavailable-in-process",
      };
    },
  });
}
