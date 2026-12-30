import { importBuilt } from "../support/built-modules.mjs";

type Timings = Record<string, number>;
type AsyncMethod = (...parameters: unknown[]) => Promise<unknown>;

/** Wrap the session's own steps so that each adds to its phase's time. */
function timedDependencies(
  defaults: Record<string, AsyncMethod>,
  timings: Timings,
) {
  const dependencies: Record<string, AsyncMethod> = {
    ...defaults,
    dispatch: async () => [],
  };
  for (const [method, phase] of Object.entries({
    loadIndexConfig: "configuration",
    discoverIndexChangeSet: "metadata",
    buildIndexSnapshots: "snapshots",
    addIndexLineRanges: "ranges",
  })) {
    dependencies[method] = async (...parameters) => {
      const started = performance.now();
      try {
        return await defaults[method]!(...parameters);
      } finally {
        timings[phase] = (timings[phase] ?? 0) + performance.now() - started;
      }
    };
  }
  // Inspections overlap, so measure from the first start to the last finish.
  let firstInspection = Infinity;
  dependencies.inspectRepository = async (...parameters) => {
    firstInspection = Math.min(firstInspection, performance.now());
    try {
      return await defaults.inspectRepository!(...parameters);
    } finally {
      timings.inspections = performance.now() - firstInspection;
    }
  };
  return dependencies;
}

/** Time one scan's preparation, without running any check. */
export async function measurePreparation(
  implementationRoot: string,
  repositoryRoot: string,
) {
  const {
    withAnalysisSession,
    DEFAULT_ANALYSIS_SESSION_DEPENDENCIES: defaults,
  } = await importBuilt(
    implementationRoot,
    "features/scan/domain/analysis-session.js",
  );
  const { createLocalAnalyzerExecutor } = await importBuilt(
    implementationRoot,
    "features/check-engine/data/runner/executor.js",
  );
  const timings: Timings = {};
  const dependencies = timedDependencies(defaults, timings);
  const local = createLocalAnalyzerExecutor();
  const started = performance.now();
  let result;
  try {
    result = await withAnalysisSession(
      {
        repositoryRoot,
        dependencies,
        executor: {
          async openSession(parameters: unknown) {
            const start = performance.now();
            try {
              return await local.openSession(parameters);
            } finally {
              timings.capture = performance.now() - start;
            }
          },
          close: () => local.close(),
        },
      },
      async (session: { kind: string }) => session.kind,
    );
  } finally {
    await local.close();
  }
  if (!result.completed || result.value !== "analyzed")
    throw new Error("Preparation sample did not analyze the fixture");
  timings.total = performance.now() - started;
  return {
    pid: process.pid,
    timings,
    peakRssBytes: process.resourceUsage().maxRSS * 1024,
  };
}
