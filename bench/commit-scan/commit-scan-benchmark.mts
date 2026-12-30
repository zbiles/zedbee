import { mkdir, readFile, rm } from "node:fs/promises";
import { loadavg } from "node:os";
import { join } from "node:path";
import { writeJson } from "../../scripts/shared/json-file.mjs";
import { loadModule } from "../support/load-module.mjs";
import { median } from "../support/statistics.mjs";
import type { CommitBenchmarkOptions } from "./arguments.mjs";

import type * as Cli from "./benchmark-cli.mjs";
import type * as Fixture from "./benchmark-fixture.mjs";
import type * as Sample from "./scan-sample.mjs";

const { createBenchmarkCli, detectCliFeatures } = await loadModule<typeof Cli>(
  import.meta.url,
  "./benchmark-cli.mts",
);
const { validateBenchmarkFixture } = await loadModule<typeof Fixture>(
  import.meta.url,
  "./benchmark-fixture.mts",
);
const { runBenchmarkSample } = await loadModule<typeof Sample>(
  import.meta.url,
  "./scan-sample.mts",
);

type ScanSample = Awaited<ReturnType<typeof runBenchmarkSample>>;

async function readInstalledVersion(installation: string): Promise<string> {
  const { version } = JSON.parse(
    await readFile(join(installation, "package.json"), "utf8"),
  ) as { version?: unknown };
  if (typeof version !== "string" || version.length > 64)
    throw Error("Invalid CLI installation metadata.");
  return version;
}

async function collectSamples(
  context: Sample.SampleContext,
): Promise<ScanSample[]> {
  const { options } = context;
  if (options.cache === "warm") await runBenchmarkSample("prime", context);
  const samples: ScanSample[] = [];
  for (let i = 0; i < options.samples; i++)
    samples.push(await runBenchmarkSample(`sample-${i + 1}`, context));
  return samples;
}

function summarize({
  context,
  startedAt,
  version,
  samples,
}: {
  context: Sample.SampleContext;
  startedAt: string;
  version: string;
  samples: ScanSample[];
}) {
  const { options, fixture, features } = context;
  return {
    schemaVersion: 1,
    runKind: "commit-scan-performance",
    driverPid: process.pid,
    startedAt,
    finishedAt: new Date().toISOString(),
    version,
    installationDigest: fixture.installationDigest,
    baseline: fixture.baseline,
    target: fixture.target,
    runtime: { node: process.version, platform: process.platform },
    comparison: fixture.comparison,
    parentChangedPathCounts: fixture.parentPaths.map((paths) => paths.length),
    unionChangedPathCount: new Set(fixture.parentPaths.flat()).size,
    execution: options.execution,
    cache: options.cache,
    loadLabel: options.loadLabel,
    diagnosticMessages: features.sourceFreeMessages
      ? "source-free"
      : "historical-default",
    loadAverageAtEnd: loadavg(),
    samples,
    medianWallMs: median(samples.map((sample) => sample.wallMs)),
    limitations:
      "Worker and elapsed timings are wall time, not CPU. Warm cache does not guarantee warm engines. Process sampling can miss short-lived or reparented processes; roles contain executable basenames only. Results are private measurement evidence, not a regression verdict.",
  };
}

/** Time the commit hook's scan of one staged change with an installed CLI. */
export async function runCommitScanBenchmark(options: CommitBenchmarkOptions) {
  const startedAt = new Date().toISOString();
  const fixture = await validateBenchmarkFixture(options);
  const version = await readInstalledVersion(fixture.installation);
  await mkdir(fixture.output, { mode: 0o700 }); // Refuse to overwrite any earlier experiment.
  const cli = await createBenchmarkCli(options, fixture);
  try {
    const features = await detectCliFeatures(cli);
    if (options.cache === "uncached" && !features.uncached)
      throw Error(
        "This CLI installation does not support uncached CLI measurements; use fresh/warm mode for the historical reference.",
      );
    const context = { options, fixture, cli, features };
    const samples = await collectSamples(context);
    await fixture.assertUnchanged();
    const result = summarize({ context, startedAt, version, samples });
    writeJson(join(fixture.output, "measurements.json"), result);
    return result;
  } finally {
    await cli.stopService();
    await rm(cli.runtime, { recursive: true, force: true });
  }
}
