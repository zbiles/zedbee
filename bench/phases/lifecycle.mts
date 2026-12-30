import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalAnalyzerExecutor } from "../../dist/features/check-engine/data/runner/executor.js";
import type { ScanReport } from "../../dist/features/reports/domain/scan-report.js";
import { runScan } from "../../dist/features/scan/domain/run-scan.js";
import {
  acquireServiceExecutor,
  stopService,
} from "../../dist/features/service/domain/client.js";
import type * as Harness from "../support/cli-harness.mjs";
import { loadModule } from "../support/load-module.mjs";

const { runCompleteCli } = await loadModule<typeof Harness>(
  import.meta.url,
  "../support/cli-harness.mts",
);

type Scenarios = Record<string, unknown>;

interface LifecycleOptions {
  repositoryRoot: string;
  concurrency: 1 | 2 | 4;
  iterations: number;
}

function diagnostics(report: ScanReport) {
  if (report.summary.incomplete > 0 || report.exitCode === 2)
    throw new Error(
      "Incomplete scans cannot supply a lifecycle benchmark sample.",
    );
  return report.checks.map(({ checkId, target, status, durationMs }) => ({
    checkId,
    target,
    status,
    durationMs,
  }));
}

async function repeat<T>(count: number, operation: () => Promise<T>) {
  const rows: T[] = [];
  for (let index = 0; index < count; index++) rows.push(await operation());
  return rows;
}

/** Point this process at a private temporary directory; returns the undo. */
function redirectTemporaryDirectory(environment: Record<string, string>) {
  const prior = Object.keys(environment).map(
    (key) => [key, process.env[key]] as const,
  );
  Object.assign(process.env, environment);
  return () => {
    for (const [key, value] of prior) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

function createCliScanner(
  repositoryRoot: string,
  scratch: string,
  environment: Record<string, string>,
) {
  let uniqueCache = 0;
  const scan = async (cache: string, local = false) => {
    await mkdir(cache, { recursive: true });
    const result = await runCompleteCli({
      repositoryRoot,
      env: { ...environment, XDG_CACHE_HOME: cache },
      args: [
        "scan",
        "--format",
        "json",
        "--debug",
        ...(local ? ["--no-service"] : []),
      ],
    });
    const report = JSON.parse(result.stdout) as ScanReport;
    return {
      durationMs: result.durationMs,
      checks: diagnostics(report),
      commandDiagnostics: result.stderr,
    };
  };
  return {
    scan,
    scanWithEmptyCache: (local = false) =>
      scan(join(scratch, `cache-${uniqueCache++}`), local),
  };
}

/** Complete commands, from a cold local start to a fully warmed service. */
async function measureCommands(
  scenarios: Scenarios,
  scratch: string,
  scanner: ReturnType<typeof createCliScanner>,
  { concurrency, iterations }: LifecycleOptions,
): Promise<void> {
  const { scan, scanWithEmptyCache } = scanner;
  scenarios["fresh-cli-local"] = {
    concurrency: 2,
    observationCache: "fresh directory per command",
    samples: await repeat(iterations, () => scanWithEmptyCache(true)),
  };
  const serviceStart = performance.now();
  const seed = await acquireServiceExecutor({ concurrency });
  await seed.close();
  scenarios["service-startup"] = {
    durationMs: performance.now() - serviceStart,
    note: "Service acquisition and seed connection cleanup; engine initialization is in the following primer.",
  };
  scenarios["service-engine-primer"] = await scanWithEmptyCache();
  scenarios["cross-command-engine-reuse-no-observation-hits"] = {
    concurrency,
    note: "Same service, distinct empty observation cache per command. Reuse-capable modules may survive; compiler-backed React retires its worker on session release.",
    samples: await repeat(iterations, () => scanWithEmptyCache()),
  };
  const repeatCache = join(scratch, "observation-repeat");
  scenarios["observation-cache-primer"] = await scan(repeatCache);
  scenarios["observation-cache-repeat"] = {
    concurrency,
    note: "Same fixture and observation cache; ineligible checks still execute. Per-check durations are diagnostic, not proof of cache hits.",
    samples: await repeat(iterations, () => scan(repeatCache)),
  };
}

async function measureApiExecutor({
  repositoryRoot,
  concurrency,
  iterations,
}: LifecycleOptions) {
  const executorStart = performance.now();
  const executor = createLocalAnalyzerExecutor({ concurrency });
  let samples: unknown[];
  try {
    samples = await repeat(iterations, async () => {
      const start = performance.now();
      const report = await runScan({ repositoryRoot, executor, cache: false });
      return {
        durationMs: performance.now() - start,
        checks: diagnostics(report),
      };
    });
  } finally {
    await executor.close();
  }
  return {
    concurrency,
    observationCache: false,
    totalIncludingExecutorCreationAndCloseMs: performance.now() - executorStart,
    samples,
  };
}

async function measureServiceStop() {
  const stopStart = performance.now();
  if ((await stopService()).state !== "stopped")
    throw new Error("Benchmark service cleanup could not be proved.");
  return { durationMs: performance.now() - stopStart };
}

/** Delete the fixture data only after a complete run with no service left. */
async function finishScratch(
  scratch: string,
  { cleanupProved, completed }: { cleanupProved: boolean; completed: boolean },
): Promise<void> {
  if (cleanupProved && completed) {
    await rm(scratch, { recursive: true });
    return;
  }
  process.stderr.write(
    `Benchmark did not complete; retained fixture data at ${scratch}\n`,
  );
  if (!cleanupProved) throw new Error("Benchmark service cleanup is unproved.");
}

/** Existing committed/staged fixture is read-only. No dependency or source mutation. */
export async function runLifecycleBenchmark(options: LifecycleOptions) {
  const { repositoryRoot, iterations } = options;
  if (!Number.isSafeInteger(iterations) || iterations < 1)
    throw new TypeError("Invalid lifecycle iteration count.");
  // Short names leave room for the native Unix socket path. This root is unique,
  // so stop and cleanup never target a user's existing analyzer service.
  const scratch = await realpath(await mkdtemp(join(tmpdir(), "zb-")));
  const environment = { TMPDIR: scratch, TMP: scratch, TEMP: scratch };
  const restoreEnvironment = redirectTemporaryDirectory(environment);
  const scenarios: Scenarios = {};
  let cleanupProved = false;
  let completed = false;
  try {
    const scanner = createCliScanner(repositoryRoot, scratch, environment);
    await measureCommands(scenarios, scratch, scanner, options);
    scenarios["explicit-api-executor"] = await measureApiExecutor(options);
    scenarios["service-stop"] = await measureServiceStop();
    cleanupProved = true;
    completed = true;
    return {
      schemaVersion: 2,
      kind: "complete-command-lifecycle",
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      iterations,
      scenarios,
      limitations:
        "No memory measurement. Per-engine diagnostics include scheduling and validation. Historical phase targets are unchanged; these results are separate from in-process references.",
    };
  } finally {
    try {
      if (!cleanupProved)
        cleanupProved = (await stopService()).state === "stopped";
    } finally {
      restoreEnvironment();
    }
    await finishScratch(scratch, { cleanupProved, completed });
  }
}
